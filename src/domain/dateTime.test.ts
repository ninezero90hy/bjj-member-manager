import { expect, it } from 'vitest'
import { formatKoreanDateTime, formatKoreanTime } from './dateTime'

it.each([
  ['2026-10-10T17:12:42.914Z', '2026년 10월 11일 02:12:42'],
  ['2026-10-11T02:12:42.914+09:00', '2026년 10월 11일 02:12:42'],
  ['2026-10-10T14:59:59.999Z', '2026년 10월 10일 23:59:59'],
  ['2026-10-10T15:00:00.000Z', '2026년 10월 11일 00:00:00'],
  ['2026-12-31T15:00:00.000Z', '2027년 01월 01일 00:00:00'],
  ['2028-02-28T15:00:00.000Z', '2028년 02월 29일 00:00:00'],
])('저장 시각 %s는 한국 날짜와 24시간 시각 %s로 표시한다', (timestamp, expected) => {
  expect(formatKoreanDateTime(timestamp)).toBe(expected)
})

it.each([
  ['2026-10-10T17:12:42.914Z', '02:12:42'],
  ['2026-10-10T14:59:59.999Z', '23:59:59'],
  ['2026-10-10T15:00:00.000Z', '00:00:00'],
])('출석 시각 %s는 한국 시각 %s로 표시한다', (timestamp, expected) => {
  expect(formatKoreanTime(timestamp)).toBe(expected)
})

it.each(['', 'invalid'])('유효하지 않은 시각 %s는 화면 렌더링을 중단하지 않는다', (timestamp) => {
  expect(formatKoreanDateTime(timestamp)).toBe('-')
  expect(formatKoreanTime(timestamp)).toBe('-')
})
