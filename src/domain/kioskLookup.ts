import { addDays } from './membership.ts'
import type { MembershipStatus } from './types.ts'
export const KIOSK_SELECTION_LIFETIME_MS = 30_000
export const KIOSK_IDLE_MS = 30_000
export const KIOSK_RESULT_MS = 5_000
export type KioskCandidate = { displayName: string; selectionToken: string }
export type KioskLookup = {
  outcome: 'choose' | 'not_found' | 'manager_required'
  candidates: KioskCandidate[]
}
export type KioskSelection = {
  displayName: string
  today: string
  status: MembershipStatus
  productName: string | null
  endDate: string | null
  remainingDays: number
  remainingSessions?: 0
}
function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}
function keys(value: Record<string, unknown>, allowed: readonly string[]) {
  return Object.keys(value).every((key) => allowed.includes(key))
}
/** 원문은 보존하고 이름 비교에서만 한국어 조합과 화면 공백을 맞춘다. */
export function kioskNameComparisonKey(name: string): string {
  return name.normalize('NFC').replace(/\s+/gu, ' ').trim()
}

/** 화면에서 본인을 구분할 수 없는 후보가 있는지 확인한다. */
export function hasIndistinguishableKioskNames(names: readonly string[]): boolean {
  const displayKeys = names.map(kioskNameComparisonKey)
  return new Set(displayKeys).size !== names.length
}

/** 최소 후보 이외의 정보와 누락된 토큰을 화면 상태에 넣지 않는다. */
export function parseKioskLookup(value: unknown): KioskLookup {
  if (
    !record(value) ||
    !keys(value, ['outcome', 'candidates']) ||
    (value.outcome !== 'choose' &&
      value.outcome !== 'not_found' &&
      value.outcome !== 'manager_required') ||
    !Array.isArray(value.candidates) ||
    value.candidates.length > 10
  )
    throw new Error('회원 후보 응답을 확인할 수 없습니다.')
  const candidates = value.candidates.map((entry: unknown) => {
    if (
      !record(entry) ||
      !keys(entry, ['displayName', 'selectionToken']) ||
      typeof entry.displayName !== 'string' ||
      !entry.displayName ||
      typeof entry.selectionToken !== 'string' ||
      !/^[A-Za-z0-9_-]{43}$/.test(entry.selectionToken)
    )
      throw new Error('회원 후보 응답을 확인할 수 없습니다.')
    return { displayName: entry.displayName, selectionToken: entry.selectionToken }
  })
  if (value.outcome === 'choose') {
    if (
      !candidates.length ||
      new Set(candidates.map((candidate) => candidate.selectionToken)).size !== candidates.length ||
      hasIndistinguishableKioskNames(candidates.map((candidate) => candidate.displayName))
    )
      throw new Error('회원 후보 응답을 확인할 수 없습니다.')
    return { outcome: 'choose', candidates }
  }
  if (candidates.length) throw new Error('회원 후보 응답을 확인할 수 없습니다.')
  if (value.outcome === 'not_found') return { outcome: 'not_found', candidates }
  return { outcome: 'manager_required', candidates }
}
/** 선택 결과는 연락처·이력 없이 현재 회원권 상태와 서버 한국 날짜만 허용한다. */
export function parseKioskSelection(value: unknown): KioskSelection {
  if (
    !record(value) ||
    !keys(value, [
      'displayName',
      'today',
      'status',
      'productName',
      'endDate',
      'remainingDays',
      'remainingSessions',
    ]) ||
    typeof value.displayName !== 'string' ||
    !value.displayName ||
    typeof value.today !== 'string' ||
    !(value.productName === null || typeof value.productName === 'string') ||
    !(value.endDate === null || typeof value.endDate === 'string') ||
    typeof value.remainingDays !== 'number' ||
    !Number.isSafeInteger(value.remainingDays) ||
    value.remainingDays < 0 ||
    (value.remainingSessions !== undefined && value.remainingSessions !== 0)
  )
    throw new Error('회원권 응답을 확인할 수 없습니다.')
  addDays(value.today, 0)
  if (value.endDate !== null) addDays(value.endDate, 0)
  const status = value.status
  if (
    status !== 'active' &&
    status !== 'expired' &&
    status !== 'paused' &&
    status !== 'upcoming' &&
    status !== 'none' &&
    status !== 'refunded'
  )
    throw new Error('회원권 응답을 확인할 수 없습니다.')
  if ((status === 'none') !== (value.endDate === null))
    throw new Error('회원권 응답을 확인할 수 없습니다.')
  return {
    displayName: value.displayName,
    today: value.today,
    status,
    productName: value.productName,
    endDate: value.endDate,
    remainingDays: value.remainingDays,
    ...(value.remainingSessions === 0 ? { remainingSessions: 0 } : {}),
  }
}
