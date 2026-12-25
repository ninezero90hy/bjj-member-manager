import { InfoNotice } from '../components/InfoNotice'
import { UNLIMITED_WEEKLY_ATTENDANCE_DAYS } from '../domain/membershipProductTerms'
import { Button } from '../components/ui/button'
import { useCallback, useEffect, useRef, useState } from 'react'
import { formatKoreanTime } from '../domain/dateTime'
import { Check, Clock12, Delete, RotateCcw } from 'lucide-react'
import type { Branch } from '../config/branches'
import {
  KIOSK_IDLE_MS,
  KIOSK_RESULT_MS,
  type KioskLookup,
  type KioskSelection,
} from '../domain/kioskLookup'
import { lookupRegisteredKiosk, selectRegisteredKiosk } from '../services/kioskLookup'
import { AdminAuthError } from '../services/adminAuth'
import { Badge } from '../components/ui/badge'
import { statusLabels } from '../config/statusLabels'
import { useKioskAttendance } from '../hooks/useKioskAttendance'
import { useKioskSounds } from '../hooks/useKioskSounds'
import { useKioskActionFocus } from '../hooks/useKioskActionFocus'
import { KioskClosedError, type KioskAttendanceView } from '../services/kioskAttendance'
import { KioskCandidateNames, KioskResultName } from './KioskCandidateNames'
import {
  isKioskAttendanceClosed,
  nextKioskAttendanceBoundary,
  seoulDateAt,
} from '../domain/membership'
import { KIOSK_CLOSED_MESSAGE, KIOSK_MEMBERSHIP_REJECTIONS } from '../domain/kioskAttendance'
import { BrandMark } from '../components/BrandMark'
import {
  kioskClockNeedsDayCheck,
  kioskClockNow,
  type KioskClockSample,
} from '../services/kioskClock'
import { kioskSession } from '../services/kioskSession'
import './RegisteredKiosk.css'

const idleNotice = `${KIOSK_IDLE_MS / 1000}초간 입력이 없으면 처음 화면으로 돌아갑니다.`

const DESK_LOOKUP = '안내 데스크에서 회원 정보를 확인해 주세요.'
const DESK_ATTENDANCE = '안내 데스크에서 출석을 확인해 주세요.'
const REENTER = '번호를 다시 입력해 주세요.'
const REJECTION_LABELS: Readonly<Record<string, string>> = {
  MEMBERSHIP_PAUSED: statusLabels.paused,
  MEMBERSHIP_REFUNDED: statusLabels.refunded,
  MEMBERSHIP_NOT_STARTED: statusLabels.upcoming,
  MEMBERSHIP_WEEKLY_LIMIT: '주 출석 한도 도달',
}

function lookupHeading(lookup: KioskLookup) {
  if (lookup.outcome === 'manager_required') return DESK_LOOKUP
  if (lookup.outcome === 'not_found') return '회원을 찾을 수 없습니다'
  return '본인을 선택해주세요'
}

function attendanceHeading(receipt: KioskAttendanceView) {
  if (receipt.replayed || receipt.outcome === 'created') return '출석이 저장되었습니다.'
  return '오늘 이미 출석했습니다.'
}

function isAttendanceSessionClosed(day: string, now: Date) {
  return seoulDateAt(now) !== day || isKioskAttendanceClosed(now)
}
type RegisteredKioskProps = { branch: Branch; onUnauthorized: () => void }

function KioskClosedNotice() {
  return (
    <section className="kiosk-closed" aria-label={KIOSK_CLOSED_MESSAGE} role="status">
      <header className="kiosk-closed-brand">
        <span>
          <BrandMark size={32} /> MAT
        </span>
        <span>출석 · 회원권 확인</span>
      </header>
      <div className="kiosk-closed-card">
        <div className="kiosk-closed-clock" aria-hidden="true">
          <Clock12 />
        </div>
        <div className="kiosk-closed-copy">
          <h1>
            <strong>밤 12시부터</strong> 출석할 수 있습니다.
          </h1>
          <p>번호 입력 화면으로 자동으로 돌아갑니다.</p>
        </div>
      </div>
    </section>
  )
}

/** 전환 때 진행 중인 조회·저장 화면을 마운트 해제한다. */
export function RegisteredKiosk({
  branch,
  clock,
  onUnauthorized,
}: RegisteredKioskProps & { clock?: KioskClockSample }) {
  const [sample, setSample] = useState(clock)
  const [instant, setInstant] = useState(() => kioskClockNow(clock))
  const dayCheck = useRef<string | undefined>(undefined)
  const readClock = useCallback(() => kioskClockNow(sample), [sample])
  const syncClock = (next: KioskClockSample) => {
    setSample(next)
    setInstant(kioskClockNow(next))
  }
  useEffect(() => {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    function refresh() {
      clearTimeout(timer)
      const now = readClock()
      setInstant(now)
      timer = setTimeout(refresh, nextKioskAttendanceBoundary(now) - now.getTime())
      if (!kioskClockNeedsDayCheck(sample)) return
      const day = seoulDateAt(now)
      if (dayCheck.current === day) return
      dayCheck.current = day
      void kioskSession(branch.id, undefined, controller.signal)
        .then(({ clock: fresh }) => {
          if (!fresh || controller.signal.aborted) return
          if (seoulDateAt(kioskClockNow(fresh)) < seoulDateAt(readClock())) return
          setSample(fresh)
        })
        .catch((failure: unknown) => {
          if (controller.signal.aborted) return
          if (failure instanceof AdminAuthError && failure.status === 401) onUnauthorized()
        })
    }
    refresh()
    document.addEventListener('visibilitychange', refresh)
    return () => {
      controller.abort()
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [branch.id, onUnauthorized, readClock, sample])
  if (isKioskAttendanceClosed(instant)) return <KioskClosedNotice />
  const day = seoulDateAt(instant)
  return (
    <KioskAttendanceSession
      key={day}
      branch={branch}
      day={day}
      readClock={readClock}
      onClosed={syncClock}
      onUnauthorized={onUnauthorized}
    />
  )
}

/** 저장 응답을 확인한 뒤에만 출석 완료를 표시한다. */
function KioskAttendanceSession({
  branch,
  day,
  readClock,
  onClosed,
  onUnauthorized,
}: RegisteredKioskProps & {
  day: string
  readClock: () => Date
  onClosed: (clock: KioskClockSample) => void
}) {
  const [digits, setDigits] = useState('')
  const [lastDigit, setLastDigit] = useState<string | null>(null)
  const [lookup, setLookup] = useState<KioskLookup>()
  const [selection, setSelection] = useState<KioskSelection>()
  const [lookupFailed, setLookupFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [pendingCandidate, setPendingCandidate] = useState<number | null>(null)
  const [interaction, setInteraction] = useState(0)
  const selectedRequest = useRef<{ token: string; key: string } | undefined>(undefined)
  const { prepareSound, clearSound } = useKioskSounds()
  const attendance = useKioskAttendance(
    branch.id,
    onUnauthorized,
    prepareSound,
    readClock,
    onClosed,
  )
  const { receipt, rejection, retrySubject, deskRequired, clear: clearAttendance } = attendance
  const activeRequest = busy || attendance.busy
  const mustReenter =
    lookupFailed ||
    rejection?.code === 'SELECTION_EXPIRED' ||
    rejection?.code === 'ATTENDANCE_CHANGED' ||
    (rejection && !rejection.subject && KIOSK_MEMBERSHIP_REJECTIONS.has(rejection.code))
  const pending = useRef<AbortController | undefined>(undefined)
  const stage = (() => {
    if (retrySubject) return '출석 저장'
    if (receipt) return attendanceHeading(receipt)
    if (deskRequired) return DESK_ATTENDANCE
    if (mustReenter) return REENTER
    if (rejection) return '출석 미저장'
    if (selection) return '회원권 조회 결과'
    if (lookup) return lookupHeading(lookup)
    return '출석 · 회원권 확인'
  })()
  const nextAction = useKioskActionFocus<HTMLButtonElement>(stage, !activeRequest)
  const clear = () => {
    clearSound()
    clearAttendance()
    selectedRequest.current = undefined
    pending.current?.abort()
    pending.current = undefined
    setDigits('')
    setLastDigit(null)
    setLookup(undefined)
    setSelection(undefined)
    setLookupFailed(false)
    setBusy(false)
    setPendingCandidate(null)
    setInteraction(0)
  }
  const idleStage = lookup?.outcome === 'manager_required' ? DESK_LOOKUP : ''
  useEffect(() => () => pending.current?.abort(), [])
  useEffect(() => {
    if (
      attendance.busy ||
      (interaction === 0 && !receipt && !rejection && !retrySubject && !deskRequired)
    )
      return
    const timer = setTimeout(
      () => {
        clearSound()
        pending.current?.abort()
        pending.current = undefined
        selectedRequest.current = undefined
        clearAttendance()
        setDigits('')
        setLastDigit(null)
        setLookup(undefined)
        setSelection(undefined)
        setLookupFailed(false)
        setBusy(false)
        setPendingCandidate(null)
        setInteraction(0)
      },
      receipt ? KIOSK_RESULT_MS : KIOSK_IDLE_MS,
    )
    return () => clearTimeout(timer)
  }, [
    interaction,
    receipt,
    rejection,
    retrySubject,
    deskRequired,
    attendance.busy,
    clearAttendance,
    clearSound,
    idleStage,
  ])
  useEffect(() => {
    const input = (event: KeyboardEvent) => {
      if (
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        lookup ||
        selection ||
        activeRequest ||
        retrySubject ||
        receipt ||
        deskRequired ||
        mustReenter ||
        rejection
      )
        return
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement)
        return
      if (/^[0-9]$/.test(event.key)) {
        if (!digits) clearSound()
        if (digits.length < 4) setLastDigit(event.key)
        setDigits((value) => (value.length < 4 ? value + event.key : value))
        setInteraction((value) => value + 1)
      }
      if (event.key === 'Backspace') {
        event.preventDefault()
        setLastDigit(null)
        setDigits((value) => value.slice(0, -1))
        setInteraction((value) => value + 1)
      }
    }
    window.addEventListener('keydown', input)
    return () => window.removeEventListener('keydown', input)
  }, [
    digits,
    lookup,
    selection,
    activeRequest,
    retrySubject,
    receipt,
    deskRequired,
    mustReenter,
    rejection,
    clearSound,
  ])
  const run = async (token?: string, candidateIndex?: number) => {
    if (activeRequest || pending.current || isAttendanceSessionClosed(day, readClock())) return
    const playSound = prepareSound()
    const playSelectionSound = ({ status }: KioskSelection) => {
      if (status !== 'active') playSound?.('unavailable')
    }
    setInteraction((value) => value + 1)
    const controller = new AbortController()
    pending.current = controller
    const isCurrent = () =>
      !controller.signal.aborted && !isAttendanceSessionClosed(day, readClock())
    setBusy(true)
    setPendingCandidate(candidateIndex ?? null)
    setLookupFailed(false)
    clearAttendance()
    try {
      if (token) {
        const key = crypto.randomUUID()
        const result = await selectRegisteredKiosk(branch.id, token, controller.signal, key)
        if (isCurrent()) {
          setSelection(result)
          selectedRequest.current = { token, key }
          setLookup(undefined)
          setDigits('')
          setLastDigit(null)
          playSelectionSound(result)
        }
        return
      }
      const result = await lookupRegisteredKiosk(branch.id, digits, controller.signal)
      if (!isCurrent()) return
      if (result.candidates.length !== 1) {
        setDigits('')
        setLastDigit(null)
        setLookup(result)
        return
      }
      const key = crypto.randomUUID()
      const selected = await selectRegisteredKiosk(
        branch.id,
        result.candidates[0]!.selectionToken,
        controller.signal,
        key,
      )
      if (isCurrent()) {
        if (selected.status === 'active' && !isAttendanceSessionClosed(day, readClock())) {
          await attendance.submit({
            token: result.candidates[0]!.selectionToken,
            subject: selected,
            key,
          })
          if (isCurrent()) {
            setDigits('')
            setLastDigit(null)
          }
          return
        }
        setSelection(selected)
        setDigits('')
        setLastDigit(null)
        playSelectionSound(selected)
      }
    } catch (failure) {
      if (!isCurrent()) return
      setDigits('')
      setLastDigit(null)
      setLookup(undefined)
      setSelection(undefined)
      selectedRequest.current = undefined
      if (failure instanceof AdminAuthError && failure.status === 401) {
        onUnauthorized()
        return
      }
      if (failure instanceof KioskClosedError && failure.clock) {
        onClosed(failure.clock)
        return
      }
      setLookupFailed(true)
    } finally {
      if (pending.current === controller) {
        pending.current = undefined
        setPendingCandidate(null)
        setBusy(false)
      }
    }
  }
  const saveSelection = () => {
    if (activeRequest || isAttendanceSessionClosed(day, readClock())) return
    if (retrySubject) {
      void attendance.submit()
      return
    }
    const request = selectedRequest.current
    if (!request || !selection) return
    selectedRequest.current = undefined
    void attendance.submit({ ...request, subject: selection })
  }
  function notice(message: string, action: string, detail?: string) {
    return (
      <div className="kiosk-result">
        <h1>{message}</h1>
        {detail && <p className="kiosk-instruction">{detail}</p>}
        <div className="kiosk-actions">
          <Button
            ref={nextAction}
            variant="outline"
            className="button button-outline kiosk-next-action"
            onClick={clear}
          >
            {action}
          </Button>
        </div>
      </div>
    )
  }
  const lookupButtonLabel = () => {
    if (attendance.busy) return '저장 중…'
    if (busy) return '확인 중…'
    return '회원 확인'
  }
  const announcedStage = () => {
    if (attendance.busy) return '저장 중…'
    if (stage === '출석 · 회원권 확인' && digits.length > 0)
      return `4자리 중 ${digits.length}자리 입력됨`
    return stage
  }
  function content() {
    if (deskRequired) return notice(DESK_ATTENDANCE, '처음으로', idleNotice)
    if (mustReenter) return notice(REENTER, '다시 입력')
    if (rejection && !rejection.subject)
      return notice('출석은 저장되지 않았습니다.', '처음으로', '안내 데스크에서 확인해 주세요.')
    if (receipt)
      return (
        <div className="kiosk-result">
          <Check className="kiosk-receipt-check" size={36} aria-hidden="true" />
          <h1>{attendanceHeading(receipt)}</h1>
          <p className="kiosk-receipt-summary">
            {receipt.displayName && (
              <>
                <KioskResultName name={receipt.displayName} />
                {' · '}
              </>
            )}
            {formatKoreanTime(receipt.checkedInAt)}
            {receipt.remainingSessions !== undefined && ` · 남은 ${receipt.remainingSessions}회`}
          </p>
          {receipt.weeklyAttendanceDays !== undefined && (
            <p className="helper-text">
              이번 주 {receipt.attendedWeekDays}일 출석 ·{' '}
              {receipt.weeklyAttendanceDays === UNLIMITED_WEEKLY_ATTENDANCE_DAYS
                ? '무제한'
                : `주 ${receipt.weeklyAttendanceDays}일권`}
            </p>
          )}
          <div className="kiosk-actions">
            <Button
              ref={nextAction}
              className="button button-primary kiosk-next-action kiosk-stage-primary"
              onClick={clear}
            >
              처음으로
            </Button>
          </div>
          <InfoNotice className="kiosk-notice">
            {KIOSK_RESULT_MS / 1000}초 후 처음 화면으로 돌아갑니다.
          </InfoNotice>
        </div>
      )
    const membershipResult = retrySubject ?? rejection?.subject ?? selection
    if (membershipResult) {
      const canSave = !rejection && membershipResult.status === 'active'
      const exhausted =
        rejection?.code === 'MEMBERSHIP_SESSIONS_EXHAUSTED' ||
        membershipResult.remainingSessions === 0
      const label = (() => {
        if (rejection) return REJECTION_LABELS[rejection.code]
        if (membershipResult.status !== 'active' && membershipResult.status !== 'expired')
          return statusLabels[membershipResult.status]
        return undefined
      })()
      return (
        <div className="kiosk-result">
          <h1 aria-label={membershipResult.displayName + '님'}>
            <KioskResultName name={membershipResult.displayName} />
          </h1>
          <p className="kiosk-receipt-summary">
            {membershipResult.productName ?? '등록된 상품 정보 없음'}
            {membershipResult.endDate && !exhausted && ` · ${membershipResult.endDate}까지`}
            {exhausted && ' · 남은 0회'}
          </p>
          {label && (
            <Badge className={`status-badge status-${membershipResult.status}`}>{label}</Badge>
          )}
          {!canSave && (
            <div className="kiosk-notice" role="status">
              <p>{rejection?.message ?? '이 회원권으로 출석할 수 없습니다.'}</p>
              <p>출석은 저장되지 않았습니다.</p>
              {exhausted && <p>관리자에게 확인해주세요.</p>}
            </div>
          )}
          <div className="kiosk-actions">
            {canSave && (
              <Button
                ref={nextAction}
                className="button button-primary kiosk-next-action kiosk-stage-primary"
                disabled={activeRequest}
                onClick={saveSelection}
              >
                {attendance.busy ? '저장 중…' : '출석 저장'}
              </Button>
            )}
            <Button
              ref={canSave ? undefined : nextAction}
              variant="outline"
              className="button button-outline kiosk-next-action"
              onClick={clear}
            >
              {exhausted ? '처음으로' : '다시 입력'}
            </Button>
          </div>
          <InfoNotice className="kiosk-notice">{idleNotice}</InfoNotice>
        </div>
      )
    }
    if (lookup?.outcome === 'manager_required') return notice(DESK_LOOKUP, '다시 입력')
    if (lookup)
      return (
        <div className="kiosk-selection">
          <h1>{lookupHeading(lookup)}</h1>
          <KioskCandidateNames
            candidates={lookup.candidates.map(({ displayName, selectionToken }) => ({
              key: selectionToken,
              name: displayName,
            }))}
            nextAction={nextAction}
            disabled={busy}
            pendingIndex={pendingCandidate}
            onSelect={(index) => void run(lookup.candidates[index].selectionToken, index)}
            onInteraction={() => setInteraction((value) => value + 1)}
          />
          <div className="kiosk-actions">
            <Button
              ref={lookup.candidates.length === 0 ? nextAction : undefined}
              variant="outline"
              className="button button-outline kiosk-next-action"
              onClick={clear}
            >
              다시 입력
            </Button>
          </div>
          <InfoNotice className="kiosk-notice">{idleNotice}</InfoNotice>
        </div>
      )
    return (
      <>
        <h1>출석 · 회원권 확인</h1>
        <p className="kiosk-instruction">{branch.name} · 휴대폰 번호 뒤 4자리를 입력해주세요.</p>
        <div className="digit-slots" aria-label={`4자리 중 ${digits.length}자리 입력됨`}>
          {[0, 1, 2, 3].map((index) => (
            <span key={index} className={digits[index] ? 'filled' : ''}>
              {digits[index] ?? '—'}
            </span>
          ))}
        </div>
        <div className="keypad">
          {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((digit) => (
            <Button
              key={digit}
              variant="outline"
              data-last-digit={lastDigit === String(digit) || undefined}
              ref={digit === 1 ? nextAction : undefined}
              disabled={activeRequest || digits.length === 4}
              aria-label={`숫자 ${digit}`}
              onClick={() => {
                if (!digits) clearSound()
                setLastDigit(String(digit))
                setDigits((value) => value + digit)
                setInteraction((value) => value + 1)
              }}
            >
              {digit}
            </Button>
          ))}
          <Button variant="outline" className="secondary-key keypad-clear" onClick={clear}>
            <RotateCcw size={18} aria-hidden="true" />
            전체 삭제
          </Button>
          <Button
            disabled={activeRequest || digits.length === 4}
            aria-label="숫자 0"
            variant="outline"
            data-last-digit={lastDigit === '0' || undefined}
            onClick={() => {
              if (!digits) clearSound()
              setLastDigit('0')
              setDigits((value) => value + '0')
              setInteraction((value) => value + 1)
            }}
          >
            0
          </Button>
          <Button
            variant="outline"
            className="secondary-key keypad-backspace"
            disabled={activeRequest}
            aria-label="마지막 숫자 지우기"
            onClick={() => {
              setLastDigit(null)
              setDigits((value) => value.slice(0, -1))
              setInteraction((value) => value + 1)
            }}
          >
            <Delete size={22} aria-hidden="true" />
            삭제
          </Button>
        </div>
        <Button
          className="button button-primary kiosk-submit"
          disabled={activeRequest || digits.length !== 4}
          onClick={() => void run()}
        >
          {lookupButtonLabel()}
        </Button>
        <div className="kiosk-guidance">
          <InfoNotice className="kiosk-notice">{idleNotice}</InfoNotice>
        </div>
      </>
    )
  }
  return (
    <section aria-label="등록 기기 회원 조회">
      <p className="sr-only" role="status">
        {announcedStage()}
      </p>
      {content()}
    </section>
  )
}
