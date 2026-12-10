import { describe, expect, it } from 'vitest'
import { parseAdminDashboard, type AdminDashboard, type ExpiringMember } from './adminDashboard'

const member: ExpiringMember = { id: 'same-0000', name: '동명회원', endDate: '2026-10-07' }
const envelope: AdminDashboard = {
  branchId: 'rouge-suwon',
  today: '2026-10-07',
  expiryThrough: '2026-10-14',
  attendanceCount: 0,
  activeCount: 1,
  expiringCount: 1,
  members: [member],
}
describe('만료 목록 표시 필드 호환', () => {
  it('기존 세 필드를 유지하고 새 필드의 선행 0과 구매 결측을 보존한다', () => {
    const display = { phoneLast4: '0000', registeredDate: '2024-02-29', productName: null }
    expect(
      parseAdminDashboard({ ...envelope, members: [{ ...member, ...display }] }, envelope.branchId)
        .members[0],
    ).toEqual({ ...member, ...display })
    expect(parseAdminDashboard(envelope, envelope.branchId).members[0]).toEqual(member)
  })
  it.each([
    { phoneLast4: '123' },
    { phoneLast4: 1234 },
    { phoneLast4: null },
    { phoneLast4: '01000000000' },
    { registeredDate: '2026-02-29' },
    { registeredDate: null },
    { productName: '' },
    { productName: ' ' },
    { productName: 3 },
  ])('존재하는 잘못된 표시값을 거절한다 (%j)', (display) => {
    expect(() =>
      parseAdminDashboard({ ...envelope, members: [{ ...member, ...display }] }, envelope.branchId),
    ).toThrow(RangeError)
  })
})
