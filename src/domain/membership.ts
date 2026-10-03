import type { Member, MembershipStatus } from './types.ts'

const DAY_IN_MILLISECONDS = 86_400_000
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/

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

export function todayInSeoul(): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date())
  const getPart = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value

  return `${getPart('year')}-${getPart('month')}-${getPart('day')}`
}

export function getMembershipStatus(
  member: Member,
  today: string = todayInSeoul(),
): MembershipStatus {
  const todayTime = parseDate(today).getTime()
  const membership = member.membership

  if (!membership) return 'none'

  const startTime = parseDate(membership.startDate).getTime()
  const endTime = parseDate(membership.endDate).getTime()

  if (endTime < startTime) {
    throw new RangeError('Membership end date must be on or after its start date.')
  }

  if (todayTime < startTime) return 'upcoming'
  if (todayTime > endTime) return 'expired'
  if (membership.paused) return 'paused'
  return 'active'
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

export function calculateMembershipDates(
  startDate: string,
  durationDays: number,
): { startDate: string; endDate: string } {
  if (!Number.isSafeInteger(durationDays) || durationDays < 1) {
    throw new RangeError('Membership duration must be a positive integer number of days.')
  }

  return { startDate, endDate: addDays(startDate, durationDays - 1) }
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
