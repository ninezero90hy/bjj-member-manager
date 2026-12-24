import { useCallback, useEffect, useRef, useState } from 'react'
import {
  isConfirmedAttendanceRejection,
  KioskClosedError,
  KioskAttendanceRejectionError,
  saveKioskAttendance,
  type KioskAttendanceView,
} from '../services/kioskAttendance'
import { AdminAuthError } from '../services/adminAuth'
import { isKioskAttendanceClosed, seoulDateAt } from '../domain/membership'
import type { KioskSelection } from '../domain/kioskLookup'
import { KIOSK_MEMBERSHIP_REJECTIONS } from '../domain/kioskAttendance'
import type { PrepareKioskSound } from './useKioskSounds'
import type { KioskClockSample } from '../services/kioskClock'
type AttendanceSubject = KioskSelection
export type KioskAttendanceRejection = {
  code: string
  message: string
  subject?: AttendanceSubject
}
type AttendanceSelection = { token: string; subject: AttendanceSubject; key: string }

/** 확인되지 않은 저장은 메모리의 동일 키·본문으로만 재시도하고 초기화·연결 전환 시 지운다. */
export function useKioskAttendance(
  branchId: string,
  onUnauthorized: () => void,
  prepareSound: PrepareKioskSound,
  readClock: () => Date,
  onClosed: (clock: KioskClockSample) => void,
) {
  const pending = useRef<(AttendanceSelection & { browserDay: string }) | undefined>(undefined)
  const controller = useRef<AbortController | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [receipt, setReceipt] = useState<KioskAttendanceView>()
  const [retrySubject, setRetrySubject] = useState<AttendanceSubject>()
  const [deskRequired, setDeskRequired] = useState(false)
  const [rejection, setRejection] = useState<KioskAttendanceRejection>()
  const clear = useCallback(() => {
    controller.current?.abort()
    controller.current = undefined
    pending.current = undefined
    setBusy(false)
    setReceipt(undefined)
    setRetrySubject(undefined)
    setDeskRequired(false)
    setRejection(undefined)
  }, [])
  useEffect(
    () => () => {
      controller.current?.abort()
      pending.current = undefined
    },
    [],
  )
  const submit = async (selection?: AttendanceSelection) => {
    if (controller.current) return
    const retry = pending.current !== undefined
    if (!pending.current) {
      if (!selection) return
      pending.current = { ...selection, browserDay: seoulDateAt(readClock()) }
    }
    const playSound = prepareSound()
    const request = pending.current,
      current = new AbortController()
    controller.current = current
    const currentSession = () => {
      const now = readClock()
      return (
        !current.signal.aborted &&
        pending.current === request &&
        seoulDateAt(now) === request.browserDay &&
        !isKioskAttendanceClosed(now)
      )
    }
    setBusy(true)
    try {
      const saved = await saveKioskAttendance(
        branchId,
        request.token,
        request.key,
        current.signal,
        {
          today: request.subject.today,
          retry,
        },
      )
      if (!currentSession()) return
      pending.current = undefined
      setRetrySubject(undefined)
      setReceipt(saved)
      if (!saved.replayed) playSound?.('confirmed')
    } catch (failure) {
      if (!currentSession()) return
      if (failure instanceof KioskClosedError && failure.clock) {
        clear()
        onClosed(failure.clock)
        return
      }
      if (failure instanceof AdminAuthError && failure.status === 401) {
        clear()
        onUnauthorized()
        return
      }
      if (isConfirmedAttendanceRejection(failure)) {
        pending.current = undefined
        setRetrySubject(undefined)
        const memberReason = failure.status === 409 && KIOSK_MEMBERSHIP_REJECTIONS.has(failure.code)
        if (memberReason) playSound?.('unavailable')
        setRejection({
          code: failure instanceof KioskClosedError ? 'ATTENDANCE_CHANGED' : failure.code,
          message: failure.message,
          ...(memberReason &&
          failure instanceof KioskAttendanceRejectionError &&
          failure.member.displayName === request.subject.displayName
            ? { subject: failure.member }
            : {}),
        })
        return
      }
      if (retry) {
        pending.current = undefined
        setRetrySubject(undefined)
        setDeskRequired(true)
        return
      }
      setRetrySubject(request.subject)
    } finally {
      if (controller.current === current) {
        controller.current = undefined
        setBusy(false)
      }
    }
  }
  return { busy, receipt, retrySubject, deskRequired, rejection, submit, clear }
}
