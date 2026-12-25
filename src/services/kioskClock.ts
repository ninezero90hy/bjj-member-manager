import { KIOSK_ATTENDANCE_CLOCK_HEADER } from '../domain/kioskAttendance'
import { seoulDateAt } from '../domain/membership'

export type KioskClockSample = { serverTime: number; requestedAt: number; receivedAt: number }

/** 서버 시각이 측정된 구간을 기기 벽시계와 독립적으로 기록한다. */
export function readKioskClockSample(
  response: Response,
  requestedAt: number,
): KioskClockSample | undefined {
  const serverTime = Date.parse(response.headers.get(KIOSK_ATTENDANCE_CLOCK_HEADER) ?? '')
  if (Number.isFinite(serverTime)) return { serverTime, requestedAt, receivedAt: performance.now() }
}

function clockRange(sample: KioskClockSample) {
  const now = performance.now()
  const earliest = new Date(sample.serverTime + now - sample.receivedAt)
  const latest = new Date(sample.serverTime + now - sample.requestedAt)
  return { earliest, latest, crossesMidnight: seoulDateAt(earliest) !== seoulDateAt(latest) }
}

/** 요청 지연을 포함해 마감하고, 한국 날짜가 확정된 뒤에만 다음 날을 사용한다. */
export function kioskClockNow(sample?: KioskClockSample) {
  if (!sample) return new Date()
  const { earliest, latest, crossesMidnight } = clockRange(sample)
  return crossesMidnight ? earliest : latest
}

/** 지연 범위가 자정을 가로지르면 새 서버 시각으로 업무 날짜를 확인한다. */
export function kioskClockNeedsDayCheck(sample?: KioskClockSample): boolean {
  return sample !== undefined && clockRange(sample).crossesMidnight
}
