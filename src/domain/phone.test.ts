import { describe, expect, it } from 'vitest'
import { formatPhoneNumber, parseMobilePhoneParts, splitSavedPhone } from './phone'

describe('회원 휴대전화', () => {
  it.each(['0171234567', '017-123-4567'])('전체 번호 %s를 같은 세 칸으로 분리한다', (value) => {
    expect(parseMobilePhoneParts(value)).toEqual({ prefix: '017', middle: '123', last: '4567' })
  })

  it.each(['010-1234-5678', '01112345678', '0161234567', '0181234567', '0191234567'])(
    '앞번호별 유효한 번호 %s를 허용한다',
    (value) => expect(parseMobilePhoneParts(value)).toBeDefined(),
  )

  it.each(['0101234567', '010-1234-567', '017123456789', '07012345678', '010a2345678'])(
    '형식이 잘못된 번호 %s는 허용하지 않는다',
    (value) => expect(parseMobilePhoneParts(value)).toBeUndefined(),
  )

  it.each(['020000000', '02-000-0000', '16175550000', '1234', '001234567890123'])(
    '기존 %s의 숫자를 보존한다',
    (value) => {
      const { prefix, middle, last } = splitSavedPhone(value)
      expect(prefix + middle + last).toBe(value.replace(/\D/g, ''))
    },
  )
})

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
