import { addDays, daysUntil, seoulDateAt } from './membership.ts'
export const KIOSK_RECEIPT_NAME_HEADER = 'X-Bjj-Kiosk-Receipt-Format'
export const KIOSK_RECEIPT_TERMS_HEADER = 'X-Bjj-Kiosk-Receipt-Terms'
export const KIOSK_RECEIPT_WEEKLY_HEADER = 'X-Bjj-Kiosk-Receipt-Weekly'
export const KIOSK_ATTENDANCE_DAY_HEADER = 'X-Bjj-Kiosk-Attendance-Day'
export const KIOSK_ATTENDANCE_RETRY_HEADER = 'X-Bjj-Kiosk-Attendance-Retry'
export const KIOSK_ATTENDANCE_CLOCK_HEADER = 'X-Bjj-Kiosk-Attendance-Clock'
export const KIOSK_CLOSED_MESSAGE = '밤 12시부터 출석할 수 있습니다.'
export const KIOSK_MEMBERSHIP_REJECTIONS: ReadonlySet<string> = new Set([
  'MEMBERSHIP_EXPIRED',
  'MEMBERSHIP_PAUSED',
  'MEMBERSHIP_REFUNDED',
  'MEMBERSHIP_NOT_STARTED',
  'MEMBERSHIP_WEEKLY_LIMIT',
  'MEMBERSHIP_SESSIONS_EXHAUSTED',
])
export const KIOSK_FULL_NAME_FORMAT = 'full-name-v1'

export type KioskAttendance = {
  attendanceId: string
  attendanceDate: string
  checkedInAt: string
  outcome: 'created' | 'already_checked_in'
  replayed: boolean
  displayName: string
  productName: string | null
  startDate: string
  endDate: string
  remainingDays: number
  weeklyAttendanceDays?: number
  attendedWeekDays?: number
  remainingSessions?: number
}
function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}
/** 저장된 출석과 최소 기간 정보만 허용하며 불완전한 성공 응답은 완료로 표시하지 않는다. */
export function parseKioskAttendance(value: unknown, readingStoredReplay = false): KioskAttendance {
  if (!record(value)) throw new Error('출석 응답 확인 실패')
  const receipt = value
  const fields = [
    'attendanceId',
    'attendanceDate',
    'checkedInAt',
    'outcome',
    'replayed',
    'displayName',
    'productName',
    'startDate',
    'endDate',
    'remainingDays',
    'remainingSessions',
    'weeklyAttendanceDays',
    'attendedWeekDays',
  ]
  if (
    Object.keys(receipt).some((key) => !fields.includes(key)) ||
    typeof receipt.attendanceId !== 'string' ||
    !receipt.attendanceId ||
    receipt.attendanceId.length > 100 ||
    typeof receipt.attendanceDate !== 'string' ||
    typeof receipt.checkedInAt !== 'string' ||
    !Number.isFinite(Date.parse(receipt.checkedInAt)) ||
    new Date(receipt.checkedInAt).toISOString() !== receipt.checkedInAt ||
    (receipt.outcome !== 'created' && receipt.outcome !== 'already_checked_in') ||
    typeof receipt.replayed !== 'boolean' ||
    typeof receipt.displayName !== 'string' ||
    !receipt.displayName ||
    !(receipt.productName === null || typeof receipt.productName === 'string') ||
    typeof receipt.startDate !== 'string' ||
    typeof receipt.endDate !== 'string' ||
    typeof receipt.remainingDays !== 'number' ||
    !Number.isSafeInteger(receipt.remainingDays) ||
    receipt.remainingDays < 1 ||
    (receipt.remainingSessions !== undefined &&
      (typeof receipt.remainingSessions !== 'number' ||
        !Number.isSafeInteger(receipt.remainingSessions) ||
        receipt.remainingSessions < 0))
  )
    throw new Error('출석 응답 확인 실패')
  const { weeklyAttendanceDays, attendedWeekDays } = receipt
  if (
    (weeklyAttendanceDays !== undefined || attendedWeekDays !== undefined) &&
    (receipt.remainingSessions !== undefined ||
      typeof weeklyAttendanceDays !== 'number' ||
      !Number.isInteger(weeklyAttendanceDays) ||
      weeklyAttendanceDays < 1 ||
      weeklyAttendanceDays > 7 ||
      typeof attendedWeekDays !== 'number' ||
      !Number.isInteger(attendedWeekDays) ||
      attendedWeekDays < 1 ||
      attendedWeekDays > weeklyAttendanceDays)
  )
    throw new Error('출석 응답 확인 실패')
  addDays(receipt.attendanceDate, 0)
  addDays(receipt.startDate, 0)
  addDays(receipt.endDate, 0)
  const newAttendance = receipt.outcome === 'created' && !receipt.replayed && !readingStoredReplay
  if (
    (newAttendance && seoulDateAt(new Date(receipt.checkedInAt)) !== receipt.attendanceDate) ||
    receipt.startDate > receipt.attendanceDate ||
    receipt.endDate < receipt.attendanceDate ||
    receipt.remainingDays !== daysUntil(receipt.endDate, receipt.attendanceDate) + 1
  )
    throw new Error('출석 응답 확인 실패')
  return {
    attendanceId: receipt.attendanceId,
    attendanceDate: receipt.attendanceDate,
    checkedInAt: receipt.checkedInAt,
    outcome: receipt.outcome,
    replayed: receipt.replayed,
    displayName: receipt.displayName,
    productName: receipt.productName,
    startDate: receipt.startDate,
    endDate: receipt.endDate,
    remainingDays: receipt.remainingDays,
    ...(typeof weeklyAttendanceDays === 'number' && typeof attendedWeekDays === 'number'
      ? { weeklyAttendanceDays, attendedWeekDays }
      : {}),
    ...(receipt.remainingSessions === undefined
      ? {}
      : { remainingSessions: receipt.remainingSessions }),
  }
}
