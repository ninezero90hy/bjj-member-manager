import { describe, expect, it } from 'vitest'
import { parseMemberRegistration } from './memberManagement.ts'

const registration = {
  name: ' 가상 회원 ',
  phone: '010-1234-5678',
  registeredDate: '2026-10-07',
  note: ' 가상 메모 ',
}

describe('회원 등록 입력', () => {
  it('이름·메모를 정리하고 공유 가능한 전화번호를 숫자로 정규화한다', () => {
    expect(parseMemberRegistration(registration)).toEqual({
      name: '가상 회원',
      phone: '01012345678',
      registeredDate: '2026-10-07',
      note: '가상 메모',
    })
  })
  it.each([
    null,
    [],
    { ...registration, name: '' },
    { ...registration, name: 'a'.repeat(101) },
    { ...registration, phone: '010hello12345678' },
    { ...registration, phone: '123' },
    { ...registration, registeredDate: '2026-02-29' },
    { ...registration, registeredDate: '2026-1-1' },
    { ...registration, note: 'a'.repeat(2001) },
    { ...registration, dojoId: 'other-dojo' },
    { ...registration, membership: { startDate: '2026-10-07' } },
  ])('외부 무효 입력과 범위 밖 필드를 거절한다', (value) => {
    expect(() => parseMemberRegistration(value)).toThrow(RangeError)
  })
})
