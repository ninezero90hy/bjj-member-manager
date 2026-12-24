import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import type {
  D1Database,
  D1PreparedStatement,
  D1Meta,
  D1SessionConstraint,
} from '@cloudflare/workers-types'
import {
  parseAttendanceRange,
  parseAttendanceSummary,
  parseAttendanceMemberRange,
  parseAttendanceMembers,
  parseAttendanceList,
  resolveAttendanceRange,
  type AttendanceRangePreset,
} from '../src/domain/adminAttendance.ts'
import { addDays, daysUntil } from '../src/domain/membership.ts'
import {
  readAdminAttendanceRange,
  readAdminAttendanceSummary,
  readAdminAttendanceMemberRange,
  readAdminAttendanceMembers,
} from '../workers/attendance/admin-queries.ts'
import { adminAttendanceResponse } from '../workers/attendance/admin-router.ts'
import { createAdminAttendanceStore } from '../workers/attendance/admin-store.ts'
import { createAdminAccountStore } from '../workers/auth/accounts.ts'
import { createAdminManagementStore } from '../workers/auth/management.ts'
import { createAdminSessionStore } from '../workers/auth/sessions.ts'
import { AuthError, credentialHash, isRecord } from '../workers/auth/http.ts'
import type { MemberActor } from '../workers/members/registration.ts'
import { verifyAttendanceCalendarRuntime } from './verify-attendance-calendar.ts'

const RANGE_MEMBER_COUNT = 100

async function rangeDojo(database: D1Database, id: string, now: string) {
  await database
    .prepare('INSERT INTO dojos(id,slug,name,created_at,updated_at) VALUES(?,?,?,?,?)')
    .bind(id, id, '기간 조회 검증 지점', now, now)
    .run()
}

async function rangeMembers(database: D1Database, dojo: string, today: string, now: string) {
  await database
    .prepare(
      `WITH RECURSIVE ordinal(value) AS (VALUES(0) UNION ALL SELECT value+1 FROM ordinal WHERE value+1<?)
      INSERT INTO members(id,dojo_id,name,phone,phone_last4,registered_date,created_at,updated_at)
      SELECT ?||'-member-'||value,?,'기간 조회 가상 회원 '||value,'01088883333','3333',?,?,? FROM ordinal`,
    )
    .bind(RANGE_MEMBER_COUNT, dojo, dojo, today, now, now)
    .run()
}

async function removeRangeDojo(database: D1Database, dojo: string) {
  await database.batch([
    database.prepare('DELETE FROM audit_logs WHERE dojo_id=?').bind(dojo),
    database.prepare('DELETE FROM idempotency_requests WHERE dojo_id=?').bind(dojo),
    database.prepare('DELETE FROM attendances WHERE dojo_id=?').bind(dojo),
    database.prepare('DELETE FROM members WHERE dojo_id=?').bind(dojo),
    database.prepare('DELETE FROM kiosk_devices WHERE dojo_id=?').bind(dojo),
    database.prepare('DELETE FROM admin_dojo_permissions WHERE dojo_id=?').bind(dojo),
    database.prepare('DELETE FROM dojos WHERE id=?').bind(dojo),
  ])
}

/** 실제 사용 SQL의 실행 계획과 로컬 D1 메타데이터를 100명·하루 50/100건의 가상 규모로 확인한다. */
export async function verifyAttendanceRangeMeasurements(
  database: D1Database,
  actor: MemberActor,
  today: string,
  now: string,
) {
  const dojo = 'attendance-range-measurement'
  const creator = await database
    .prepare('SELECT display_name AS name FROM admins WHERE id=?')
    .bind(actor.adminId)
    .first<{ name: string }>()
  assert(creator)
  const registrantName = creator.name.trim() || null
  const year = resolveAttendanceRange({ period: '12m' }, today)
  await rangeDojo(database, dojo, now)
  try {
    await rangeMembers(database, dojo, year.startDate, now)
    const measurements = []
    for (const [parity, dailyAttendanceCount] of [
      [0, 50],
      [1, 100],
    ] as const) {
      await database
        .prepare(
          `WITH RECURSIVE dates(value,ordinal) AS (VALUES(?,0) UNION ALL SELECT date(value,'+1 day'),ordinal+1 FROM dates WHERE value<?),
        members(ordinal) AS (VALUES(0) UNION ALL SELECT ordinal+1 FROM members WHERE ordinal+1<?)
        INSERT INTO attendances(id,dojo_id,member_id,attendance_date,checked_in_at,source,created_by_admin_id,reason,created_at)
        SELECT ?||'-'||dates.value||'-'||members.ordinal,?,?||'-member-'||members.ordinal,dates.value,dates.value||'T00:00:00.000Z','admin',?,'기간 조회 가상 규모 검증',?
        FROM dates CROSS JOIN members WHERE (dates.ordinal+members.ordinal)%2=?`,
        )
        .bind(
          year.startDate,
          year.endDate,
          RANGE_MEMBER_COUNT,
          dojo,
          dojo,
          dojo,
          actor.adminId,
          now,
          parity,
        )
        .run()
      for (const period of ['1m', '3m', '6m', '12m'] satisfies AttendanceRangePreset[]) {
        const range = resolveAttendanceRange({ period }, today)
        const queries: string[] = []
        const metadata: D1Meta[] = []
        const measuredDatabase = new Proxy(database, {
          get(target, property, receiver) {
            if (property !== 'withSession') return Reflect.get(target, property, receiver)
            return (constraint: D1SessionConstraint) => {
              assert.equal(constraint, 'first-primary')
              const session = target.withSession(constraint)
              return new Proxy(session, {
                get(current, name, currentReceiver) {
                  if (name === 'prepare')
                    return (query: string) => {
                      queries.push(query)
                      return current.prepare(query)
                    }
                  if (name === 'batch')
                    return async (statements: D1PreparedStatement[]) => {
                      const results = await current.batch(statements)
                      metadata.push(...results.map((result) => result.meta))
                      return results
                    }
                  return Reflect.get(current, name, currentReceiver)
                },
              })
            }
          },
        })
        const started = performance.now()
        const result = await readAdminAttendanceRange(
          measuredDatabase,
          actor,
          dojo,
          range,
          today,
          now,
        )
        const elapsedMs = performance.now() - started
        const expectedCount = (daysUntil(range.endDate, range.startDate) + 1) * dailyAttendanceCount
        assert.equal(result.entries.length, expectedCount)
        assert.equal(new Set(result.entries.map((entry) => entry.id)).size, expectedCount)
        assert(
          result.entries.every(
            (entry) =>
              entry.attendanceDate >= range.startDate && entry.attendanceDate <= range.endDate,
          ),
        )
        assert(!('pagination' in result))
        assert.equal(queries.length, 2)
        assert(!/\b(?:LIMIT|OFFSET|COUNT)\b/i.test(queries[1]))
        const plan = await database
          .prepare(`EXPLAIN QUERY PLAN ${queries[1]}`)
          .bind(
            dojo,
            range.startDate,
            range.endDate,
            dojo,
            actor.adminId,
            actor.version,
            await credentialHash(actor.credential),
            now,
          )
          .all<{ detail: string }>()
        assert(
          plan.results.some((row) => /SEARCH a USING INDEX attendances_daily/.test(row.detail)),
        )
        assert(
          !plan.results.some((row) => /SCAN a\b|USE TEMP B-TREE FOR ORDER BY/.test(row.detail)),
        )
        assert.equal(metadata.length, 2)
        const summaryStarted = performance.now()
        const summary = await readAdminAttendanceSummary(
          measuredDatabase,
          actor,
          dojo,
          range,
          today,
          now,
        )
        const summaryElapsedMs = performance.now() - summaryStarted
        assert.equal(summary.totalAttendances, expectedCount)
        assert.equal(summary.members.length, RANGE_MEMBER_COUNT)
        const memberId = `${dojo}-member-0`
        const memberStarted = performance.now()
        const memberRange = await readAdminAttendanceMemberRange(
          measuredDatabase,
          actor,
          dojo,
          memberId,
          range,
          today,
          now,
        )
        const memberElapsedMs = performance.now() - memberStarted
        const expectedMemberEntries = result.entries.filter((entry) => entry.memberId === memberId)
        assert.deepEqual(
          memberRange.entries,
          expectedMemberEntries.map((entry) => ({
            ...entry,
            details: { registrantName, productName: null, corrected: false },
          })),
        )
        assert.equal(
          summary.members.find((member) => member.memberId === memberId)?.count,
          memberRange.entries.length,
        )
        assert.equal(queries.length, 6)
        assert(!/\b(?:LIMIT|OFFSET)\b/i.test(queries[3]))
        assert(!/\b(?:LIMIT|OFFSET)\b/i.test(queries[5]))
        assert.equal(metadata.length, 6)
        assert.equal(
          metadata.reduce((sum, meta) => sum + meta.rows_written, 0),
          0,
        )
        measurements.push({
          dailyAttendanceCount,
          period,
          ...range,
          expectedCount,
          returnedCount: result.entries.length,
          elapsedMs,
          responseBytes: new TextEncoder().encode(JSON.stringify(result)).byteLength,
          summary: {
            returnedMembers: summary.members.length,
            totalAttendances: summary.totalAttendances,
            elapsedMs: summaryElapsedMs,
            responseBytes: new TextEncoder().encode(JSON.stringify(summary)).byteLength,
            d1: metadata.slice(2, 4),
          },
          selectedMember: {
            memberId,
            returnedCount: memberRange.entries.length,
            elapsedMs: memberElapsedMs,
            responseBytes: new TextEncoder().encode(JSON.stringify(memberRange)).byteLength,
            d1: metadata.slice(4),
          },
          d1: metadata.slice(0, 2),
          plan: plan.results,
        })
      }
    }
    const evidence = {
      environment: 'isolated local D1 / Miniflare; not remote Workers CPU or account limits',
      memberCount: RANGE_MEMBER_COUNT,
      dailyAttendanceCounts: [50, 100],
      measurements,
    }
    const evidencePath = process.env.BJJ_ATTENDANCE_RANGE_EVIDENCE
    if (evidencePath) await writeFile(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`)
    console.log(
      '출석 기간 전체 조회·날짜 인덱스·1/3/6/12개월 로컬 D1 측정 검증 통과.',
      JSON.stringify(evidence),
    )
  } finally {
    await removeRangeDojo(database, dojo)
  }
}

/** 실제 D1 집계가 동명이인·탈퇴 이력·경로와 정정 재확인을 출석 행 기준으로 계산하는지 대조한다. */
async function verifyAttendanceSummaryRuntime(
  database: D1Database,
  actor: MemberActor,
  dojo: string,
  range: { startDate: string; endDate: string },
  now: string,
  headers: Record<string, string>,
  runtimeFetch: (path: string, init?: RequestInit) => Promise<Response>,
) {
  const memberId = `${dojo}-member-0`
  const summaryPath = `/api/admin/dojos/${dojo}/attendances/summary`
  const memberPath = `/api/admin/dojos/${dojo}/members/${memberId}/attendances/range`
  const query = `?startDate=${range.startDate}&endDate=${range.endDate}`
  const deviceId = `${dojo}-device`
  await database.batch([
    database
      .prepare('UPDATE members SET name=? WHERE dojo_id=? AND id IN (?,?,?,?)')
      .bind(
        '동명이인',
        dojo,
        memberId,
        `${dojo}-member-1`,
        `${dojo}-member-2`,
        `${dojo}-member-99`,
      ),
    database
      .prepare('UPDATE members SET withdrawn_at=? WHERE dojo_id=? AND id=?')
      .bind(now, dojo, `${dojo}-member-1`),
    database
      .prepare(
        'INSERT INTO kiosk_devices(id,dojo_id,name,credential_hash,created_by_admin_id,created_at) VALUES(?,?,?,?,?,?)',
      )
      .bind(deviceId, dojo, '출석 집계 가상 기기', `synthetic-${deviceId}`, actor.adminId, now),
  ])
  await database.batch(
    Array.from({ length: 26 }, (_, index) => {
      const date = index === 25 ? range.endDate : addDays(range.startDate, index + 1)
      const source = index % 2 === 0 ? 'kiosk' : 'admin'
      return database
        .prepare(
          'INSERT INTO attendances(id,dojo_id,member_id,attendance_date,checked_in_at,source,kiosk_device_id,created_by_admin_id,reason,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)',
        )
        .bind(
          `${dojo}-selected-${index}`,
          dojo,
          memberId,
          date,
          `${date}T00:00:00.000Z`,
          source,
          source === 'kiosk' ? deviceId : null,
          source === 'admin' ? actor.adminId : null,
          source === 'admin' ? '회원 기간 가상 수동 출석' : '',
          now,
        )
    }),
  )
  const readSummary = async () => {
    const response = await runtimeFetch(`${summaryPath}${query}`, { headers })
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('Cache-Control'), 'no-store')
    return parseAttendanceSummary(await response.json(), dojo, range)
  }
  const before = await readSummary()
  assert.equal(before.members.length, 26, '20명을 넘는 전체 집계를 반환해야 합니다.')
  assert.equal(before.totalAttendances, 52)
  assert.equal(before.members[0].memberId, memberId)
  assert.equal(before.members[0].count, 27)
  assert.equal(before.members[0].lastAttendanceDate, range.endDate)
  assert.equal(before.members.filter((member) => member.name === '동명이인').length, 3)
  assert(before.members.some((member) => member.memberId === `${dojo}-member-1`))
  assert(!before.members.some((member) => member.memberId === `${dojo}-member-99`))
  const searchPath = `/api/admin/dojos/${dojo}/members?status=all&q=${encodeURIComponent('동명이인')}`
  const searchResponse = await runtimeFetch(searchPath, { headers })
  assert.equal(searchResponse.status, 200)
  assert.equal(searchResponse.headers.get('Cache-Control'), 'no-store')
  const search: unknown = await searchResponse.json()
  assert(isRecord(search) && Array.isArray(search.members))
  assert.equal(search.branchId, dojo)
  assert.equal(search.today, range.endDate)
  assert.equal(search.environment, 'test')
  assert(['pagination', 'page', 'pageSize', 'hasMore'].every((key) => !(key in search)))
  const matchedMembers: unknown[] = search.members
  assert.equal(matchedMembers.length, 4)
  const expectedCounts = new Map([
    [memberId, 27],
    [`${dojo}-member-1`, 1],
    [`${dojo}-member-2`, 1],
    [`${dojo}-member-99`, 0],
  ])
  for (const candidate of matchedMembers) {
    assert(isRecord(candidate) && typeof candidate.id === 'string')
    assert.equal(candidate.name, '동명이인')
    assert.equal(candidate.phone, '01088883333')
    assert.equal(candidate.status === 'withdrawn', candidate.id === `${dojo}-member-1`)
    const expected = expectedCounts.get(candidate.id)
    assert.notEqual(expected, undefined)
    assert.equal(
      before.members.find((entry) => entry.memberId === candidate.id)?.count ?? 0,
      expected,
    )
    const detailResponse = await runtimeFetch(memberPath.replace(memberId, candidate.id) + query, {
      headers,
    })
    assert.equal(detailResponse.status, 200)
    const detail = parseAttendanceMemberRange(
      await detailResponse.json(),
      dojo,
      candidate.id,
      range,
    )
    assert.equal(detail.entries.length, expected)
    if (candidate.id === `${dojo}-member-1`)
      assert.deepEqual(
        detail.entries.map((entry) => entry.attendanceDate),
        [range.startDate],
      )
    if (candidate.id === `${dojo}-member-2`)
      assert.deepEqual(
        detail.entries.map((entry) => entry.attendanceDate),
        [range.endDate],
      )
    assert(
      detail.entries.every(
        (entry) => entry.attendanceDate >= range.startDate && entry.attendanceDate <= range.endDate,
      ),
    )
    expectedCounts.delete(candidate.id)
  }
  assert.equal(expectedCounts.size, 0)
  for (let index = 1; index < before.members.length; index += 1) {
    const previous = before.members[index - 1],
      current = before.members[index]
    assert(previous.count >= current.count)
    if (previous.count !== current.count) continue
    assert(previous.name <= current.name)
    if (previous.name !== current.name) continue
    assert(previous.memberId < current.memberId)
  }
  const memberResponse = await runtimeFetch(`${memberPath}${query}`, { headers })
  assert.equal(memberResponse.status, 200)
  assert.equal(memberResponse.headers.get('Cache-Control'), 'no-store')
  const member = parseAttendanceMemberRange(await memberResponse.json(), dojo, memberId, range)
  assert.equal(member.entries.length, 27, '회원 기간 상세도 20건 이상을 전부 반환해야 합니다.')
  assert.equal(member.entries[0].attendanceDate, range.endDate)
  assert.equal(member.entries.at(-1)?.attendanceDate, range.startDate)
  assert(member.entries.some((entry) => entry.source === 'kiosk'))
  assert(member.entries.some((entry) => entry.source === 'admin'))
  assert(member.entries.every((entry) => entry.details?.corrected === false))
  assert.equal(
    member.entries.find((entry) => entry.source === 'kiosk')?.details?.registrantName,
    '출석 집계 가상 기기',
  )
  const originalRegistrant = member.entries.at(-1)?.details?.registrantName
  assert(originalRegistrant)

  const store = createAdminAttendanceStore(database)
  const correctionInput = {
    version: 1,
    checkedInAt: `${range.startDate}T01:00:00.000Z`,
    reason: '집계 횟수 불변 정정 검증',
  }
  const correct = () =>
    store.correct(
      actor,
      dojo,
      memberId,
      `${dojo}-attendance-0`,
      correctionInput,
      'attendance-summary-correction-key',
      now,
    )
  assert.equal((await correct()).replayed, false)
  assert.equal((await correct()).replayed, true)
  assert.deepEqual(
    await readSummary(),
    before,
    '정정·감사·멱등 재확인이 출석 횟수를 늘리면 안 됩니다.',
  )
  const correctedResponse = await runtimeFetch(`${memberPath}${query}`, { headers })
  const corrected = parseAttendanceMemberRange(
    await correctedResponse.json(),
    dojo,
    memberId,
    range,
  )
  assert.equal(corrected.entries.at(-1)?.version, 2)
  assert.equal(corrected.entries.at(-1)?.details?.corrected, true)
  assert.equal(corrected.entries.at(-1)?.details?.registrantName, originalRegistrant)
  assert.equal(corrected.entries.filter((entry) => entry.details?.corrected).length, 1)
  assert.equal(corrected.entries.at(-1)?.reason, correctionInput.reason)
  const oldPaged = await runtimeFetch(memberPath.replace('/range', '?page=1'), { headers })
  assert.equal(oldPaged.status, 200)
  const page = parseAttendanceList(await oldPaged.json(), dojo, memberId, null)
  assert.deepEqual(
    page.entries.map((entry) => entry.id),
    corrected.entries.map((entry) => entry.id),
  )
  for (const selectedPath of [summaryPath, memberPath]) {
    for (const period of ['today', '1m', '3m', '6m', '12m'] satisfies AttendanceRangePreset[]) {
      const response = await runtimeFetch(`${selectedPath}?period=${period}`, { headers })
      assert.equal(response.status, 200)
      const parsed: unknown = await response.json()
      if (selectedPath === summaryPath) {
        parseAttendanceSummary(parsed, dojo, { period })
        continue
      }
      parseAttendanceMemberRange(parsed, dojo, memberId, { period })
    }
    const emptyRange = { startDate: addDays(range.endDate, 2), endDate: addDays(range.endDate, 3) }
    const response = await runtimeFetch(
      `${selectedPath}?startDate=${emptyRange.startDate}&endDate=${emptyRange.endDate}`,
      { headers },
    )
    assert.equal(response.status, 200)
    const parsed: unknown = await response.json()
    if (selectedPath === summaryPath) {
      const summary = parseAttendanceSummary(parsed, dojo, emptyRange)
      assert.equal(summary.totalAttendances, 0)
      continue
    }
    assert.equal(parseAttendanceMemberRange(parsed, dojo, memberId, emptyRange).entries.length, 0)
  }
  const noAttendanceId = `${dojo}-member-99`
  const emptyMember = await runtimeFetch(memberPath.replace(memberId, noAttendanceId) + query, {
    headers,
  })
  assert.equal(emptyMember.status, 200)
  assert.equal(
    parseAttendanceMemberRange(await emptyMember.json(), dojo, noAttendanceId, range).entries
      .length,
    0,
  )
  const missingMember = await runtimeFetch(memberPath.replace(memberId, 'missing-member') + query, {
    headers,
  })
  assert.equal(missingMember.status, 404)
  const missing: unknown = await missingMember.json()
  assert(isRecord(missing) && missing.code === 'MEMBER_NOT_FOUND' && !('entries' in missing))
  return [summaryPath, memberPath]
}

/** 이름·현재 상태·포함 기간을 실제 인증 HTTP와 격리 D1에서 함께 검증한다. */
async function verifyAttendanceMembersRuntime(
  database: D1Database,
  actor: MemberActor,
  dojo: string,
  otherDojo: string,
  range: { startDate: string; endDate: string },
  now: string,
  headers: Record<string, string>,
  runtimeFetch: (path: string, init?: RequestInit) => Promise<Response>,
) {
  const today = range.endDate
  const states = [
    { index: 0, end: addDays(today, -1), status: 'active' },
    { index: 1, end: addDays(today, -1), status: 'active' },
    { index: 2, end: today, status: 'active' },
    { index: 99, end: addDays(today, -1), status: 'refunded' },
    { index: 96, end: addDays(today, -1), status: 'active' },
    { index: 4, end: addDays(today, 15), status: 'active' },
    { index: 5, start: addDays(today, 1), end: addDays(today, 15), status: 'active' },
    { index: 6, end: addDays(today, 15), status: 'refunded' },
    { index: 7, end: addDays(today, 15), status: 'active' },
  ]
  const path = `/api/admin/dojos/${dojo}/attendances/members`
  const query = `?startDate=${range.startDate}&endDate=${range.endDate}`
  try {
    await database.batch(
      states.map(({ index, start, end, status }) =>
        database
          .prepare(
            'INSERT INTO membership_periods(id,dojo_id,member_id,start_date,end_date,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)',
          )
          .bind(
            `${dojo}-period-${index}`,
            dojo,
            `${dojo}-member-${index}`,
            start ?? range.startDate,
            end,
            status,
            now,
            now,
          ),
      ),
    )
    await database.batch(
      states.map(({ index }) =>
        database
          .prepare('UPDATE members SET current_period_id=? WHERE dojo_id=? AND id=?')
          .bind(`${dojo}-period-${index}`, dojo, `${dojo}-member-${index}`),
      ),
    )
    await database.batch([
      database
        .prepare('UPDATE members SET withdrawn_at=? WHERE dojo_id=? AND id=?')
        .bind(now, dojo, `${dojo}-member-98`),
      database
        .prepare('UPDATE members SET name=? WHERE dojo_id=? AND id=?')
        .bind('특수%_\\이름', dojo, `${dojo}-member-3`),
      database
        .prepare('UPDATE members SET name=? WHERE dojo_id=? AND id=?')
        .bind('만료0회', dojo, `${dojo}-member-96`),
    ])
    await database.batch([
      database
        .prepare(
          `INSERT INTO membership_pauses(id,dojo_id,member_id,period_id,requested_start_date,requested_end_date,
          actual_start_date,actual_end_date,granted_days,created_by_admin_id,created_at)
         VALUES(?,?,?,?,?,?,?,?,1,?,?)`,
        )
        .bind(
          `${dojo}-status-pause`,
          dojo,
          `${dojo}-member-4`,
          `${dojo}-period-4`,
          today,
          today,
          today,
          today,
          actor.adminId,
          now,
        ),
      database
        .prepare(
          `UPDATE membership_periods SET membership_type='sessions',weekly_attendance_days=NULL,remaining_sessions=0,
           import_source='synthetic roster status',import_total_sessions=5,import_initial_remaining_sessions=5
         WHERE id=? AND dojo_id=?`,
        )
        .bind(`${dojo}-period-7`, dojo),
    ])
    async function read(suffix: string) {
      const response = await runtimeFetch(`${path}${suffix}`, { headers })
      assert.equal(response.status, 200)
      assert.equal(response.headers.get('Cache-Control'), 'no-store')
      const body: unknown = await response.json()
      assert(isRecord(body) && Array.isArray(body.members))
      assert.equal(body.branchId, dojo)
      assert.equal(body.today, today)
      assert.equal(body.startDate, range.startDate)
      assert.equal(body.endDate, range.endDate)
      const members: unknown[] = body.members
      assert(members.every(isRecord))
      return { body, members: members.filter(isRecord) }
    }
    const included = await read(
      `${query}&q=${encodeURIComponent(' 동명이인 ')}&includeExpired=true`,
    )
    assert.equal(included.body.q, '동명이인')
    assert.equal(included.body.includeExpired, true)
    assert.deepEqual(
      included.members.map(({ memberId, count, expired, status }) => ({
        memberId,
        count,
        expired,
        status,
      })),
      [
        { memberId: `${dojo}-member-0`, count: 27, expired: true, status: 'expired' },
        { memberId: `${dojo}-member-1`, count: 1, expired: false, status: 'withdrawn' },
        { memberId: `${dojo}-member-2`, count: 1, expired: false, status: 'active' },
      ],
    )
    assert(included.members.every((member) => member.phoneLast4 === '3333'))
    const excluded = await read(`${query}&q=${encodeURIComponent('동명이인')}&includeExpired=false`)
    assert.equal(excluded.body.includeExpired, false)
    assert(!excluded.members.some((member) => member.memberId === `${dojo}-member-0`))
    assert.equal(excluded.members.length, 2)
    assert(!('excludedSelectedMemberId' in excluded.body))
    const selectedExpired = await read(
      `${query}&q=${encodeURIComponent('동명이인')}&includeExpired=false&selectedMemberId=${dojo}-member-0`,
    )
    assert.equal(selectedExpired.body.excludedSelectedMemberId, `${dojo}-member-0`)
    assert.deepEqual(selectedExpired.members, excluded.members)
    for (const selectedMemberId of [
      `${dojo}-member-1`, // 출석 이력이 보존된 탈퇴 회원
      `${dojo}-member-2`, // 종료일 당일은 유효
      `${dojo}-member-99`, // 환불 상태
      `${dojo}-member-98`, // 탈퇴, 선택 기간에 출석 없음
      `${otherDojo}-member-0`,
      'missing-member',
    ]) {
      const selected = await read(
        `${query}&includeExpired=false&selectedMemberId=${selectedMemberId}`,
      )
      assert.equal(selected.body.excludedSelectedMemberId, null)
    }
    const mismatch = await read(
      `${query}&q=${encodeURIComponent('불일치')}&includeExpired=false&selectedMemberId=${dojo}-member-0`,
    )
    assert.equal(mismatch.body.excludedSelectedMemberId, `${dojo}-member-0`)
    assert.equal(mismatch.members.length, 0)
    const nameOnlyMismatch = await read(
      `${query}&q=${encodeURIComponent('불일치')}&includeExpired=false&selectedMemberId=${dojo}-member-2`,
    )
    assert.equal(nameOnlyMismatch.body.excludedSelectedMemberId, null)
    assert.equal(nameOnlyMismatch.members.length, 0)
    const productId = `${dojo}-name-selection-product`
    const matchingMember = `${dojo}-member-2`
    await database.batch([
      database
        .prepare(
          'INSERT INTO membership_products (id,dojo_id,name,duration_months,created_at,updated_at) VALUES (?,?,?,1,?,?)',
        )
        .bind(productId, dojo, '출석 필터 가상 상품', now, now),
      database
        .prepare(
          `UPDATE attendances SET contract_period_id=?,contract_product_id=?,
          contract_type='months',weekly_attendance_days=7,attended_week_days=1
          WHERE dojo_id=? AND member_id=?`,
        )
        .bind(`${dojo}-period-2`, productId, dojo, matchingMember),
    ])
    try {
      const filters = `${query}&q=${encodeURIComponent('불일치')}&productIds=${productId}`
      const hiddenByName = await read(
        `${filters}&includeExpired=false&selectedMemberId=${matchingMember}`,
      )
      assert.equal(hiddenByName.body.excludedSelectedMemberId, null)
      assert(!('excludedSelectedProductMemberId' in hiddenByName.body))
      assert.deepEqual(hiddenByName.members, [])
      const expiredId = `${dojo}-member-0`
      const hiddenByProduct = await read(
        `${filters}&includeExpired=true&selectedMemberId=${expiredId}`,
      )
      assert.equal(hiddenByProduct.body.excludedSelectedMemberId, null)
      assert.equal(hiddenByProduct.body.excludedSelectedProductMemberId, expiredId)
      assert.deepEqual(hiddenByProduct.members, [])
      const hiddenByBoth = await read(
        `${filters}&includeExpired=false&selectedMemberId=${expiredId}`,
      )
      assert.equal(hiddenByBoth.body.excludedSelectedMemberId, expiredId)
      assert(!('excludedSelectedProductMemberId' in hiddenByBoth.body))
      assert.deepEqual(hiddenByBoth.members, [])
    } finally {
      await database.batch([
        database
          .prepare(
            `UPDATE attendances SET contract_period_id=NULL,contract_product_id=NULL,
            contract_type=NULL,weekly_attendance_days=NULL,attended_week_days=NULL
            WHERE dojo_id=? AND member_id=?`,
          )
          .bind(dojo, matchingMember),
        database.prepare('DELETE FROM membership_products WHERE id=?').bind(productId),
      ])
    }
    const selectedIncluded = await read(
      `${query}&includeExpired=true&selectedMemberId=${dojo}-member-0`,
    )
    assert.equal(selectedIncluded.body.excludedSelectedMemberId, null)
    assert(selectedIncluded.members.some((member) => member.memberId === `${dojo}-member-0`))
    const all = await read(query)
    assert.equal(all.body.q, '')
    assert.equal(all.body.includeExpired, true)
    assert(!all.members.some((member) => member.memberId === `${dojo}-member-98`))
    assert(!all.members.some((member) => String(member.memberId).startsWith(otherDojo)))
    const byIndex = (index: number) =>
      all.members.find((member) => member.memberId === `${dojo}-member-${index}`)
    for (const [index, status] of [
      [4, 'paused'],
      [5, 'upcoming'],
      [6, 'refunded'],
      [7, 'expired'],
      [8, 'none'],
    ] as const) {
      const member = byIndex(index)
      assert(member)
      assert.equal(member.status, status)
      assert.equal(member.expired, status === 'expired')
      assert.equal(member.count, 1)
    }
    const activeOnly = await read(`${query}&includeExpired=false`)
    assert(!activeOnly.members.some((member) => member.memberId === `${dojo}-member-7`))
    assert(activeOnly.members.some((member) => member.memberId === `${dojo}-member-4`))
    const directoryResponse = await runtimeFetch(`/api/admin/dojos/${dojo}/members?status=all`, {
      headers,
    })
    assert.equal(directoryResponse.status, 200)
    const directory: unknown = await directoryResponse.json()
    assert(isRecord(directory) && Array.isArray(directory.members))
    const directoryRows: unknown[] = directory.members
    for (const index of [0, 1, 2, 4, 5, 6, 7, 8]) {
      const directoryRow = directoryRows.find(
        (member) => isRecord(member) && member.id === `${dojo}-member-${index}`,
      )
      assert(isRecord(directoryRow))
      assert.equal(byIndex(index)?.status, directoryRow.status)
    }
    const pastRange = { ...range, endDate: addDays(today, -1) }
    const pastPausedQuery = `?startDate=${pastRange.startDate}&endDate=${pastRange.endDate}`
    const pastRosterResponse = await runtimeFetch(path + pastPausedQuery, { headers })
    assert.equal(pastRosterResponse.status, 200)
    const pastRoster = parseAttendanceMembers(
      await pastRosterResponse.json(),
      dojo,
      pastRange,
      '',
      true,
    )
    const paused = pastRoster.members.find((member) => member.memberId === `${dojo}-member-4`)
    assert.equal(paused?.status, 'paused')
    const pausedDetails = await runtimeFetch(
      `/api/admin/dojos/${dojo}/members/${dojo}-member-4/attendances/range${pastPausedQuery}`,
      { headers },
    )
    assert.equal(pausedDetails.status, 200)
    assert.equal(
      parseAttendanceMemberRange(await pausedDetails.json(), dojo, `${dojo}-member-4`, pastRange)
        .entries.length,
      paused?.count,
    )
    const literal = await read(`${query}&q=${encodeURIComponent('%_\\')}`)
    assert.deepEqual(
      literal.members.map((member) => member.memberId),
      [`${dojo}-member-3`],
    )
    const phone = await read(`${query}&q=3333`)
    assert.equal(phone.members.length, 0)
    const expiredZero = await read(`${query}&q=${encodeURIComponent('만료0회')}`)
    assert.equal(expiredZero.members.length, 0)
    assert(all.members.every((member) => typeof member.count === 'number' && member.count > 0))
    const hiddenZero = await read(
      `${query}&q=${encodeURIComponent('만료0회')}&includeExpired=false`,
    )
    assert.equal(hiddenZero.members.length, 0)
    const selectedZero = await read(
      `${query}&q=${encodeURIComponent('만료0회')}&includeExpired=false&selectedMemberId=${dojo}-member-96`,
    )
    assert.equal(selectedZero.body.excludedSelectedMemberId, `${dojo}-member-96`)
    assert.equal(selectedZero.members.length, 0)
    const pastEnd = addDays(today, -1)
    const pastQuery = `?startDate=${range.startDate}&endDate=${pastEnd}&q=${encodeURIComponent('동명이인')}`
    const pastResponse = await runtimeFetch(`${path}${pastQuery}`, { headers })
    assert.equal(pastResponse.status, 200)
    const past: unknown = await pastResponse.json()
    assert(isRecord(past) && Array.isArray(past.members))
    assert.equal(past.today, today)
    assert.equal(past.endDate, pastEnd)
    const pastMember: unknown = past.members.find(
      (item: unknown) => isRecord(item) && item.memberId === `${dojo}-member-0`,
    )
    assert(isRecord(pastMember) && pastMember.expired === true && pastMember.count === 26)
    const concurrentDatabase = new Proxy(database, {
      get(target, property, receiver) {
        if (property !== 'withSession') return Reflect.get(target, property, receiver)
        return (constraint: D1SessionConstraint) => {
          assert.equal(constraint, 'first-primary')
          const session = target.withSession(constraint)
          return new Proxy(session, {
            get(current, name, currentReceiver) {
              if (name !== 'batch') return Reflect.get(current, name, currentReceiver)
              return async (statements: D1PreparedStatement[]) => {
                assert.equal(statements.length, 2)
                const result = await current.batch(statements)
                await database.batch([
                  database
                    .prepare(
                      'INSERT INTO membership_periods(id,dojo_id,member_id,start_date,end_date,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)',
                    )
                    .bind(
                      `${dojo}-period-new`,
                      dojo,
                      `${dojo}-member-0`,
                      today,
                      today,
                      'active',
                      now,
                      now,
                    ),
                  database
                    .prepare('UPDATE members SET current_period_id=? WHERE dojo_id=? AND id=?')
                    .bind(`${dojo}-period-new`, dojo, `${dojo}-member-0`),
                ])
                return result
              }
            },
          })
        }
      },
    })
    const beforeRenewal = await readAdminAttendanceMembers(
      concurrentDatabase,
      actor,
      dojo,
      range,
      '동명이인',
      false,
      today,
      now,
      `${dojo}-member-0`,
    )
    assert.equal(beforeRenewal.excludedSelectedMemberId, `${dojo}-member-0`)
    assert(!beforeRenewal.members.some((member) => member.memberId === `${dojo}-member-0`))
    const renewed = await read(`${query}&q=${encodeURIComponent('동명이인')}&includeExpired=false`)
    const renewedMember = renewed.members.find((member) => member.memberId === `${dojo}-member-0`)
    assert(renewedMember && renewedMember.expired === false && renewedMember.count === 27)
    const selectedRenewed = await read(
      `${query}&q=${encodeURIComponent('동명이인')}&includeExpired=false&selectedMemberId=${dojo}-member-0`,
    )
    assert.equal(selectedRenewed.body.excludedSelectedMemberId, null)
    assert(selectedRenewed.members.some((member) => member.memberId === `${dojo}-member-0`))
    for (const suffix of [
      '?includeExpired=yes',
      '?includeExpired=true&includeExpired=false',
      '?q=a&q=b',
      `?q=${'a'.repeat(101)}`,
      '?selectedMemberId=',
      '?selectedMemberId=one&selectedMemberId=two',
      '?selectedMemberId=invalid%20id',
      `?selectedMemberId=${'a'.repeat(101)}`,
    ]) {
      const invalid = await runtimeFetch(`${path}${suffix}`, { headers })
      assert.equal(invalid.status, 400)
      const failure: unknown = await invalid.json()
      assert(isRecord(failure) && failure.code === 'INVALID_INPUT' && !('members' in failure))
    }
  } finally {
    await database
      .prepare('DELETE FROM membership_pauses WHERE dojo_id=? AND id=?')
      .bind(dojo, `${dojo}-status-pause`)
      .run()
    await database
      .prepare(
        'UPDATE members SET current_period_id=NULL WHERE dojo_id=? AND current_period_id LIKE ?',
      )
      .bind(dojo, `${dojo}-period-%`)
      .run()
    await database
      .prepare('DELETE FROM membership_periods WHERE dojo_id=? AND id LIKE ?')
      .bind(dojo, `${dojo}-period-%`)
      .run()
  }
  return path
}

/** 실제 인증 workerd HTTP에서 전체 반환·양끝 경계·입력 거절·현재 지점 권한을 검사한다. */
export async function verifyAttendanceRangeRuntime(
  database: D1Database,
  rootActor: MemberActor,
  today: string,
  now: string,
  runtimeFetch: (path: string, init?: RequestInit) => Promise<Response>,
) {
  const dojo = 'attendance-range-http',
    otherDojo = 'attendance-range-other'
  const origin = 'http://localhost:5173'
  const range = resolveAttendanceRange({ period: '1m' }, today)
  await rangeDojo(database, dojo, now)
  await rangeDojo(database, otherDojo, now)
  try {
    await rangeMembers(database, dojo, range.startDate, now)
    await rangeMembers(database, otherDojo, range.startDate, now)
    await database
      .prepare('UPDATE members SET name=? WHERE dojo_id=? AND id=?')
      .bind('동명이인', otherDojo, `${otherDojo}-member-0`)
      .run()
    const approvalId = await createAdminAccountStore(database).requestApproval(
      {
        sub: 'synthetic-attendance-range-admin',
        email: 'attendance-range@example.test',
        name: '기간 조회 검증 관리자',
      },
      now,
    )
    const approved = await createAdminManagementStore(database).approve(
      rootActor,
      { requestId: approvalId, role: 'branch_admin', dojoIds: [dojo] },
      now,
    )
    const issued = await createAdminSessionStore(database).issue(approved.id, now)
    const actor = { adminId: approved.id, version: approved.version, credential: issued.credential }
    const headers = {
      Origin: origin,
      Cookie: `bjj_admin=${actor.credential}`,
      'X-Bjj-Request': '1',
      'X-Bjj-Admin-Version': String(actor.version),
    }
    const path = `/api/admin/dojos/${dojo}/attendances`
    const inserts = Array.from({ length: 29 }, (_, index) => {
      const branch = index === 28 ? otherDojo : dojo
      const dates = [
        range.endDate,
        addDays(range.startDate, -1),
        addDays(range.endDate, 1),
        range.startDate,
      ]
      const date = index === 2 ? range.endDate : (dates[index - 25] ?? range.startDate)
      return database
        .prepare(
          "INSERT INTO attendances(id,dojo_id,member_id,attendance_date,checked_in_at,source,created_by_admin_id,reason,created_at) VALUES(?,?,?,?,?,'admin',?,?,?)",
        )
        .bind(
          `${branch}-attendance-${index}`,
          branch,
          `${branch}-member-${index}`,
          date,
          `${date}T00:00:00.000Z`,
          rootActor.adminId,
          '기간 HTTP 검증',
          now,
        )
    })
    await database.batch(inserts)
    const query = `?startDate=${range.startDate}&endDate=${range.endDate}`
    const response = await runtimeFetch(`${path}${query}`, { headers })
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('Cache-Control'), 'no-store')
    const records = parseAttendanceRange(await response.json(), dojo, range)
    assert.equal(
      records.entries.length,
      26,
      '기존 페이지 크기 20건보다 많은 전체 결과를 반환해야 합니다.',
    )
    assert.equal(new Set(records.entries.map((entry) => entry.id)).size, 26)
    assert.equal(records.entries[0].attendanceDate, range.endDate)
    assert.equal(records.entries.at(-1)?.attendanceDate, range.startDate)
    assert(!('pagination' in records))
    for (const period of ['1m', '3m', '6m', '12m'] satisfies AttendanceRangePreset[]) {
      const preset = await runtimeFetch(`${path}?period=${period}`, { headers })
      assert.equal(preset.status, 200)
      const selected = parseAttendanceRange(await preset.json(), dojo, { period })
      assert.deepEqual(
        { startDate: selected.startDate, endDate: selected.endDate },
        resolveAttendanceRange({ period }, today),
      )
      assert.equal(selected.entries.length, period === '1m' ? 26 : 27)
    }
    for (const suffix of ['', '?period=today', `?date=${today}`]) {
      const daily = await runtimeFetch(`${path}${suffix}`, { headers })
      assert.equal(daily.status, 200)
      const selected = parseAttendanceRange(await daily.json(), dojo, { period: 'today' })
      assert.equal(selected.entries.length, 2)
      assert.equal(selected.startDate, today)
      assert.equal(selected.endDate, today)
    }
    const newPaths = await verifyAttendanceSummaryRuntime(
      database,
      actor,
      dojo,
      range,
      now,
      headers,
      runtimeFetch,
    )
    const membersPath = await verifyAttendanceMembersRuntime(
      database,
      actor,
      dojo,
      otherDojo,
      range,
      now,
      headers,
      runtimeFetch,
    )
    const readPaths = [path, ...newPaths, membersPath]
    const memberSearchPath = `/api/admin/dojos/${dojo}/members?status=all&q=${encodeURIComponent('동명이인')}`
    assert.equal(
      (await runtimeFetch(memberSearchPath.replace(dojo, otherDojo), { headers })).status,
      403,
    )
    for (const suffix of [
      '?page=1',
      '?period=2m',
      '?period=1m&period=3m',
      '?date=2026-02-30',
      '?startDate=2026-10-07',
      '?endDate=2026-10-07',
      '?startDate=2026-10-08&endDate=2026-10-07',
      '?startDate=2026-10-07&startDate=2026-10-06&endDate=2026-10-08',
      '?period=today&startDate=2026-10-07&endDate=2026-10-07',
      '?date=2026-10-07&period=today',
      '?unknown=1',
    ]) {
      for (const readPath of readPaths) {
        const invalid = await runtimeFetch(`${readPath}${suffix}`, { headers })
        assert.equal(invalid.status, 400, `${readPath}${suffix}`)
        assert.equal(invalid.headers.get('Cache-Control'), 'no-store')
        const failure: unknown = await invalid.json()
        assert(
          isRecord(failure) &&
            failure.code === 'INVALID_INPUT' &&
            !('entries' in failure) &&
            !('members' in failure),
        )
      }
    }
    for (const readPath of readPaths) {
      const readQuery =
        readPath === membersPath ? `${query}&selectedMemberId=${dojo}-member-0` : query
      assert.equal(
        (await runtimeFetch(readPath, { headers: { ...headers, Cookie: '' } })).status,
        401,
      )
      assert.equal(
        (
          await runtimeFetch(readPath, {
            headers: { ...headers, Origin: 'https://foreign.example' },
          })
        ).status,
        403,
      )
      assert.equal(
        (
          await runtimeFetch(readPath, {
            headers: { ...headers, 'X-Bjj-Admin-Version': String(actor.version + 1) },
          })
        ).status,
        409,
      )
      assert.equal(
        (await runtimeFetch(readPath.replace(dojo, otherDojo) + readQuery, { headers })).status,
        403,
      )
      assert.equal((await runtimeFetch(readPath, { method: 'POST', headers })).status, 405)
      const unavailable = await adminAttendanceResponse(
        new Request(`${origin}${readPath}${readQuery}`, { headers }),
        {
          APP_ENV: 'test',
          TEST_TODAY: today,
          AUTH_ENABLED: 'true',
          AUTH_ORIGIN: origin,
          GOOGLE_CLIENT_ID: 'synthetic-device-client',
          DB: new Proxy(database, {
            get(target, property, receiver) {
              if (property === 'withSession')
                return () => {
                  throw new Error('synthetic range database failure')
                }
              return Reflect.get(target, property, receiver)
            },
          }),
        },
        { sessions: createAdminSessionStore(database), now: () => new Date(now) },
      )
      assert.equal(unavailable.status, 503)
      assert.equal(unavailable.headers.get('Cache-Control'), 'no-store')
      const failure: unknown = await unavailable.json()
      assert(
        isRecord(failure) &&
          failure.code === 'DATABASE_UNAVAILABLE' &&
          !('entries' in failure) &&
          !('members' in failure) &&
          !('excludedSelectedMemberId' in failure),
      )
    }
    await verifyAttendanceCalendarRuntime(database, actor, dojo, now, headers, runtimeFetch)
    await database
      .prepare('DELETE FROM admin_dojo_permissions WHERE admin_id=? AND dojo_id=?')
      .bind(actor.adminId, dojo)
      .run()
    const revokedSearch = await runtimeFetch(memberSearchPath, { headers })
    assert.equal(revokedSearch.status, 403)
    const deniedSearch: unknown = await revokedSearch.json()
    assert(isRecord(deniedSearch) && !('members' in deniedSearch))
    for (const readPath of readPaths) {
      const readQuery =
        readPath === membersPath ? `${query}&selectedMemberId=${dojo}-member-0` : query
      const revoked = await runtimeFetch(`${readPath}${readQuery}`, { headers })
      assert.equal(revoked.status, 403)
      const denied: unknown = await revoked.json()
      assert(
        isRecord(denied) &&
          !('entries' in denied) &&
          !('members' in denied) &&
          !('excludedSelectedMemberId' in denied),
      )
    }
    await assert.rejects(
      () => readAdminAttendanceRange(database, actor, dojo, range, today, now),
      (error: unknown) => error instanceof AuthError && error.status === 403,
    )
    await assert.rejects(
      () => readAdminAttendanceSummary(database, actor, dojo, range, today, now),
      (error: unknown) => error instanceof AuthError && error.status === 403,
    )
    await assert.rejects(
      () => readAdminAttendanceMembers(database, actor, dojo, range, '', true, today, now),
      (error: unknown) => error instanceof AuthError && error.status === 403,
    )
    await assert.rejects(
      () =>
        readAdminAttendanceMemberRange(
          database,
          actor,
          dojo,
          `${dojo}-member-0`,
          range,
          today,
          now,
        ),
      (error: unknown) => error instanceof AuthError && error.status === 403,
    )
    console.log(
      '실제 인증 HTTP 기간 전체·회원 집계 26명/52회·회원 상세 27건·동명이인 검색과 ID 결합·0회·탈퇴 이력·admin+kiosk·정정/재확인 횟수 불변·양끝 포함·기존 페이지 유지·무효/중복/혼합 조건·세션/버전/권한 해제·DB 503 검증 통과.',
    )
  } finally {
    await removeRangeDojo(database, dojo)
    await removeRangeDojo(database, otherDojo)
  }
}
