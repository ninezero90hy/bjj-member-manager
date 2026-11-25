import type { AttendanceEntry } from './adminAttendance'
import { calendarMonthDates, calendarMonthsInRange } from './membership'

export type AttendanceCalendarDay = {
  date: string
  day: number
  inRange: boolean
  attended: boolean
}

/** 서버가 확정한 기간에 걸친 월을 출석 여부와 관계없이 최근 순으로 나열한다. */
export function attendanceMonths(startDate: string, endDate: string): string[] {
  return calendarMonthsInRange(startDate, endDate)
}

/** 첫 상세는 기간 내 최근 출석 월을 열고, 0회이면 기간의 마지막 월을 연다. */
export function recentAttendanceMonth(
  startDate: string,
  endDate: string,
  entries: AttendanceEntry[],
): string {
  const latest = entries
    .filter((entry) => entry.attendanceDate >= startDate && entry.attendanceDate <= endDate)
    .map((entry) => entry.attendanceDate)
    .sort()
    .at(-1)
  return (latest ?? endDate).slice(0, 7)
}

/** 조회 기간 밖 기록을 제외하고 일요일 시작의 빈칸을 포함한 달력과 월 횟수를 만든다. */
export function attendanceCalendar(
  month: string,
  startDate: string,
  endDate: string,
  entries: AttendanceEntry[],
): { days: (AttendanceCalendarDay | null)[]; count: number } {
  const { firstWeekday, dates } = calendarMonthDates(month)
  const daysInMonth = dates.length
  const attended = entries.filter(
    (entry) =>
      entry.attendanceDate >= startDate &&
      entry.attendanceDate <= endDate &&
      entry.attendanceDate.startsWith(`${month}-`),
  )
  const attendanceDates = new Set(attended.map((entry) => entry.attendanceDate))
  const cells = Math.ceil((firstWeekday + daysInMonth) / 7) * 7
  const days = Array.from({ length: cells }, (_, index): AttendanceCalendarDay | null => {
    const day = index - firstWeekday + 1
    if (day < 1 || day > daysInMonth) return null
    const date = dates[day - 1]
    const inRange = date >= startDate && date <= endDate
    return { date, day, inRange, attended: inRange && attendanceDates.has(date) }
  })
  return { days, count: attended.length }
}

/** API의 월 키를 월 선택과 달력 제목에 쓰는 한국어 표기로 바꾼다. */
export function attendanceMonthLabel(month: string): string {
  return `${month.slice(0, 4)}년 ${Number(month.slice(5, 7))}월`
}
