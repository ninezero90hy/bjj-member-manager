/** 11자리 전화번호를 화면에서 3-4-4로 표시하며 그 밖의 기존 값은 보존한다. */
export function formatPhoneNumber(phone: string): string {
  const groups = /^(\d{3})-?(\d{4})-?(\d{4})$/.exec(phone)
  if (!groups) return phone
  return `${groups[1]}-${groups[2]}-${groups[3]}`
}

export const MOBILE_PHONE_PREFIXES = ['010', '011', '016', '017', '018', '019'] as const
export const INVALID_MEMBER_PHONE = {
  code: 'INVALID_MEMBER_PHONE',
  message: '휴대전화 앞번호와 자릿수를 확인해주세요.',
}

export type MemberPhoneParts = { prefix: string; middle: string; last: string }

export function mobilePhoneFieldError(parts: MemberPhoneParts) {
  if (!MOBILE_PHONE_PREFIXES.some((prefix) => prefix === parts.prefix))
    return { field: 'prefix', message: '휴대전화 앞번호를 선택해주세요.' }
  if (parts.prefix === '010' && !/^\d{4}$/.test(parts.middle))
    return { field: 'middle', message: '가운데 번호를 4자리로 입력해주세요.' }
  if (!/^\d{3,4}$/.test(parts.middle))
    return { field: 'middle', message: '가운데 번호를 3~4자리로 입력해주세요.' }
  if (!/^\d{4}$/.test(parts.last))
    return { field: 'last', message: '마지막 번호를 4자리로 입력해주세요.' }
  return undefined
}

export function parseMobilePhoneParts(value: string): MemberPhoneParts | undefined {
  const number =
    /^(\d{3})-(\d{3,4})-(\d{4})$/.exec(value) ?? /^(\d{3})(\d{3,4})(\d{4})$/.exec(value)
  if (!number) return undefined
  const parts = { prefix: number[1], middle: number[2], last: number[3] }
  if (mobilePhoneFieldError(parts)) return undefined
  return parts
}

/** 기존 번호는 화면에서 나눠서 표시하되 저장된 숫자의 순서는 보존한다. */
export function splitSavedPhone(value: string): MemberPhoneParts {
  const mobile = parseMobilePhoneParts(value)
  if (mobile) return mobile
  const formatted = /^(\d+)-(\d+)-(\d+)$/.exec(value)
  if (formatted) return { prefix: formatted[1], middle: formatted[2], last: formatted[3] }
  const digits = value.replace(/\D/g, '')
  const prefixLength = digits.startsWith('02') ? 2 : Math.max(0, Math.min(3, digits.length - 4))
  const lastStart = Math.max(prefixLength, digits.length - 4)
  return {
    prefix: digits.slice(0, prefixLength),
    middle: digits.slice(prefixLength, lastStart),
    last: digits.slice(lastStart),
  }
}
