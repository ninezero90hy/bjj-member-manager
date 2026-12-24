import { InfoNotice } from '../components/InfoNotice'
import { UNLIMITED_WEEKLY_ATTENDANCE_DAYS } from '../domain/membershipProductTerms'
import { Button } from '../components/ui/button'
import { useEffect, useRef, useState } from 'react'
import { formatKoreanTime } from '../domain/dateTime'
import { Check, Delete, RotateCcw } from 'lucide-react'
import type { Branch } from '../config/branches'
import {
  KIOSK_IDLE_MS,
  KIOSK_RESULT_MS,
  type KioskLookup,
  type KioskSelection,
} from '../domain/kioskLookup'
import { lookupRegisteredKiosk, selectRegisteredKiosk } from '../services/kioskLookup'
import { ApiUnavailableError } from '../services/apiRequest'
import { AdminAuthError } from '../services/adminAuth'
import { Badge } from '../components/ui/badge'
import { statusLabels } from '../config/statusLabels'
import { useKioskAttendance } from '../hooks/useKioskAttendance'
import { useKioskSounds } from '../hooks/useKioskSounds'
import { useKioskActionFocus } from '../hooks/useKioskActionFocus'
import type { KioskAttendanceView } from '../services/kioskAttendance'
import { KioskCandidateNames, KioskResultName } from './KioskCandidateNames'

const idleNotice = `${KIOSK_IDLE_MS / 1000}초간 입력이 없으면 처음 화면으로 돌아갑니다.`

function lookupHeading(lookup: KioskLookup) {
  if (lookup.outcome === 'manager_required') return '안내 데스크에 확인해주세요'
  if (lookup.outcome === 'not_found') return '회원을 찾을 수 없습니다'
  return '본인을 선택해주세요'
}

function attendanceHeading(receipt: KioskAttendanceView) {
  if (receipt.replayed) return '이전 출석 저장 확인'
  if (receipt.outcome === 'created') return '출석이 저장되었습니다'
  return '이미 출석했습니다'
}
/** 저장 응답을 확인한 뒤에만 출석 완료를 표시하며 초기화·지점 전환에서 개인정보와 대기 요청을 지운다. */
export function RegisteredKiosk({
  branch,
  onUnauthorized,
}: {
  branch: Branch
  onUnauthorized: () => void
}) {
  const [digits, setDigits] = useState('')
  const [lastDigit, setLastDigit] = useState<string | null>(null)
  const [lookup, setLookup] = useState<KioskLookup>()
  const [selection, setSelection] = useState<KioskSelection>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [pendingCandidate, setPendingCandidate] = useState<number | null>(null)
  const [interaction, setInteraction] = useState(0)
  const selectedToken = useRef<string | undefined>(undefined)
  const { prepareSound, clearSound } = useKioskSounds()
  const attendance = useKioskAttendance(branch.id, onUnauthorized, prepareSound)
  const { receipt, exhausted, rejection, hasPending, clear: clearAttendance } = attendance
  const pending = useRef<AbortController | undefined>(undefined)
  const stage = (() => {
    if (hasPending) return '출석 저장 확인'
    if (receipt) return attendanceHeading(receipt)
    if (exhausted) return '출석 불가'
    if (rejection) return '출석 미저장'
    if (selection) return '회원권 조회 결과'
    if (lookup) return lookupHeading(lookup)
    return '출석 · 회원권 확인'
  })()
  const nextAction = useKioskActionFocus<HTMLButtonElement>(
    stage,
    hasPending ? !attendance.busy : !busy,
  )
  const clear = () => {
    clearSound()
    clearAttendance()
    selectedToken.current = undefined
    pending.current?.abort()
    pending.current = undefined
    setDigits('')
    setLastDigit(null)
    setLookup(undefined)
    setSelection(undefined)
    setError('')
    setBusy(false)
    setPendingCandidate(null)
    setInteraction(0)
  }
  useEffect(() => () => pending.current?.abort(), [])
  useEffect(() => {
    if (hasPending || (interaction === 0 && !receipt && !exhausted && !rejection)) return
    const timer = setTimeout(
      () => {
        clearSound()
        pending.current?.abort()
        pending.current = undefined
        selectedToken.current = undefined
        clearAttendance()
        setDigits('')
        setLastDigit(null)
        setLookup(undefined)
        setSelection(undefined)
        setError('')
        setBusy(false)
        setPendingCandidate(null)
        setInteraction(0)
      },
      receipt ? KIOSK_RESULT_MS : KIOSK_IDLE_MS,
    )
    return () => clearTimeout(timer)
  }, [interaction, receipt, exhausted, rejection, hasPending, clearAttendance, clearSound])
  useEffect(() => {
    const input = (event: KeyboardEvent) => {
      if (
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        lookup ||
        selection ||
        busy ||
        hasPending ||
        receipt ||
        exhausted ||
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
  }, [digits, lookup, selection, busy, hasPending, receipt, exhausted, rejection, clearSound])
  const run = async (token?: string, candidateIndex?: number) => {
    if (busy) return
    const playSound = prepareSound()
    const playSelectionSound = ({ status }: KioskSelection) => {
      if (status !== 'active') playSound?.('unavailable')
    }
    setInteraction((value) => value + 1)
    pending.current?.abort()
    const controller = new AbortController()
    pending.current = controller
    setBusy(true)
    setPendingCandidate(candidateIndex ?? null)
    setError('')
    clearAttendance()
    try {
      if (token) {
        const result = await selectRegisteredKiosk(branch.id, token, controller.signal)
        if (!controller.signal.aborted) {
          setSelection(result)
          selectedToken.current = token
          setLookup(undefined)
          setDigits('')
          setLastDigit(null)
          playSelectionSound(result)
        }
        return
      }
      const result = await lookupRegisteredKiosk(branch.id, digits, controller.signal)
      if (controller.signal.aborted) return
      setDigits('')
      setLastDigit(null)
      if (result.candidates.length !== 1) {
        setLookup(result)
        return
      }
      const selected = await selectRegisteredKiosk(
        branch.id,
        result.candidates[0]!.selectionToken,
        controller.signal,
      )
      if (!controller.signal.aborted) {
        setSelection(selected)
        selectedToken.current = result.candidates[0]!.selectionToken
        setLookup(undefined)
        playSelectionSound(selected)
      }
    } catch (failure) {
      if (controller.signal.aborted) return
      setDigits('')
      setLastDigit(null)
      setLookup(undefined)
      setSelection(undefined)
      selectedToken.current = undefined
      if (failure instanceof AdminAuthError && failure.status === 401) {
        onUnauthorized()
        return
      }
      setError(
        failure instanceof AdminAuthError || failure instanceof ApiUnavailableError
          ? failure.message
          : '회원 응답을 확인하지 못했습니다. 다시 입력해주세요.',
      )
    } finally {
      if (pending.current === controller) {
        pending.current = undefined
        setPendingCandidate(null)
        setBusy(false)
      }
    }
  }
  function content() {
    if (hasPending)
      return (
        <div className="kiosk-result">
          <h1>출석 저장 확인</h1>
          <p className="kiosk-instruction">저장 여부를 확인해주세요.</p>
          {attendance.error && (
            <p className="form-error" role="alert">
              {attendance.error}
            </p>
          )}
          <div className="kiosk-actions">
            <Button
              ref={nextAction}
              className="button button-primary kiosk-next-action"
              disabled={attendance.busy}
              onClick={() => void attendance.submit()}
            >
              {attendance.busy ? '저장 확인 중…' : '같은 요청으로 다시 확인'}
            </Button>
            <Button variant="outline" className="button button-outline" onClick={clear}>
              처음으로
            </Button>
          </div>
          <InfoNotice className="kiosk-notice" tone="warning">
            이미 저장됐을 수 있습니다.
            <br /> 다시 입력하면 오늘의 최초 출석 기록을 확인합니다.
          </InfoNotice>
        </div>
      )
    if (rejection)
      return (
        <div className="kiosk-result">
          <h1>출석 미저장</h1>
          <InfoNotice className="kiosk-notice" role="alert" tone="error">
            {rejection}
            <br /> 관리자에게 확인해주세요.
          </InfoNotice>
          <div className="kiosk-actions">
            <Button
              ref={nextAction}
              className="button button-primary kiosk-next-action"
              onClick={clear}
            >
              처음으로
            </Button>
          </div>
        </div>
      )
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
          {receipt.replayed && (
            <InfoNotice className="kiosk-notice">
              이전 출석의 저장을 확인했습니다.
              <br /> 현재 이용 가능 여부를 승인한 결과는 아닙니다.
            </InfoNotice>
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
          {receipt.replayed && (
            <details className="kiosk-stage-details" open={!receipt.displayName}>
              <summary>출석 세부 정보</summary>
              <dl className="detail-list">
                <div>
                  <dt>출석 날짜</dt>
                  <dd>{receipt.attendanceDate}</dd>
                </div>
                <div>
                  <dt>회원권</dt>
                  <dd>{receipt.productName ?? '등록된 상품 정보 없음'}</dd>
                </div>
                <div>
                  <dt>시작일</dt>
                  <dd>{receipt.startDate}</dd>
                </div>
                <div>
                  <dt>마지막 이용일</dt>
                  <dd>{receipt.endDate}</dd>
                </div>
                <div>
                  <dt>
                    {receipt.remainingSessions === undefined
                      ? '저장 당시 남은 기간'
                      : '차감 후 남은 횟수'}
                  </dt>
                  <dd>
                    {receipt.remainingSessions === undefined
                      ? `${receipt.remainingDays}일 · 종료일 포함`
                      : `${receipt.remainingSessions}회`}
                  </dd>
                </div>
              </dl>
            </details>
          )}
        </div>
      )
    const membershipResult = selection ?? exhausted
    if (membershipResult) {
      const canSave = selection?.status === 'active'
      return (
        <div className="kiosk-result">
          <h1 aria-label={membershipResult.displayName + '님'}>
            <KioskResultName name={membershipResult.displayName} />
          </h1>
          <p className="kiosk-receipt-summary">
            {membershipResult.productName ?? '등록된 상품 정보 없음'}
            {selection?.endDate && ` · ${selection.endDate}까지`}
            {exhausted && ' · 남은 0회'}
          </p>
          {selection && selection.status !== 'active' && selection.status !== 'expired' && (
            <Badge className={`status-badge status-${selection.status}`}>
              {statusLabels[selection.status]}
            </Badge>
          )}
          {!canSave && (
            <InfoNotice
              className="kiosk-notice"
              tone="error"
              role={exhausted ? 'alert' : undefined}
            >
              현재 회원권으로는 출석할 수 없습니다.
              <br />
              출석은 저장되지 않았습니다.
              {exhausted && (
                <>
                  <br /> 관리자에게 확인해주세요.
                </>
              )}
            </InfoNotice>
          )}
          <div className="kiosk-actions">
            {selection && canSave && (
              <Button
                ref={nextAction}
                className="button button-primary kiosk-next-action kiosk-stage-primary"
                onClick={() => {
                  const token = selectedToken.current
                  if (!token) return
                  selectedToken.current = undefined
                  setSelection(undefined)
                  setLookup(undefined)
                  setDigits('')
                  setLastDigit(null)
                  setInteraction((value) => value + 1)
                  const { displayName, productName } = selection
                  void attendance.submit({ token, subject: { displayName, productName } })
                }}
              >
                출석 저장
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
    if (lookup)
      return (
        <div className="kiosk-selection">
          <h1>{lookupHeading(lookup)}</h1>
          {lookup.outcome === 'manager_required' && (
            <InfoNotice className="kiosk-notice" tone="warning">
              같은 이름의 회원이 있거나 후보가 많습니다.
              <br /> 안내 데스크에서 관리자에게 확인해주세요.
            </InfoNotice>
          )}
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
              disabled={busy || digits.length === 4}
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
            disabled={busy || digits.length === 4}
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
            disabled={busy}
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
        {(error || attendance.error) && (
          <p className="form-error" role="alert">
            {error || attendance.error}
          </p>
        )}
        <Button
          className="button button-primary kiosk-submit"
          disabled={busy || digits.length !== 4}
          onClick={() => void run()}
        >
          {busy ? '확인 중…' : '회원 확인'}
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
        {digits.length > 0 ? `4자리 중 ${digits.length}자리 입력됨` : stage}
      </p>
      {content()}
    </section>
  )
}
