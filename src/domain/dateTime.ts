const KOREAN_TIME_OPTIONS = {
  timeZone: 'Asia/Seoul',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
} satisfies Intl.DateTimeFormatOptions

const koreanDateTimeFormatter = new Intl.DateTimeFormat('ko-KR', {
  ...KOREAN_TIME_OPTIONS,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})
const koreanTimeFormatter = new Intl.DateTimeFormat('ko-KR', KOREAN_TIME_OPTIONS)

/** 저장된 시각을 화면에서 한국 날짜와 24시간 시각으로 표시하며 원본은 변경하지 않는다. */
export function formatKoreanDateTime(timestamp: string): string {
  const instant = new Date(timestamp)
  if (!Number.isFinite(instant.getTime())) return '-'
  const parts = koreanDateTimeFormatter.formatToParts(instant)
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((entry) => entry.type === type)?.value
  return `${part('year')}년 ${part('month')}월 ${part('day')}일 ${part('hour')}:${part('minute')}:${part('second')}`
}

/** 날짜를 별도로 보여주는 출석 화면에서 한국 시각만 24시간 형식으로 표시한다. */
export function formatKoreanTime(timestamp: string): string {
  const instant = new Date(timestamp)
  if (!Number.isFinite(instant.getTime())) return '-'
  return koreanTimeFormatter.format(instant)
}
