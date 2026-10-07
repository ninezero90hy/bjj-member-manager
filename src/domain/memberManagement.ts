import { addDays } from './membership.ts'
import type { Member } from './types.ts'

const MAX_MEMBER_NAME_LENGTH = 100
const MAX_PHONE_LENGTH = 15
const MAX_PHONE_INPUT_LENGTH = 32
const MAX_MEMBER_NOTE_LENGTH = 2_000
const FIRST_PRINTABLE_CHARACTER = 32
const DELETE_CHARACTER = 127
const REGISTRATION_FIELDS = ['name', 'phone', 'registeredDate', 'note']

export type MemberRegistration = {
  name: string
  phone: string
  registeredDate: string
  note: string
}

export type RegisteredMember = Member & {
  registeredDate: string
  withdrawnAt: string | null
  version: number
}

function invalidRegistration(): never {
  throw new RangeError('회원 이름·전화번호·등록일·메모를 확인해주세요.')
}

/** 외부 회원 등록 입력을 검증하고 전화번호를 숫자로 정규화한다. */
export function parseMemberRegistration(value: unknown): MemberRegistration {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    return invalidRegistration()
  if (Object.keys(value).some((key) => !REGISTRATION_FIELDS.includes(key)))
    return invalidRegistration()
  if (
    !('name' in value) ||
    typeof value.name !== 'string' ||
    !('phone' in value) ||
    typeof value.phone !== 'string' ||
    !('registeredDate' in value) ||
    typeof value.registeredDate !== 'string' ||
    !('note' in value) ||
    typeof value.note !== 'string'
  )
    return invalidRegistration()
  const name = value.name.trim()
  const note = value.note.trim()
  const hasControlCharacter = Array.from(name).some((character) => {
    const code = character.charCodeAt(0)
    return code < FIRST_PRINTABLE_CHARACTER || code === DELETE_CHARACTER
  })
  if (!name || name.length > MAX_MEMBER_NAME_LENGTH || hasControlCharacter)
    return invalidRegistration()
  if (value.phone.length > MAX_PHONE_INPUT_LENGTH || !/^[0-9 ()+-]+$/.test(value.phone))
    return invalidRegistration()
  const phone = value.phone.replace(/\D/g, '')
  if (
    phone.length < 4 ||
    phone.length > MAX_PHONE_LENGTH ||
    note.length > MAX_MEMBER_NOTE_LENGTH ||
    note.includes('\0')
  )
    return invalidRegistration()
  try {
    addDays(value.registeredDate, 0)
  } catch {
    return invalidRegistration()
  }
  return { name, phone, registeredDate: value.registeredDate, note }
}
