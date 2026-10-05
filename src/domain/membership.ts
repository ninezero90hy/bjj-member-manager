import type {
  CurrentMembership,
  Member,
  MembershipPauseInterval,
  MembershipStatus,
} from './types.ts'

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

/** 서버·브라우저의 시간대와 관계없이 도장의 한국 운영 날짜를 구한다. */
export function todayInSeoul(): string {
  const parts = SEOUL_DATE_FORMATTER.formatToParts(new Date())
  const getPart = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value

  return `${getPart('year')}-${getPart('month')}-${getPart('day')}`
}

/** 환불 여부와 이용기간·실제 휴회 날짜를 바탕으로 오늘의 회원권 상태를 구한다. */
export function getMembershipStatus(
  member: Pick<Member, 'membership'>,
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
  if (todayTime > endTime) return 'expired'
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
        | 'start_outside_period'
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
  if (
    requestedPause.startDate < membership.startDate ||
    requestedPause.startDate > membership.endDate
  ) {
    return { allowed: false, reason: 'start_outside_period' }
  }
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
