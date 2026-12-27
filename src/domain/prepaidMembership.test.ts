import { expect, test } from 'vitest'
import {
  dashboardExpiryThrough,
  dashboardRecentExpiryRange,
  planPrepaidMonthlyMembership,
  seoulDateAt,
} from './membership.ts'

const DAY_MS = 86_400_000
const SEOUL_OFFSET_MS = 9 * 3_600_000
const FIRST_DAY = Date.UTC(2024, 0, 1)
const THROUGH_DAY = Date.UTC(2032, 11, 31)
const isoDate = (instant: number) => new Date(instant).toISOString().slice(0, 10)

test('예약 개월권의 39,456개 기간을 독립 달력 기대값과 대조한다', () => {
  let combinations = 0
  for (let end = FIRST_DAY; end <= THROUGH_DAY; end += DAY_MS) {
    const expectedStart = isoDate(end + DAY_MS)
    const start = new Date(end + DAY_MS)
    for (let months = 1; months <= 12; months += 1) {
      const targetMonth = start.getUTCMonth() + months
      const targetMonthEnd = new Date(Date.UTC(start.getUTCFullYear(), targetMonth + 1, 0))
      const lastDay =
        start.getUTCDate() > targetMonthEnd.getUTCDate()
          ? targetMonthEnd.getTime()
          : Date.UTC(start.getUTCFullYear(), targetMonth, start.getUTCDate()) - DAY_MS
      expect(
        planPrepaidMonthlyMembership(isoDate(end), months),
        `현재권 마지막 이용일 ${isoDate(end)}, 예약 ${months}개월`,
      ).toEqual({ startDate: expectedStart, endDate: isoDate(lastDay) })
      combinations += 1
    }
  }
  expect(combinations).toBe(39_456)
})

test('한국 자정 6,576건, 만료 조회 상한 13,152건, 최근 만료 범위 3,288건을 대조한다', () => {
  let days = 0
  for (let date = FIRST_DAY; date <= THROUGH_DAY; date += DAY_MS) {
    const today = isoDate(date)
    expect(seoulDateAt(new Date(date - SEOUL_OFFSET_MS - 1)), today).toBe(isoDate(date - DAY_MS))
    expect(seoulDateAt(new Date(date - SEOUL_OFFSET_MS)), today).toBe(today)
    for (const expiryDays of [1, 7, 14, 30]) {
      expect(dashboardExpiryThrough(today, expiryDays), `${today}부터 ${expiryDays}일`).toBe(
        isoDate(date + expiryDays * DAY_MS),
      )
    }
    expect(dashboardRecentExpiryRange(today), today).toEqual({
      from: isoDate(date - 30 * DAY_MS),
      through: isoDate(date - DAY_MS),
    })
    days += 1
  }
  expect(days).toBe(3_288)
})
