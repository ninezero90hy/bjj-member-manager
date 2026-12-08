import { useCallback, useEffect, useRef, useState } from 'react'
import { saveKioskAttendance, type KioskAttendanceView } from '../services/kioskAttendance'
import { AdminAuthError } from '../services/adminAuth'
import type { PrepareKioskSound } from './useKioskSounds'
type PendingAttendance = { token: string; key: string }

const MEMBERSHIP_REJECTIONS = new Set([
  'MEMBERSHIP_EXPIRED',
  'MEMBERSHIP_PAUSED',
  'MEMBERSHIP_NOT_STARTED',
  'MEMBERSHIP_REFUNDED',
  'MEMBERSHIP_WEEKLY_LIMIT',
  'MEMBERSHIP_SESSIONS_EXHAUSTED',
])
/** 확인되지 않은 저장은 메모리의 동일 키·본문으로만 재시도하고 초기화·연결 전환 시 지운다. */
export function useKioskAttendance(
  branchId: string,
  onUnauthorized: () => void,
  prepareSound: PrepareKioskSound,
) {
  const pending = useRef<PendingAttendance | undefined>(undefined)
  const controller = useRef<AbortController | undefined>(undefined)
  const [hasPending, setHasPending] = useState(false),
    [busy, setBusy] = useState(false)
  const [receipt, setReceipt] = useState<KioskAttendanceView>(),
    [error, setError] = useState('')
  const clear = useCallback(() => {
    controller.current?.abort()
    controller.current = undefined
    pending.current = undefined
    setHasPending(false)
    setBusy(false)
    setReceipt(undefined)
    setError('')
  }, [])
  useEffect(
    () => () => {
      controller.current?.abort()
      pending.current = undefined
    },
    [],
  )
  const submit = async (token?: string) => {
    if (controller.current) return
    if (!pending.current) {
      if (!token) return
      pending.current = { token, key: crypto.randomUUID() }
    }
    const playSound = prepareSound()
    const request = pending.current,
      current = new AbortController()
    controller.current = current
    setHasPending(true)
    setBusy(true)
    setError('')
    try {
      const saved = await saveKioskAttendance(branchId, request.token, request.key, current.signal)
      if (current.signal.aborted || pending.current !== request) return
      pending.current = undefined
      setHasPending(false)
      setReceipt(saved)
      if (!saved.replayed) playSound?.('confirmed')
    } catch (failure) {
      if (current.signal.aborted || pending.current !== request) return
      if (failure instanceof AdminAuthError && failure.status === 401) {
        clear()
        onUnauthorized()
        return
      }
      if (failure instanceof AdminAuthError && [400, 403, 404, 409].includes(failure.status)) {
        pending.current = undefined
        setHasPending(false)
        if (failure.status === 409 && MEMBERSHIP_REJECTIONS.has(failure.code))
          playSound?.('unavailable')
      }
      setError(
        failure instanceof AdminAuthError
          ? failure.message
          : '출석 저장 결과를 확인하지 못했습니다. 같은 요청으로 다시 확인해주세요.',
      )
    } finally {
      if (controller.current === current) {
        controller.current = undefined
        setBusy(false)
      }
    }
  }
  return { hasPending, busy, receipt, error, submit, clear }
}
