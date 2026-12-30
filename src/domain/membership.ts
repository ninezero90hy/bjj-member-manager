import type { CurrentMembership, MembershipPauseInterval, MembershipStatus } from './types.ts'

const DAY_IN_MILLISECONDS = 86_400_000
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/
const SEOUL_DATE_FORMATTER = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Seoul',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

// Date-only values are always interpreted at UTC midnight. Local time and DST
// must not affect a membership's calendar dates.
function parseDate(value: string): Date {
  const match = DATE_PATTERN.exec(value)

  if (!match) {
    throw new RangeError(`Invalid calendar date "${value}". Expected YYYY-MM-DD.`)
  }

  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const date = new Date(0)
  date.setUTCFullYear(year, month - 1, day)
  date.setUTCHours(0, 0, 0, 0)

  if (
    year < 1 ||
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    throw new RangeError(`Invalid calendar date "${value}".`)
  }

  return date
}

function formatDate(date: Date): string {
  const year = date.getUTCFullYear()

  if (!Number.isFinite(date.getTime()) || year < 1 || year > 9999) {
    throw new RangeError('Calendar date is outside the supported years 0001–9999.')
  }

  return `${String(year).padStart(4, '0')}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`
}

/** 월요일부터 일요일까지 한국 운영 날짜의 주간 조회 범위를 구한다. */
export function membershipAttendanceWeek(today: string): { startDate: string; endDate: string } {
  const date = parseDate(today)
  const fromMonday = (date.getUTCDay() + 6) % 7
  const startDate = addDays(today, -fromMonday)
  const lastDate = '9999-12-31'
  const daysToSunday = Math.min(6 - fromMonday, daysUntil(lastDate, today))
  return { startDate, endDate: addDays(today, daysToSunday) }
}

/** 서버·브라우저의 시간대와 관계없이 도장의 한국 운영 날짜를 구한다. */
export function todayInSeoul(now = new Date()): string {
  const parts = SEOUL_DATE_FORMATTER.formatToParts(now)
  const getPart = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value

  return `${getPart('year')}-${getPart('month')}-${getPart('day')}`
}

export type MembershipSessionBalance = {
  terms?: { type: 'months' } | { type: 'sessions'; remainingSessions: number }
}
type MembershipStatusInput = Pick<
  CurrentMembership,
  'startDate' | 'endDate' | 'status' | 'pauses' | 'schedules'
> &
  MembershipSessionBalance

/** 0회인 횟수권을 개월권과 약정 정보가 없는 이전 응답에서 구분한다. */
export function hasExhaustedMembershipSessions(membership: MembershipSessionBalance | undefined) {
  return membership?.terms?.type === 'sessions' && membership.terms.remainingSessions === 0
}

/** 환불·사용 가능 기간·잔여 횟수·실제 휴회를 기준으로 오늘의 회원권 상태를 구한다. */
export function getMembershipStatus(
  member: { membership?: MembershipStatusInput },
  today: string = todayInSeoul(),
): MembershipStatus {
  const todayTime = parseDate(today).getTime()
  const membership = member.membership

  if (!membership) return 'none'
  if (membership.status === 'refunded') return 'refunded'

  const startTime = parseDate(membership.startDate).getTime()
  const endTime = parseDate(membership.endDate).getTime()

  if (endTime < startTime) {
    throw new RangeError('Membership end date must be on or after its start date.')
  }

  const pauses = membership.pauses.map((pause) => {
    const pauseStartTime = parseDate(pause.startDate).getTime()
    const pauseEndTime = parseDate(pause.endDate).getTime()

    if (pauseEndTime < pauseStartTime) {
      throw new RangeError('Pause end date must be on or after its start date.')
    }

    return { startTime: pauseStartTime, endTime: pauseEndTime }
  })

  if (todayTime < startTime) return 'upcoming'
  if (todayTime > endTime || hasExhaustedMembershipSessions(membership)) return 'expired'
  if (
    membership.schedules?.length &&
    !membership.schedules.some(
      (schedule) => schedule.startDate <= today && today <= schedule.endDate,
    )
  )
    return 'upcoming'
  if (pauses.some((pause) => pause.startTime <= todayTime && todayTime <= pause.endTime)) {
    return 'paused'
  }
  return 'active'
}

export type AttendanceMembershipEvaluation =
  | { allowed: true; status: 'active' }
  | { allowed: false; status: 'none'; code: 'INVALID_INPUT' }
  | { allowed: false; status: 'upcoming'; code: 'MEMBERSHIP_NOT_STARTED' }
  | { allowed: false; status: 'expired'; code: 'MEMBERSHIP_EXPIRED' }
  | { allowed: false; status: 'paused'; code: 'MEMBERSHIP_PAUSED' }
  | { allowed: false; status: 'refunded'; code: 'MEMBERSHIP_REFUNDED' }

/** 새 출석 요청의 현재 회원권 조건을 서버 한국 날짜로 판정하고 운영 거절 코드에 연결한다. */
export function evaluateAttendanceMembership(
  membership: CurrentMembership | undefined,
  today: string,
): AttendanceMembershipEvaluation {
  const status = getMembershipStatus({ membership }, today)

  if (status === 'none') return { allowed: false, status, code: 'INVALID_INPUT' }
  if (status === 'refunded') return { allowed: false, status, code: 'MEMBERSHIP_REFUNDED' }
  if (status === 'upcoming') return { allowed: false, status, code: 'MEMBERSHIP_NOT_STARTED' }
  if (status === 'expired') return { allowed: false, status, code: 'MEMBERSHIP_EXPIRED' }
  if (status === 'paused') return { allowed: false, status, code: 'MEMBERSHIP_PAUSED' }
  return { allowed: true, status }
}

export type PauseRequestEvaluation =
  | {
      allowed: false
      reason:
        | 'no_membership'
        | 'not_started'
        | 'expired'
        | 'refunded'
        | 'past_start'
        | 'outside_period'
        | 'overlapping_pause'
    }
  | {
      allowed: true
      periodId: string
      beforeEndDate: string
      afterEndDate: string
      grantedDays: number
    }

/** 서버 한국 날짜를 받아 현재 기간·실제 휴회로 신청 자격과 전체 일수 연장안을 계산한다. */
export function evaluatePauseRequest(
  membership: CurrentMembership | undefined,
  requestedPause: MembershipPauseInterval,
  today: string,
): PauseRequestEvaluation {
  const status = getMembershipStatus({ membership }, today)

  if (!membership) return { allowed: false, reason: 'no_membership' }
  if (status === 'refunded') return { allowed: false, reason: 'refunded' }
  if (status === 'upcoming') return { allowed: false, reason: 'not_started' }
  if (status === 'expired') return { allowed: false, reason: 'expired' }

  const grantedDays = daysUntil(requestedPause.endDate, requestedPause.startDate) + 1
  if (grantedDays < 1) {
    throw new RangeError('Pause end date must be on or after its start date.')
  }
  if (requestedPause.startDate < today) return { allowed: false, reason: 'past_start' }
  if (
    requestedPause.startDate < membership.startDate ||
    requestedPause.endDate > membership.endDate
  )
    return { allowed: false, reason: 'outside_period' }
  const overlapsExistingPause = membership.pauses.some(
    (pause) =>
      requestedPause.startDate <= pause.endDate && pause.startDate <= requestedPause.endDate,
  )
  if (overlapsExistingPause) return { allowed: false, reason: 'overlapping_pause' }

  return {
    allowed: true,
    periodId: membership.id,
    beforeEndDate: membership.endDate,
    afterEndDate: addDays(membership.endDate, grantedDays),
    grantedDays,
  }
}

export function daysUntil(date: string, today: string = todayInSeoul()): number {
  return (parseDate(date).getTime() - parseDate(today).getTime()) / DAY_IN_MILLISECONDS
}

export function addDays(date: string, days: number): string {
  if (!Number.isSafeInteger(days)) {
    throw new RangeError('Number of days must be a safe integer.')
  }

  const result = parseDate(date)
  result.setUTCDate(result.getUTCDate() + days)
  return formatDate(result)
}

/** 조회 시작일을 달력 개월 수만큼 역산하며 없는 일자는 해당 월말에 맞춘다. */
export function calendarMonthsBefore(date: string, months: number): string {
  const original = parseDate(date)
  if (!Number.isSafeInteger(months) || months < 0)
    throw new RangeError('조회 개월 수는 음수가 아닌 정수여야 합니다.')
  const targetMonthIndex = original.getUTCFullYear() * 12 + original.getUTCMonth() - months
  if (!Number.isSafeInteger(targetMonthIndex) || targetMonthIndex < 12)
    throw new RangeError('조회 시작일이 지원 연도를 벗어납니다.')
  const targetYear = Math.floor(targetMonthIndex / 12)
  const targetMonth = targetMonthIndex % 12
  const result = new Date(0)
  result.setUTCFullYear(targetYear, targetMonth + 1, 0)
  result.setUTCDate(Math.min(original.getUTCDate(), result.getUTCDate()))
  return formatDate(result)
}

export function getRenewalStartDate(
  previousEndDate: string | undefined,
  today: string = todayInSeoul(),
): string {
  const todayTime = parseDate(today).getTime()

  if (previousEndDate === undefined) return today

  return parseDate(previousEndDate).getTime() >= todayTime ? addDays(previousEndDate, 1) : today
}

export function phoneLastFour(phone: string): string {
  return phone.replace(/\D/g, '').slice(-4)
}

export function maskName(name: string): string {
  const characters = Array.from(name.trim())

  if (characters.length < 2) return characters.length === 1 ? '*' : ''
  if (characters.length === 2) return `${characters[0]}*`

  return `${characters[0]}${'*'.repeat(characters.length - 2)}${characters.at(-1)}`
}

/** 검증한 포함 기간에 걸친 월을 최근 순으로 반환한다. */
export function calendarMonthsInRange(startDate: string, endDate: string): string[] {
  const start = parseDate(startDate)
  const end = parseDate(endDate)
  if (start > end) throw new RangeError('시작일은 종료일보다 늦을 수 없습니다.')
  const startMonth = start.getUTCFullYear() * 12 + start.getUTCMonth()
  const endMonth = end.getUTCFullYear() * 12 + end.getUTCMonth()
  return Array.from({ length: endMonth - startMonth + 1 }, (_, index) => {
    const month = endMonth - index
    return `${String(Math.floor(month / 12)).padStart(4, '0')}-${String((month % 12) + 1).padStart(2, '0')}`
  })
}

/** 월의 일요일 기준 첫 요일과 전체 날짜를 UTC 날짜 규칙으로 계산한다. */
export function calendarMonthDates(month: string): { firstWeekday: number; dates: string[] } {
  const first = parseDate(`${month}-01`)
  const last = new Date(first)
  last.setUTCMonth(last.getUTCMonth() + 1, 0)
  const firstDate = formatDate(first)
  return {
    firstWeekday: first.getUTCDay(),
    dates: Array.from({ length: last.getUTCDate() }, (_, index) => addDays(firstDate, index)),
  }
}

/** 구매 기준일에 전체 개월 수를 한 번 더하며 같은 일자가 없으면 그 달의 마지막 날까지 계산한다. */
export function calculateMembershipEndDate(startDate: string, durationMonths: number): string {
  const start = parseDate(startDate)
  if (!Number.isSafeInteger(durationMonths) || durationMonths < 1)
    throw new RangeError('이용 개월 수는 양의 정수여야 합니다.')
  const targetMonthIndex = start.getUTCFullYear() * 12 + start.getUTCMonth() + durationMonths
  if (!Number.isSafeInteger(targetMonthIndex))
    throw new RangeError('계산 기간이 지원 범위를 넘습니다.')
  const targetYear = Math.floor(targetMonthIndex / 12)
  const targetMonth = targetMonthIndex % 12
  if (targetYear > 9999) throw new RangeError('계산 기간이 지원 연도를 넘습니다.')
  const monthEnd = new Date(0)
  monthEnd.setUTCFullYear(targetYear, targetMonth + 1, 0)
  monthEnd.setUTCHours(0, 0, 0, 0)
  if (start.getUTCDate() > monthEnd.getUTCDate()) return formatDate(monthEnd)
  const anniversary = new Date(0)
  anniversary.setUTCFullYear(targetYear, targetMonth, start.getUTCDate())
  anniversary.setUTCHours(0, 0, 0, 0)
  anniversary.setUTCDate(anniversary.getUTCDate() - 1)
  return formatDate(anniversary)
}

/** 마지막 지원 일자에 닿은 기간에는 다음 구매 시작일을 만들 수 없다. */
export function nextMembershipPurchaseStart(endDate: string): string | undefined {
  if (endDate === '9999-12-31') return undefined
  return addDays(endDate, 1)
}

export type MembershipPurchasePlan = {
  extending: boolean
  calculatedStartDate: string
  calculatedEndDate: string
  periodStartDate: string
  periodEndDate: string
  daysDelta: number
}

export type MembershipPurchasePeriod = Pick<
  CurrentMembership,
  'startDate' | 'endDate' | 'status' | 'sessionsEndedOn'
> &
  MembershipSessionBalance

/** 일반 재구매는 소진일이 기록됐거나 포함 종료일이 지난 미환불 계약에서 허용한다. */
export function hasEndedForRepurchase(
  period: MembershipPurchasePeriod | undefined,
  today: string,
): boolean {
  return period?.status === 'active' && (Boolean(period.sessionsEndedOn) || period.endDate < today)
}

/** 기간 시작 후 잔여가 소진된 횟수권은 같은 기간으로 연장하지 않는다. */
export function isExhaustedSessionPurchasePeriod(
  membership: MembershipPurchasePeriod | undefined,
  today: string,
): boolean {
  return (
    membership?.status === 'active' &&
    membership.startDate <= today &&
    hasExhaustedMembershipSessions(membership)
  )
}

/** 소진일의 즉시 개월권 전환은 별도 계약으로 계산한다. 날짜 만료 재등록은 기존 규칙을 따른다. */
export function membershipPurchaseBaseForProduct(
  membership: MembershipPurchasePeriod | undefined,
  type: 'months' | 'sessions' | undefined,
  today: string,
): MembershipPurchasePeriod | undefined {
  if (
    type === 'months' &&
    membership &&
    membership.sessionsEndedOn === today &&
    isExhaustedSessionPurchasePeriod(membership, today)
  )
    return undefined
  return membership
}

/** 유효한 미환불 기간의 같은 유형 구매만 기존 이용기간으로 연장한다. */
export function membershipPurchaseExtendsPeriod(
  membership: MembershipPurchasePeriod | undefined,
  today: string,
): boolean {
  return (
    membership?.status === 'active' &&
    membership.endDate >= today &&
    !isExhaustedSessionPurchasePeriod(membership, today)
  )
}

/** 미환불 기간에 이어지는 구매는 기존 종료일 다음 날부터 시작할 수 있다. */
export function minimumMembershipPurchaseStart(
  membership: Pick<CurrentMembership, 'endDate' | 'status'> | undefined,
): string | undefined {
  if (membership?.status === 'active') return nextMembershipPurchaseStart(membership.endDate)
  return undefined
}

/** 다음 횟수권은 시작 전이나 유효한 기간이 끝나기 전에는 살 수 없다. */
export function sessionPurchaseBlockReason(
  membership: MembershipPurchasePeriod | undefined,
  today: string,
): string | undefined {
  if (
    membership?.status !== 'active' ||
    membership.terms?.type !== 'sessions' ||
    membership.sessionsEndedOn ||
    membership.endDate < today
  )
    return undefined
  if (membership.startDate > today)
    return '아직 시작하지 않은 횟수권이 있습니다. 등록된 횟수권이 종료되면 새로 구매할 수 있습니다.'
  if (membership.terms.remainingSessions === 0)
    return '기존 횟수권의 계약 종료일 다음 날부터 새 횟수권을 구매할 수 있습니다.'
  return '현재 횟수권을 모두 사용하거나 이용기간이 끝나면 구매할 수 있습니다.'
}

export class SessionAdvancePurchaseBlocked extends RangeError {}

/** 실제 휴회가 남아 있는 계약은 이전 잔여 0회 자료도 구매를 제한한다. */
export function membershipPurchaseIsPaused(
  membership: CurrentMembership | undefined,
  today: string,
): boolean {
  if (!membership || membership.sessionsEndedOn || membership.status !== 'active') return false
  if (today < membership.startDate || today > membership.endDate) return false
  return membership.pauses.some((pause) => pause.startDate <= today && today <= pause.endDate)
}

/** 구매 화면의 시작일 초안은 오늘과 첫 허용일 중 늦은 날짜다. */
export function defaultMembershipPurchaseStart(
  membership: MembershipPurchasePeriod | undefined,
  today: string,
): string {
  const minimum = minimumMembershipPurchaseStart(membership)
  return minimum && minimum > today ? minimum : today
}

export const MEMBERSHIP_PURCHASE_START_OVERLAP = '시작일이 이전 회원권 기간과 겹칩니다.'
export class MembershipPurchaseStartOverlap extends RangeError {}
export class SessionPurchaseEndDateInvalid extends RangeError {}

/** 입력한 시작일이 미환불 이전 기간의 마지막 이용일 이하인지 판정한다. */
export function membershipPurchaseStartOverlaps(
  membership: Pick<CurrentMembership, 'endDate' | 'status'> | undefined,
  startDate: string,
): boolean {
  return !!startDate && membership?.status === 'active' && startDate <= membership.endDate
}

/** 구매 마지막 이용일의 하한은 약속한 시작일과 한국 기준일 중 더 늦은 날짜다. */
export function minimumPurchaseEndDate(startDate: string, today: string) {
  return startDate > today ? startDate : today
}

/** 입력된 횟수권 마지막 이용일이 하한을 위반하면 오늘 이전 여부부터 안내한다. */
export function sessionPurchaseEndDateError(startDate: string, endDate: string, today: string) {
  if (!endDate || endDate >= minimumPurchaseEndDate(startDate, today)) return undefined
  if (endDate < today) return '마지막 이용일은 오늘 또는 그 이후로 선택해주세요.'
  return '마지막 이용일은 시작일과 같거나 이후여야 합니다.'
}

/** 개월권 추가 구매는 기존 기간에 이어지고, 적격 횟수권 구매는 별도 기간으로 계산한다. */
export function planMembershipPurchase(
  membership: MembershipPurchasePeriod | undefined,
  purchase:
    | number
    | { durationMonths: number; startDate?: string }
    | { startDate: string; endDate: string },
  today: string,
): MembershipPurchasePlan {
  parseDate(today)
  if (membership) {
    parseDate(membership.startDate)
    parseDate(membership.endDate)
    if (membership.startDate > membership.endDate)
      throw new RangeError('이용기간 순서를 확인해주세요.')
  }
  const terms = typeof purchase === 'number' ? { durationMonths: purchase } : purchase
  if (!('durationMonths' in terms)) {
    const blocked = sessionPurchaseBlockReason(membership, today)
    if (blocked) throw new SessionAdvancePurchaseBlocked(blocked)
  }
  const extending = 'durationMonths' in terms && membershipPurchaseExtendsPeriod(membership, today)
  const requestedStart = terms.startDate === undefined ? undefined : addDays(terms.startDate, 0)
  if (requestedStart && membershipPurchaseStartOverlaps(membership, requestedStart))
    throw new MembershipPurchaseStartOverlap(MEMBERSHIP_PURCHASE_START_OVERLAP)
  if (
    'durationMonths' in terms &&
    membership?.status !== 'active' &&
    requestedStart &&
    requestedStart !== today
  )
    throw new RangeError('개월권 시작일은 오늘이어야 합니다.')
  const calculatedStartDate = extending
    ? minimumMembershipPurchaseStart(membership)
    : (requestedStart ?? today)
  if (!calculatedStartDate) throw new RangeError('추가 구매 시작일이 지원 날짜 범위를 벗어납니다.')
  if (requestedStart && calculatedStartDate !== requestedStart)
    throw new RangeError('추가 구매 시작일은 기존 종료일 다음 날입니다.')
  const calculatedEndDate =
    'durationMonths' in terms
      ? calculateMembershipEndDate(calculatedStartDate, terms.durationMonths)
      : addDays(terms.endDate, 0)
  if (!('durationMonths' in terms)) {
    const endDateError = sessionPurchaseEndDateError(calculatedStartDate, calculatedEndDate, today)
    if (endDateError) throw new SessionPurchaseEndDateInvalid(endDateError)
  }
  return {
    extending,
    calculatedStartDate,
    calculatedEndDate,
    periodStartDate: extending && membership ? membership.startDate : calculatedStartDate,
    periodEndDate: calculatedEndDate,
    daysDelta:
      extending && membership
        ? daysUntil(calculatedEndDate, membership.endDate)
        : daysUntil(calculatedEndDate, calculatedStartDate) + 1,
  }
}

/** 주입한 서버 시각을 한국 날짜로 변환하여 저장의 자정 경계를 일관되게 판정한다. */
export function seoulDateAt(instant: Date): string {
  if (!Number.isFinite(instant.getTime())) throw new RangeError('서버 시각을 확인해주세요.')
  return addDays(todayInSeoul(instant).padStart(10, '0'), 0)
}

export const KIOSK_CUTOFF_TIME = '23:55:00'
const SEOUL_TIME_FORMATTER = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Seoul',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
})

export function isKioskAttendanceClosed(instant: Date): boolean {
  return SEOUL_TIME_FORMATTER.format(instant) >= KIOSK_CUTOFF_TIME
}

/** 열린 탭은 다음 한국 시각 경계에서만 다시 평가한다. */
export function nextKioskAttendanceBoundary(instant: Date): number {
  const today = seoulDateAt(instant)
  const cutoff = Date.parse(today + 'T' + KIOSK_CUTOFF_TIME + '+09:00')
  if (instant.getTime() < cutoff) return cutoff
  return Date.parse(addDays(today, 1) + 'T00:00:00+09:00')
}

/** 고정 출석 시험 날짜의 기록 시각을 만들고, 역사적 시간대 차이로 날짜가 바뀌면 날짜를 우선한다. */
export function attendanceInstantOnSeoulDate(instant: Date, date: string): string {
  const shifted = new Date(
    instant.getTime() + daysUntil(date, seoulDateAt(instant)) * DAY_IN_MILLISECONDS,
  )
  if (todayInSeoul(shifted).padStart(10, '0') === date) return shifted.toISOString()
  return parseDate(date).toISOString()
}

/** 현재 기간의 보상 일수만 더하고 시작일·환불 중지 상태를 바꾸지 않는 전후 계획을 구한다. */
export function planMembershipCompensation(
  membership: Pick<CurrentMembership, 'startDate' | 'endDate' | 'status'>,
  days: number,
) {
  if (!Number.isSafeInteger(days) || days < 1)
    throw new RangeError('보상 일수는 양의 정수여야 합니다.')
  const startDate = addDays(membership.startDate, 0)
  const beforeEndDate = addDays(membership.endDate, 0)
  if (startDate > beforeEndDate) throw new RangeError('이용기간 날짜 순서를 확인해주세요.')
  return {
    startDate,
    beforeEndDate,
    endDate: addDays(beforeEndDate, days),
    status: membership.status,
    daysDelta: days,
  }
}

export type PauseResolutionState = {
  requestedStartDate: string
  requestedEndDate: string
  actualStartDate: string | null
  actualEndDate: string | null
  grantedDays: number
  recoveredDays: number
  status: 'registered' | 'cancelled' | 'returned'
  registeredPurchaseCount: number | null
  currentPurchaseCount: number
}
/** 취소는 시작 전에 전부, 복귀는 서버 오늘부터 남은 일수만 현재 종료일에서 회수한다. */
export function planPauseResolution(
  membership: Pick<CurrentMembership, 'startDate' | 'endDate' | 'status'>,
  pause: PauseResolutionState,
  today: string,
  action: 'cancel' | 'return',
) {
  parseDate(today)
  const start = addDays(pause.requestedStartDate, 0)
  const end = addDays(pause.requestedEndDate, 0)
  const periodStart = addDays(membership.startDate, 0)
  const beforeEndDate = addDays(membership.endDate, 0)
  if (
    start > end ||
    periodStart > beforeEndDate ||
    pause.status !== 'registered' ||
    pause.recoveredDays !== 0 ||
    pause.actualStartDate !== start ||
    pause.actualEndDate !== end ||
    pause.grantedDays !== daysUntil(end, start) + 1 ||
    pause.registeredPurchaseCount === null ||
    !Number.isSafeInteger(pause.registeredPurchaseCount) ||
    pause.registeredPurchaseCount < 0 ||
    pause.currentPurchaseCount !== pause.registeredPurchaseCount
  )
    throw new RangeError('이미 처리됐거나 등록 뒤 구매가 있는 휴회·보존 이력은 변경할 수 없습니다.')
  if (action === 'cancel' && today >= start)
    throw new RangeError('휴회 시작 전에만 취소할 수 있습니다.')
  if (action === 'return' && (today < start || today > end))
    throw new RangeError('휴회 진행 중에만 오늘부터 복귀할 수 있습니다.')
  const recoveredDays = action === 'cancel' ? pause.grantedDays : daysUntil(end, today) + 1
  const afterEndDate = addDays(beforeEndDate, -recoveredDays)
  if (afterEndDate < periodStart)
    throw new RangeError('회수 후 이용기간을 확인하고 직접 기간 조정으로 처리해주세요.')
  const noActualDays = action === 'cancel' || today === start
  return {
    beforeEndDate,
    afterEndDate,
    recoveredDays,
    daysDelta: -recoveredDays,
    actualStartDate: noActualDays ? null : start,
    actualEndDate: noActualDays ? null : addDays(today, -1),
    status: action === 'cancel' ? ('cancelled' as const) : ('returned' as const),
  }
}

export const DEFAULT_DASHBOARD_EXPIRY_DAYS = 7
const DASHBOARD_RECENT_EXPIRY_DAYS = 30
/** 현재 지점의 설정 일수만큼 더한 마지막 만료일을 구한다. */
export function dashboardExpiryThrough(
  today: string,
  days = DEFAULT_DASHBOARD_EXPIRY_DAYS,
): string {
  return addDays(today, days)
}

/** 어제까지 최근 30일에 해당하는 홈의 두 날짜 경계를 구한다. */
export function dashboardRecentExpiryRange(today: string) {
  return {
    from: addDays(today, -DASHBOARD_RECENT_EXPIRY_DAYS),
    through: addDays(today, -1),
  }
}

/** 실제로 약속한 개월권 기간과 달력 기준 기본 마지막 이용일을 함께 계산한다. */
export function planMonthlyPurchaseDates(
  startDate: string,
  durationMonths: number,
  today: string,
  endDate?: string,
) {
  const defaultEndDate = calculateMembershipEndDate(startDate, durationMonths)
  const calculatedEndDate = endDate === undefined ? defaultEndDate : addDays(endDate, 0)
  if (calculatedEndDate < minimumPurchaseEndDate(startDate, today))
    throw new RangeError('마지막 이용일은 오늘과 시작일보다 앞설 수 없습니다.')
  return {
    defaultEndDate,
    calculatedEndDate,
    daysDelta: daysUntil(calculatedEndDate, startDate) + 1,
  }
}

/** 현재권 마지막 날 다음 날부터 구매한 개월 수만큼 이용한다. */
export function planPrepaidMonthlyMembership(currentEndDate: string, durationMonths: number) {
  const startDate = addDays(currentEndDate, 1)
  return { startDate, endDate: calculateMembershipEndDate(startDate, durationMonths) }
}

export type SessionReservationTerm =
  | { mode: 'days'; value: number }
  | { mode: 'months'; value: number }
  | { mode: 'fixed'; endDate: string }

/** 이전 기간의 포함 종료일 다음 날부터 구매 시 약정한 조건을 적용한다. */
export function planSessionReservation(currentEndDate: string, term: SessionReservationTerm) {
  const startDate = addDays(currentEndDate, 1)
  if (term.mode === 'fixed') {
    if (term.endDate < startDate)
      throw new RangeError('마지막 이용일은 예상 시작일보다 앞설 수 없습니다.')
    return { startDate, endDate: term.endDate }
  }
  const endDate =
    term.mode === 'days'
      ? addDays(startDate, term.value - 1)
      : calculateMembershipEndDate(startDate, term.value)
  return { startDate, endDate }
}
