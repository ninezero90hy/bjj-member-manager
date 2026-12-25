import assert from 'node:assert/strict'

const ENVELOPE_KEYS = [
  'branchId',
  'today',
  'expiryThrough',
  'attendanceCount',
  'activeCount',
  'expiringCount',
  'members',
  'recentlyExpiredMembers',
]
const MEMBER_KEYS = [
  'id',
  'name',
  'endDate',
  'phone',
  'phoneLast4',
  'registeredDate',
  'productName',
  'updatedAt',
  'lastAttendanceDate',
  'attendanceCount',
]
const RECENT_MEMBER_KEYS = [
  'id',
  'name',
  'endDate',
  'phone',
  'phoneLast4',
  'registeredDate',
  'productName',
  'membershipType',
]
export const DASHBOARD_SYNTHETIC_PHONES = ['01099119918', '01012340000', '01088883333']

function record(value: unknown): Record<string, unknown> {
  assert(value !== null && typeof value === 'object' && !Array.isArray(value))
  return Object.fromEntries(Object.entries(value))
}
function assertNoSyntheticPhone(value: unknown) {
  if (typeof value === 'string' || typeof value === 'number') {
    const digits = String(value).replace(/\D/g, '')
    for (const phone of DASHBOARD_SYNTHETIC_PHONES) {
      assert(!digits.includes(phone))
      if (typeof value === 'number') assert(digits !== String(Number(phone)))
    }
    return
  }
  if (Array.isArray(value)) {
    for (const entry of value) assertNoSyntheticPhone(entry)
    return
  }
  if (value !== null && typeof value === 'object')
    for (const entry of Object.values(value)) assertNoSyntheticPhone(entry)
}

/** 클라이언트 파싱 전에 새 서버 원시 응답의 허용 키와 전화번호의 단일 허용 위치를 검사한다. */
export function assertRawAdminDashboard(value: unknown) {
  const envelope = record(value)
  assert.deepEqual(Object.keys(envelope).sort(), [...ENVELOPE_KEYS].sort())
  for (const [rows, keys] of [
    [envelope.members, MEMBER_KEYS],
    [envelope.recentlyExpiredMembers, RECENT_MEMBER_KEYS],
  ] as const) {
    assert(Array.isArray(rows))
    for (const member of rows) {
      const row = record(member)
      const { phone, ...display } = row
      assert.deepEqual(Object.keys(row).sort(), [...keys].sort())
      assert(typeof phone === 'string' && /^\d{4,}$/.test(phone))
      assert.equal(phone.slice(-4), display.phoneLast4)
      assertNoSyntheticPhone(display)
    }
  }
  const { members: _members, recentlyExpiredMembers: _recent, ...summary } = envelope
  assertNoSyntheticPhone(summary)
}

/** 미지 키 제거와 허용 필드 속 원문 삽입으로 검사가 우회되지 않는지 확인한다. */
export function verifyRawAdminDashboardGuards(value: unknown) {
  const envelope = record(value)
  assert(Array.isArray(envelope.members) && envelope.members.length > 0)
  const member = record(envelope.members[0])
  for (const key of ['phone', 'note', 'payment', 'credential'])
    assert.throws(() =>
      assertRawAdminDashboard({ ...envelope, members: [{ ...member, [key]: 'hidden' }] }),
    )
  assert.throws(() => assertRawAdminDashboard({ ...envelope, secret: 'hidden' }))
  for (const key of MEMBER_KEYS)
    assert.throws(() =>
      assertRawAdminDashboard({
        ...envelope,
        members: [{ ...member, [key]: '합성 010-1234-0000' }],
      }),
    )
  assert.throws(() =>
    assertRawAdminDashboard({ ...envelope, members: [{ ...member, productName: 1012340000 }] }),
  )
  assertRawAdminDashboard(value)
  console.log(
    '현황 raw: 파싱 전 envelope/회원 허용키·모든 값 검사, 금지키/허용필드의 합성전화 주입 거절 통과.',
  )
}
