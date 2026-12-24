import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import type { D1Database } from '@cloudflare/workers-types'
import {
  parseAttendanceMemberRange,
  parseAttendanceSummary,
  parseAttendanceMembers,
  type AttendanceEntry,
  type AttendanceMemberRange,
} from '../src/domain/adminAttendance.ts'
import { isRecord } from '../workers/auth/http.ts'
import type { MemberActor } from '../workers/members/registration.ts'
import {
  CALENDAR_ENTRIES,
  CALENDAR_MEMBERS,
  CALENDAR_RANGE,
  LONG_CALENDAR_RANGE,
  NOVEMBER_2025_DAYS,
} from './attendance-calendar-fixtures.ts'

/** 인증 workerd HTTP와 격리 D1에서 C안의 동명이인·0회·부분 월·장기 합계를 대조한다. */
export async function verifyAttendanceCalendarRuntime(
  database: D1Database,
  actor: MemberActor,
  dojo: string,
  now: string,
  headers: Record<string, string>,
  runtimeFetch: (path: string, init?: RequestInit) => Promise<Response>,
) {
  const memberId = (id: string) => `${dojo}-${id}`
  const deviceId = `${dojo}-calendar-device`
  await database.batch([
    database
      .prepare(
        'INSERT INTO kiosk_devices(id,dojo_id,name,credential_hash,created_by_admin_id,created_at) VALUES(?,?,?,?,?,?)',
      )
      .bind(deviceId, dojo, '달력 검증 가상 기기', `synthetic-${deviceId}`, actor.adminId, now),
    ...CALENDAR_MEMBERS.map((member) =>
      database
        .prepare(
          'INSERT INTO members(id,dojo_id,name,phone,phone_last4,registered_date,withdrawn_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)',
        )
        .bind(
          memberId(member.id),
          dojo,
          member.name,
          member.phone,
          member.phone.slice(-4),
          member.registeredDate,
          member.id === 'calendar-kim-four' ? now : null,
          now,
          now,
        ),
    ),
  ])
  const firstEntry = CALENDAR_ENTRIES.find((entry) => entry.memberId === 'calendar-kim-five')
  assert(firstEntry)
  const boundaryEntries: AttendanceEntry[] = ['2026-09-30', '2026-11-16'].map((date) => ({
    ...firstEntry,
    id: `boundary-${date}`,
    memberId: 'calendar-kim-five',
    attendanceDate: date,
    checkedInAt: `${date}T10:30:00.000Z`,
    source: 'admin',
    reason: '부분 월 경계 검증',
  }))
  await database.batch(
    [...CALENDAR_ENTRIES, ...boundaryEntries].map((entry) =>
      database
        .prepare(
          'INSERT INTO attendances(id,dojo_id,member_id,attendance_date,checked_in_at,source,kiosk_device_id,created_by_admin_id,reason,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)',
        )
        .bind(
          `${dojo}-${entry.id}`,
          dojo,
          memberId(entry.memberId),
          entry.attendanceDate,
          entry.checkedInAt,
          entry.source,
          entry.source === 'kiosk' ? deviceId : null,
          entry.source === 'admin' ? actor.adminId : null,
          entry.reason,
          now,
        ),
    ),
  )
  const query = (range: { startDate: string; endDate: string }) =>
    `?startDate=${range.startDate}&endDate=${range.endDate}`
  const base = `/api/admin/dojos/${dojo}`
  const summaryResponse = await runtimeFetch(
    `${base}/attendances/summary${query(CALENDAR_RANGE)}`,
    { headers },
  )
  assert.equal(summaryResponse.status, 200)
  assert.equal(summaryResponse.headers.get('Cache-Control'), 'no-store')
  const summary = parseAttendanceSummary(await summaryResponse.json(), dojo, CALENDAR_RANGE)
  const selected: AttendanceMemberRange[] = []
  for (const [id, count] of [
    ['calendar-kim-five', 5],
    ['calendar-kim-four', 4],
    ['calendar-zero', 0],
  ] as const) {
    const response = await runtimeFetch(
      `${base}/members/${memberId(id)}/attendances/range${query(CALENDAR_RANGE)}`,
      { headers },
    )
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('Cache-Control'), 'no-store')
    const result = parseAttendanceMemberRange(
      await response.json(),
      dojo,
      memberId(id),
      CALENDAR_RANGE,
    )
    assert.equal(result.entries.length, count)
    assert.equal(
      summary.members.find((member) => member.memberId === memberId(id))?.count ?? 0,
      count,
    )
    assert(result.entries.every((entry) => entry.memberId === memberId(id)))
    selected.push(result)
  }
  assert.deepEqual(
    selected[0].entries.map((entry) => entry.attendanceDate),
    ['2026-11-12', '2026-11-03', '2026-10-27', '2026-10-13', '2026-10-01'],
  )
  assert.equal(
    selected[0].entries.filter((entry) => entry.attendanceDate.startsWith('2026-10')).length,
    3,
  )
  assert.equal(
    selected[0].entries.filter((entry) => entry.attendanceDate.startsWith('2026-11')).length,
    2,
  )
  assert(!summary.members.some((member) => member.memberId === memberId('calendar-zero')))
  const rosterResponse = await runtimeFetch(`${base}/attendances/members${query(CALENDAR_RANGE)}`, {
    headers,
  })
  assert.equal(rosterResponse.status, 200)
  const roster = parseAttendanceMembers(
    await rosterResponse.json(),
    dojo,
    CALENDAR_RANGE,
    '',
    true,
  ).members
  for (const [id, count] of [
    ['calendar-kim-five', 5],
    ['calendar-kim-four', 4],
  ] as const) {
    assert.equal(roster.find((member) => member.memberId === memberId(id))?.count, count)
  }
  assert.equal(
    roster.find((member) => member.memberId === memberId('calendar-kim-five'))?.phoneLast4,
    '5678',
  )
  assert.equal(
    roster.find((member) => member.memberId === memberId('calendar-kim-four'))?.phoneLast4,
    '5678',
  )
  assert(!roster.some((member) => member.memberId === memberId('calendar-zero')))
  const searchResponse = await runtimeFetch(
    `${base}/members?q=${encodeURIComponent('박서연')}&status=all`,
    { headers },
  )
  assert.equal(searchResponse.status, 200)
  const search: unknown = await searchResponse.json()
  assert(isRecord(search) && Array.isArray(search.members))
  assert(
    search.members.some(
      (member: unknown) => isRecord(member) && member.id === memberId('calendar-zero'),
    ),
  )
  const sameNameResponse = await runtimeFetch(
    `${base}/members?q=${encodeURIComponent('김민준')}&status=all`,
    { headers },
  )
  assert.equal(sameNameResponse.status, 200)
  const sameName: unknown = await sameNameResponse.json()
  assert(isRecord(sameName) && Array.isArray(sameName.members))
  assert.equal(
    sameName.members.filter((member: unknown) => isRecord(member) && member.name === '김민준')
      .length,
    2,
  )
  assert(
    sameName.members.some(
      (member: unknown) =>
        isRecord(member) &&
        member.id === memberId('calendar-kim-four') &&
        member.status === 'withdrawn',
    ),
  )
  const longResponse = await runtimeFetch(
    `${base}/members/${memberId('calendar-long')}/attendances/range${query(LONG_CALENDAR_RANGE)}`,
    { headers },
  )
  assert.equal(longResponse.status, 200)
  const long = parseAttendanceMemberRange(
    await longResponse.json(),
    dojo,
    memberId('calendar-long'),
    LONG_CALENDAR_RANGE,
  )
  assert.equal(long.entries.length, 395)
  const november = long.entries.filter((entry) => entry.attendanceDate.startsWith('2025-11'))
  assert.deepEqual(
    november.map((entry) => entry.attendanceDate).sort(),
    NOVEMBER_2025_DAYS.map((day) => `2025-11-${String(day).padStart(2, '0')}`),
  )
  const seededDates = CALENDAR_ENTRIES.filter((entry) => entry.memberId === 'calendar-long')
    .map((entry) => entry.attendanceDate)
    .sort()
    .reverse()
  assert.deepEqual(
    long.entries.map((entry) => entry.attendanceDate),
    seededDates,
  )
  const monthCounts = new Map<string, number>()
  for (const entry of long.entries) {
    const month = entry.attendanceDate.slice(0, 7)
    monthCounts.set(month, (monthCounts.get(month) ?? 0) + 1)
  }
  const longSummaryResponse = await runtimeFetch(
    `${base}/attendances/summary${query(LONG_CALENDAR_RANGE)}`,
    { headers },
  )
  assert.equal(longSummaryResponse.status, 200)
  const longSummary = parseAttendanceSummary(
    await longSummaryResponse.json(),
    dojo,
    LONG_CALENDAR_RANGE,
  )
  assert.equal(
    longSummary.members.find((member) => member.memberId === memberId('calendar-long'))?.count,
    395,
  )
  const protectedPaths = [
    `${base}/attendances/summary${query(CALENDAR_RANGE)}`,
    `${base}/members/${memberId('calendar-kim-five')}/attendances/range${query(CALENDAR_RANGE)}`,
    `${base}/members?q=${encodeURIComponent('박서연')}&status=all`,
  ]
  for (const protectedPath of protectedPaths) {
    for (const [changedHeaders, status] of [
      [{ Cookie: '' }, 401],
      [{ 'X-Bjj-Admin-Version': String(actor.version + 1) }, 409],
      [{ Origin: 'https://foreign.example.test' }, 403],
    ] as const) {
      const denied = await runtimeFetch(protectedPath, {
        headers: { ...headers, ...changedHeaders },
      })
      assert.equal(denied.status, status)
      const failure: unknown = await denied.json()
      assert(isRecord(failure) && !('members' in failure) && !('entries' in failure))
    }
  }
  const evidence = {
    environment:
      'isolated local D1 + authenticated workerd HTTP; synthetic members; not production',
    range: CALENDAR_RANGE,
    selected,
    roster: roster.filter((member) =>
      CALENDAR_MEMBERS.some((fixture) => member.memberId === memberId(fixture.id)),
    ),
    summary: summary.members.filter((member) =>
      CALENDAR_MEMBERS.some((fixture) => member.memberId === memberId(fixture.id)),
    ),
    zeroMemberSearch: search,
    sameNameAndWithdrawnSearch: sameName,
    long: {
      startDate: long.startDate,
      endDate: long.endDate,
      memberId: long.memberId,
      total: long.entries.length,
      monthly: Object.fromEntries(monthCounts),
      novemberDates: november.map((entry) => entry.attendanceDate).sort(),
    },
    protectedPaths,
    deniedStatuses: [401, 409, 403],
  }
  const path = process.env.BJJ_ATTENDANCE_CALENDAR_EVIDENCE
  if (path) await writeFile(path, `${JSON.stringify(evidence, null, 2)}\n`)
  console.log(
    'C안 인증 HTTP·로컬 D1 동명이인 5/4회·0회 검색·탈퇴 보존·부분 월 경계·장기 395회/2025-11 16회 검증 통과.',
  )
}
