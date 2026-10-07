import { describe, expect, it } from 'vitest'
import { parseMemberEdit, parseMemberWithdrawal } from './memberChanges'

const input = {
  name: '가상 회원',
  phone: '010-1234-5678',
  registeredDate: '2026-10-07',
  note: '',
  version: 1,
}
describe('회원 수정·탈퇴 계약', () => {
  it('전화번호 정규화와 버전을 함께 검증한다', () => {
    expect(parseMemberEdit(input)).toEqual({ ...input, phone: '01012345678' })
    expect(parseMemberWithdrawal({ version: 2 })).toEqual({ version: 2 })
  })
  it.each([0, -1, 1.5, '1', Number.MAX_SAFE_INTEGER])('잘못된 버전 %s을 거절한다', (version) => {
    expect(() => parseMemberEdit({ ...input, version })).toThrow()
    expect(() => parseMemberWithdrawal({ version })).toThrow()
  })
  it('임의 복구·지점·상태 변경을 거절한다', () => {
    expect(() => parseMemberWithdrawal({ version: 1, withdrawnAt: null })).toThrow()
    expect(() => parseMemberEdit({ ...input, branchId: 'foreign' })).toThrow()
  })
})
