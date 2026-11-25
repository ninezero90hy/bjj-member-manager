import { expect, it } from 'vitest'
import type { AttendanceEntry } from './adminAttendance'
import { attendanceCalendar, attendanceMonths, recentAttendanceMonth } from './attendanceCalendar'

function entries(dates: string[]): AttendanceEntry[] {
  return dates.map((date) => ({
    id: `attendance-${date}`,
    memberId: 'member-1',
    name: '김민준',
    attendanceDate: date,
    checkedInAt: `${date}T03:00:00.000Z`,
    source: 'admin',
    reason: '가상 출석',
    version: 1,
  }))
}

it('부분 월의 바깥 날짜를 강조하지 않고 월 합계를 기간 총횟수와 맞춘다', () => {
  const records = entries(['2026-10-01', '2026-10-13', '2026-10-27', '2026-11-03', '2026-11-12'])
  const october = attendanceCalendar('2026-10', '2026-10-01', '2026-11-15', records)
  const november = attendanceCalendar('2026-11', '2026-10-01', '2026-11-15', records)
  expect(october.count).toBe(3)
  expect(november.count).toBe(2)
  expect(october.count + november.count).toBe(records.length)
  expect(october.days.filter((day) => day?.attended).map((day) => day?.day)).toEqual([1, 13, 27])
  expect(november.days.filter((day) => day?.attended).map((day) => day?.day)).toEqual([3, 12])
  expect(november.days.find((day) => day?.day === 15)?.inRange).toBe(true)
  expect(november.days.find((day) => day?.day === 16)?.inRange).toBe(false)
})

it('첫 주와 마지막 주의 빈칸까지 일요일부터 토요일의 7열을 채운다', () => {
  const calendar = attendanceCalendar('2025-11', '2025-11-01', '2025-11-30', [])
  expect(calendar.days).toHaveLength(42)
  expect(calendar.days.slice(0, 6)).toEqual(Array(6).fill(null))
  expect(calendar.days[6]?.day).toBe(1)
  expect(calendar.days[35]?.day).toBe(30)
  expect(calendar.days.slice(36)).toEqual(Array(6).fill(null))
})

it('오래된 기간의 월을 빠짐없이 최근 순으로 고르고 기록이 없는 월은 0회다', () => {
  const months = attendanceMonths('2024-12-01', '2026-11-25')
  expect(months).toHaveLength(24)
  expect(months[0]).toBe('2026-11')
  expect(months.at(-1)).toBe('2024-12')
  expect(months).toContain('2025-11')
  expect(attendanceCalendar('2025-11', '2024-12-01', '2026-11-25', []).count).toBe(0)
})

it('2025년 11월의 지정 출석일 16개만 강조한다', () => {
  const days = [1, 3, 4, 6, 8, 10, 13, 15, 17, 18, 20, 22, 24, 25, 27, 29]
  const records = entries(days.map((day) => `2025-11-${String(day).padStart(2, '0')}`))
  const calendar = attendanceCalendar('2025-11', '2024-12-01', '2026-11-25', records)
  expect(calendar.count).toBe(16)
  expect(calendar.days.filter((day) => day?.attended).map((day) => day?.day)).toEqual(days)
})

it('응답 순서와 관계없이 최근 출석 월을 열고 0회면 종료 월을 연다', () => {
  const records = entries(['2025-11-12', '2025-10-01', '2025-11-03', '2025-09-30'])
  expect(recentAttendanceMonth('2025-10-01', '2026-11-25', records)).toBe('2025-11')
  expect(recentAttendanceMonth('2025-10-01', '2026-11-25', [])).toBe('2026-11')
})

it('윤일·기간 양끝을 포함하고 잘못 섞인 기간 밖 기록을 세지 않는다', () => {
  const records = entries(['2028-02-01', '2028-02-28', '2028-02-29', '2028-03-01'])
  const calendar = attendanceCalendar('2028-02', '2028-02-28', '2028-02-29', records)
  expect(calendar.count).toBe(2)
  expect(calendar.days.filter((day) => day?.attended).map((day) => day?.day)).toEqual([28, 29])
  expect(calendar.days.find((day) => day?.day === 1)).toMatchObject({
    inRange: false,
    attended: false,
  })
})

it.each([
  ['0001-01-01', '0001-01-31', '0001-01'],
  ['9999-12-01', '9999-12-31', '9999-12'],
])('지원 연도 경계 %s~%s에서도 정확한 월과 날짜를 만든다', (start, end, month) => {
  expect(attendanceMonths(start, end)).toEqual([month])
  const calendar = attendanceCalendar(month, start, end, [])
  expect(calendar.days.filter(Boolean)).toHaveLength(31)
})
