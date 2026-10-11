import { expect, it } from 'vitest'
import { formatPhoneNumber } from './phone.ts'

it.each([
  ['01011112222', '010-1111-2222'],
  ['01000000007', '010-0000-0007'],
  ['01112345678', '011-1234-5678'],
  ['010-1111-2222', '010-1111-2222'],
])('11자리 %s를 %s로 표시한다', (phone, expected) => {
  expect(formatPhoneNumber(phone)).toBe(expected)
})

it.each(['', '1001', '0212345678', '+821011112222', '123456789012345', '연락처 미등록'])(
  '3-4-4에 해당하지 않는 기존 값 %s는 그대로 표시한다',
  (phone) => {
    expect(formatPhoneNumber(phone)).toBe(phone)
  },
)
