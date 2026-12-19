import { useState, type ReactNode } from 'react'
import { SelectControl } from '../components/SelectControl'
import type { AttendanceEntry } from '../domain/adminAttendance'
import {
  attendanceCalendar,
  attendanceMonthLabel,
  attendanceMonths,
  recentAttendanceMonth,
  type AttendanceCalendarDay,
} from '../domain/attendanceCalendar'

const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토']

function dayLabel(day: AttendanceCalendarDay): string {
  if (!day.inRange) return `${day.date}, 조회 기간 밖`
  if (day.attended) return `${day.date}, 출석`
  return `${day.date}, 출석 없음`
}

/** 받은 기간 상세에서 월과 날짜만 전환하며 전체 기간의 횟수와 조회 조건은 바꾸지 않는다. */
export function AttendanceCalendar({
  startDate,
  endDate,
  entries,
  detailButton,
}: {
  startDate: string
  endDate: string
  entries: AttendanceEntry[]
  detailButton: ReactNode
}) {
  const [month, setMonth] = useState(() => recentAttendanceMonth(startDate, endDate, entries))
  const months = attendanceMonths(startDate, endDate)
  const calendar = attendanceCalendar(month, startDate, endDate, entries)
  const monthLabel = attendanceMonthLabel(month)
  const weeks = Array.from({ length: calendar.days.length / 7 }, (_, index) =>
    calendar.days.slice(index * 7, index * 7 + 7),
  )

  return (
    <div className="attendance-calendar">
      <label className="attendance-calendar-month-field">
        <span>출석 월</span>
        <SelectControl value={month} onChange={(event) => setMonth(event.currentTarget.value)}>
          {months.map((value) => (
            <option key={value} value={value}>
              {attendanceMonthLabel(value)}
            </option>
          ))}
        </SelectControl>
      </label>
      <div className="attendance-calendar-month-heading">
        <h4>{monthLabel}</h4>
        <span aria-live="polite">{calendar.count}회</span>
        {detailButton}
      </div>
      <table className="attendance-calendar-grid" aria-label={`${monthLabel} 출석 달력`}>
        <thead>
          <tr>
            {WEEKDAYS.map((weekday) => (
              <th key={weekday} scope="col">
                {weekday}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {weeks.map((week, weekIndex) => (
            <tr key={weekIndex}>
              {week.map((day, dayIndex) => {
                if (!day) return <td key={dayIndex} aria-hidden="true" />
                return (
                  <td
                    key={day.date}
                    className={day.inRange ? '' : 'attendance-calendar-outside'}
                    aria-label={dayLabel(day)}
                  >
                    <span className={day.attended ? 'attendance-calendar-attended' : ''}>
                      {day.day}
                    </span>
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
