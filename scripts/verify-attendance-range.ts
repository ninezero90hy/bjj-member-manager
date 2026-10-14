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
  resolveAttendanceRange,
  type AttendanceRangePreset,
} from '../src/domain/adminAttendance.ts'
import { addDays, daysUntil } from '../src/domain/membership.ts'
import { readAdminAttendanceRange } from '../workers/attendance/admin-queries.ts'
import { adminAttendanceResponse } from '../workers/attendance/admin-router.ts'
import { createAdminAccountStore } from '../workers/auth/accounts.ts'
import { createAdminManagementStore } from '../workers/auth/management.ts'
import { createAdminSessionStore } from '../workers/auth/sessions.ts'
import { AuthError, credentialHash, isRecord } from '../workers/auth/http.ts'
import type { MemberActor } from '../workers/members/registration.ts'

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
    database.prepare('DELETE FROM attendances WHERE dojo_id=?').bind(dojo),
    database.prepare('DELETE FROM members WHERE dojo_id=?').bind(dojo),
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
          d1: metadata,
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
      const date = index < 25 ? range.startDate : dates[index - 25]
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
      assert.equal(selected.entries.length, 1)
      assert.equal(selected.startDate, today)
      assert.equal(selected.endDate, today)
    }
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
      const invalid = await runtimeFetch(`${path}${suffix}`, { headers })
      assert.equal(invalid.status, 400, suffix)
      assert.equal(invalid.headers.get('Cache-Control'), 'no-store')
      const failure: unknown = await invalid.json()
      assert(isRecord(failure) && failure.code === 'INVALID_INPUT' && !('entries' in failure))
    }
    assert.equal((await runtimeFetch(path, { headers: { ...headers, Cookie: '' } })).status, 401)
    assert.equal(
      (await runtimeFetch(path, { headers: { ...headers, Origin: 'https://foreign.example' } }))
        .status,
      403,
    )
    assert.equal(
      (await runtimeFetch(`/api/admin/dojos/${otherDojo}/attendances${query}`, { headers })).status,
      403,
    )
    assert.equal((await runtimeFetch(path, { method: 'POST', headers })).status, 405)
    const unavailable = await adminAttendanceResponse(
      new Request(`${origin}${path}${query}`, { headers }),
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
    assert(isRecord(failure) && failure.code === 'DATABASE_UNAVAILABLE' && !('entries' in failure))
    await database
      .prepare('DELETE FROM admin_dojo_permissions WHERE admin_id=? AND dojo_id=?')
      .bind(actor.adminId, dojo)
      .run()
    const revoked = await runtimeFetch(`${path}${query}`, { headers })
    assert.equal(revoked.status, 403)
    const denied: unknown = await revoked.json()
    assert(isRecord(denied) && !('entries' in denied))
    await assert.rejects(
      () => readAdminAttendanceRange(database, actor, dojo, range, today, now),
      (error: unknown) => error instanceof AuthError && error.status === 403,
    )
    console.log(
      '실제 인증 HTTP 출석 기간 전체 26건·양끝 포함·다른 지점/범위 제외·프리셋·오늘 alias·무효/중복/혼합 조건·세션/권한 해제·DB 503 검증 통과.',
    )
  } finally {
    await removeRangeDojo(database, dojo)
    await removeRangeDojo(database, otherDojo)
  }
}
