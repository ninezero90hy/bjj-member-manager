import { KIOSK_ATTENDANCE_CLOCK_HEADER } from '../domain/kioskAttendance'

export type KioskClockSample = { serverTime: number; receivedAt: number }

/** 연결하거나 서버 제한을 확인했을 때부터 기기 시계 수정에 영향받지 않는 업무 시간을 사용한다. */
export function readKioskClockSample(response: Response): KioskClockSample | undefined {
  const serverTime = Date.parse(response.headers.get(KIOSK_ATTENDANCE_CLOCK_HEADER) ?? '')
  if (Number.isFinite(serverTime)) return { serverTime, receivedAt: performance.now() }
}

export function kioskClockNow(sample?: KioskClockSample) {
  if (!sample) return new Date()
  return new Date(sample.serverTime + performance.now() - sample.receivedAt)
}
