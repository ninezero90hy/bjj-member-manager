import { addDays, getMembershipStatus } from './membership.ts'
import type { Member, MembershipStatus } from './types.ts'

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

type ReservationDates = { startDate: string; endDate: string }

export type MemberReservation = ReservationDates &
  (
    | {
        type: 'membership'
        periodId: string
        periodVersion: number
        productName: string
        estimatedStart?: true
        fixedEnd?: true
      }
    | { type: 'pause' }
  )

export function parseMemberReservation(value: unknown): MemberReservation {
  if (
    !value ||
    typeof value !== 'object' ||
    !('startDate' in value) ||
    typeof value.startDate !== 'string' ||
    !('endDate' in value) ||
    typeof value.endDate !== 'string' ||
    !('type' in value)
  )
    throw new RangeError('회원 예약 정보를 확인해주세요.')
  const startDate = addDays(value.startDate, 0)
  const endDate = addDays(value.endDate, 0)
  if (startDate > endDate) throw new RangeError('회원 예약 기간을 확인해주세요.')
  if (value.type === 'pause') return { type: 'pause', startDate, endDate }
  if (
    value.type !== 'membership' ||
    !('periodId' in value) ||
    typeof value.periodId !== 'string' ||
    !('periodVersion' in value) ||
    typeof value.periodVersion !== 'number' ||
    !Number.isSafeInteger(value.periodVersion) ||
    value.periodVersion < 1 ||
    !('productName' in value) ||
    typeof value.productName !== 'string'
  )
    throw new RangeError('예약 회원권을 확인해주세요.')
  return {
    type: 'membership',
    startDate,
    endDate,
    periodId: value.periodId,
    periodVersion: value.periodVersion,
    productName: value.productName,
    ...('estimatedStart' in value && (value.estimatedStart === true || value.estimatedStart === 1)
      ? { estimatedStart: true as const }
      : {}),
    ...('fixedEnd' in value && (value.fixedEnd === true || value.fixedEnd === 1)
      ? { fixedEnd: true as const }
      : {}),
  }
}

export type RegisteredMember = Member & {
  reservation?: MemberReservation
  currentPeriodVersion?: number | null
  registeredDate: string
  withdrawnAt: string | null
  version: number
}

export type MemberState = MembershipStatus | 'withdrawn'
export type ManagedMember = RegisteredMember & { status: MemberState }
export type MemberSearch = { q: string; status: MemberState | 'all'; page: number }
export type MemberListSearch = Omit<MemberSearch, 'page'> & { productIds?: string[] }
export type MemberList = {
  branchId: string
  members: ManagedMember[]
  today: string
  productIds?: string[]
}
export const MEMBER_STATES: readonly MemberState[] = [
  'active',
  'expired',
  'paused',
  'withdrawn',
  'refunded',
  'upcoming',
  'none',
]
const MAX_MEMBER_PAGE = 1_000
export const MAX_MEMBER_SEARCH_LENGTH = 100
export const MAX_MEMBER_PRODUCT_FILTERS = 50

/** 탈퇴 상태를 우선하며 현재 기간·실제 휴회와 명시한 한국 날짜로 목록 상태를 구한다. */
export function getMemberState(member: RegisteredMember, today: string): MemberState {
  if (member.withdrawnAt !== null) return 'withdrawn'
  return getMembershipStatus(member, today)
}

/** 중복·미지원 조건과 무제한 페이지를 거절하며 검색어를 서버 계약으로 정리한다. */
export function parseMemberSearch(parameters: URLSearchParams): MemberSearch {
  const supported = ['q', 'status', 'page']
  if (
    [...parameters.keys()].some((key) => !supported.includes(key)) ||
    supported.some((key) => parameters.getAll(key).length > 1)
  )
    throw new RangeError('회원 검색 조건을 확인해주세요.')
  const q = (parameters.get('q') ?? '').trim()
  const state = parameters.get('status') ?? 'all'
  const rawPage = parameters.get('page') ?? '1'
  if (
    q.length > MAX_MEMBER_SEARCH_LENGTH ||
    !/^[1-9]\d{0,3}$/.test(rawPage) ||
    Number(rawPage) > MAX_MEMBER_PAGE
  )
    throw new RangeError('회원 검색 조건을 확인해주세요.')
  if (state === 'all') return { q, status: state, page: Number(rawPage) }
  const status = MEMBER_STATES.find((candidate) => candidate === state)
  if (!status) throw new RangeError('회원 상태를 확인해주세요.')
  return { q, status, page: Number(rawPage) }
}

/** 기존 페이지 입력은 검증하되 회원 목록의 검색 조건에서는 제외한다. */
export function parseMemberListSearch(parameters: URLSearchParams): MemberListSearch {
  const values = parameters.getAll('productIds')
  if (values.length > 1) throw new RangeError('회원권 상품 조회 조건을 확인해주세요.')
  const remaining = new URLSearchParams(parameters)
  remaining.delete('productIds')
  const { q, status } = parseMemberSearch(remaining)
  if (values.length === 0) return { q, status }
  const ids = values[0].split(',')
  if (
    ids.length > MAX_MEMBER_PRODUCT_FILTERS ||
    ids.some((id) => !/^[A-Za-z0-9_-]{1,100}$/.test(id))
  )
    throw new RangeError('회원권 상품 조회 조건을 확인해주세요.')
  return { q, status, productIds: [...new Set(ids)] }
}

export const DUPLICATE_MEMBER_REGISTRATION = {
  code: 'DUPLICATE_MEMBER',
  message: '같은 이름과 전화번호로 등록된 회원이 있습니다. 회원 목록에서 확인해주세요.',
} as const

export const MEMBER_REGISTRATION_BUSY = {
  code: 'MEMBER_REGISTRATION_BUSY',
  message: '같은 전화번호의 다른 등록을 확인 중입니다. 잠시 후 다시 저장해주세요.',
} as const

export class MemberRegistrationFieldError extends RangeError {
  readonly field: keyof MemberRegistration

  constructor(field: keyof MemberRegistration, message: string) {
    super(message)
    this.field = field
  }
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
    throw new MemberRegistrationFieldError('name', '회원 이름을 확인해주세요.')
  if (value.phone.length > MAX_PHONE_INPUT_LENGTH || !/^[0-9 ()+-]+$/.test(value.phone))
    throw new MemberRegistrationFieldError('phone', '전화번호를 확인해주세요.')
  const phone = value.phone.replace(/\D/g, '')
  if (phone.length < 4 || phone.length > MAX_PHONE_LENGTH)
    throw new MemberRegistrationFieldError('phone', '전화번호를 확인해주세요.')
  if (note.length > MAX_MEMBER_NOTE_LENGTH || note.includes('\0'))
    throw new MemberRegistrationFieldError('note', '메모를 확인해주세요.')
  try {
    addDays(value.registeredDate, 0)
  } catch {
    throw new MemberRegistrationFieldError('registeredDate', '등록일을 확인해주세요.')
  }
  return { name, phone, registeredDate: value.registeredDate, note }
}
