import { useEffect, useRef, useState } from 'react'
import { Delete, RotateCcw } from 'lucide-react'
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
import { StatusBadge } from '../components/shared'
import { useKioskAttendance } from '../hooks/useKioskAttendance'
import type { KioskAttendance } from '../domain/kioskAttendance'
function attendanceHeading(receipt: KioskAttendance) {
  if (receipt.replayed) return '이전 출석 저장 확인'
  if (receipt.outcome === 'created') return '출석 완료'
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
  const [lookup, setLookup] = useState<KioskLookup>()
  const [selection, setSelection] = useState<KioskSelection>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [interaction, setInteraction] = useState(0)
  const selectedToken = useRef<string | undefined>(undefined)
  const attendance = useKioskAttendance(branch.id, onUnauthorized)
  const { receipt, hasPending, clear: clearAttendance } = attendance
  const pending = useRef<AbortController | undefined>(undefined)
  const clear = () => {
    clearAttendance()
    selectedToken.current = undefined
    pending.current?.abort()
    pending.current = undefined
    setDigits('')
    setLookup(undefined)
    setSelection(undefined)
    setError('')
    setBusy(false)
    setInteraction(0)
  }
  useEffect(() => () => pending.current?.abort(), [])
  useEffect(() => {
    if (hasPending || (interaction === 0 && !receipt)) return
    const timer = setTimeout(
      () => {
        pending.current?.abort()
        pending.current = undefined
        selectedToken.current = undefined
        clearAttendance()
        setDigits('')
        setLookup(undefined)
        setSelection(undefined)
        setError('')
        setBusy(false)
        setInteraction(0)
      },
      receipt ? KIOSK_RESULT_MS : KIOSK_IDLE_MS,
    )
    return () => clearTimeout(timer)
  }, [interaction, receipt, hasPending, clearAttendance])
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
        receipt
      )
        return
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement)
        return
      if (/^[0-9]$/.test(event.key)) {
        setDigits((value) => (value.length < 4 ? value + event.key : value))
        setInteraction((value) => value + 1)
      }
      if (event.key === 'Backspace') {
        event.preventDefault()
        setDigits((value) => value.slice(0, -1))
        setInteraction((value) => value + 1)
      }
    }
    window.addEventListener('keydown', input)
    return () => window.removeEventListener('keydown', input)
  }, [lookup, selection, busy, hasPending, receipt])
  const run = async (token?: string) => {
    if (busy) return
    setInteraction((value) => value + 1)
    pending.current?.abort()
    const controller = new AbortController()
    pending.current = controller
    setBusy(true)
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
        }
        return
      }
      const result = await lookupRegisteredKiosk(branch.id, digits, controller.signal)
      if (controller.signal.aborted) return
      setDigits('')
      setLookup(result)
      if (result.candidates.length !== 1) return
      const selected = await selectRegisteredKiosk(
        branch.id,
        result.candidates[0]!.selectionToken,
        controller.signal,
      )
      if (!controller.signal.aborted) {
        setSelection(selected)
        selectedToken.current = result.candidates[0]!.selectionToken
        setLookup(undefined)
      }
    } catch (failure) {
      if (controller.signal.aborted) return
      setDigits('')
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
        setBusy(false)
      }
    }
  }
  function content() {
    if (hasPending)
      return (
        <div className="kiosk-result">
          <h1>출석 저장 확인</h1>
          <p className="kiosk-instruction">저장 응답을 확인해야 완료됩니다.</p>
          {attendance.error && (
            <p className="form-error" role="alert">
              {attendance.error}
            </p>
          )}
          <div className="kiosk-actions">
            <button
              className="button button-primary"
              disabled={attendance.busy}
              onClick={() => void attendance.submit()}
            >
              {attendance.busy ? '저장 확인 중…' : '같은 요청으로 다시 확인'}
            </button>
            <button className="button button-outline" onClick={clear}>
              처음으로
            </button>
          </div>
          <p className="helper-text">
            처음으로 돌아가도 서버에서 이미 저장됐을 수 있습니다. 다시 입력하면 당일 최초 기록을
            확인합니다.
          </p>
        </div>
      )
    if (receipt)
      return (
        <div className="kiosk-result">
          <h1>{receipt.displayName}님</h1>
          <h2>{attendanceHeading(receipt)}</h2>
          {receipt.replayed && (
            <p className="kiosk-status-note">
              과거 저장 결과 확인입니다. 현재 이용 가능 상태를 다시 승인한 결과가 아닙니다.
            </p>
          )}
          <dl className="detail-list">
            <div>
              <dt>출석 날짜</dt>
              <dd>{receipt.attendanceDate}</dd>
            </div>
            <div>
              <dt>최초 출석 시각</dt>
              <dd>
                {new Date(receipt.checkedInAt).toLocaleTimeString('ko-KR', {
                  timeZone: 'Asia/Seoul',
                })}
              </dd>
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
              <dt>저장 당시 남은 기간</dt>
              <dd>{receipt.remainingDays}일 · 종료일 포함</dd>
            </div>
          </dl>
          <div className="kiosk-actions">
            <button className="button button-primary" onClick={clear}>
              처음으로
            </button>
          </div>
          <p className="helper-text">5초 후 자동으로 처음 화면으로 돌아갑니다.</p>
        </div>
      )
    if (selection)
      return (
        <div className="kiosk-result">
          <h1>{selection.displayName}님</h1>
          <StatusBadge status={selection.status} />
          <dl className="detail-list">
            <div>
              <dt>회원권</dt>
              <dd>{selection.productName ?? '등록된 상품 정보 없음'}</dd>
            </div>
            <div>
              <dt>마지막 이용일</dt>
              <dd>{selection.endDate ?? '—'}</dd>
            </div>
            <div>
              <dt>남은 기간</dt>
              <dd>{selection.remainingDays}일 · 종료일 포함</dd>
            </div>
          </dl>
          <p className="preview-notice">회원권 조회입니다. 출석 기록은 저장되지 않습니다.</p>
          <div className="kiosk-actions">
            {selection.status === 'active' && (
              <button
                className="button button-primary"
                onClick={() => {
                  const token = selectedToken.current
                  if (!token) return
                  selectedToken.current = undefined
                  setSelection(undefined)
                  setLookup(undefined)
                  setDigits('')
                  setInteraction((value) => value + 1)
                  void attendance.submit(token)
                }}
              >
                출석 저장
              </button>
            )}
            <button className="button button-outline" onClick={clear}>
              처음으로
            </button>
          </div>
          <p className="helper-text">30초 동안 입력이 없으면 화면을 초기화합니다.</p>
        </div>
      )
    if (lookup)
      return (
        <div className="kiosk-selection">
          <h1>
            {(() => {
              if (lookup.outcome === 'manager_required') return '안내 데스크에 확인해주세요'
              if (lookup.outcome === 'not_found') return '회원을 찾을 수 없습니다'
              return '본인을 선택해주세요'
            })()}
          </h1>
          {lookup.outcome === 'manager_required' && (
            <p className="kiosk-status-note">
              가린 이름으로 구분하기 어렵거나 후보가 많습니다. 관리자의 확인이 필요합니다.
            </p>
          )}
          <div className="kiosk-candidates">
            {lookup.candidates.map((candidate) => (
              <button
                className="candidate-button"
                key={candidate.selectionToken}
                disabled={busy}
                onClick={() => void run(candidate.selectionToken)}
              >
                {candidate.displayName}
                <span>선택</span>
              </button>
            ))}
          </div>
          <div className="kiosk-actions">
            <button className="button button-outline" onClick={clear}>
              다시 입력
            </button>
          </div>
        </div>
      )
    return (
      <>
        <h1>출석 · 회원권 확인</h1>
        <p className="kiosk-instruction">{branch.name} · 휴대폰 번호 뒤 4자리를 입력해주세요.</p>
        <div
          className="digit-slots"
          aria-label={`4자리 중 ${digits.length}자리 입력됨`}
          aria-live="polite"
        >
          {[0, 1, 2, 3].map((index) => (
            <span key={index}>{digits[index] ?? '—'}</span>
          ))}
        </div>
        <div className="keypad">
          {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((digit) => (
            <button
              key={digit}
              disabled={busy || digits.length === 4}
              aria-label={`숫자 ${digit}`}
              onClick={() => {
                setDigits((value) => value + digit)
                setInteraction((value) => value + 1)
              }}
            >
              {digit}
            </button>
          ))}
          <button className="secondary-key keypad-clear" onClick={clear}>
            <RotateCcw size={18} aria-hidden="true" />
            전체 삭제
          </button>
          <button
            disabled={busy || digits.length === 4}
            aria-label="숫자 0"
            onClick={() => {
              setDigits((value) => value + '0')
              setInteraction((value) => value + 1)
            }}
          >
            0
          </button>
          <button
            className="secondary-key keypad-backspace"
            disabled={busy}
            aria-label="마지막 숫자 지우기"
            onClick={() => {
              setDigits((value) => value.slice(0, -1))
              setInteraction((value) => value + 1)
            }}
          >
            <Delete size={22} aria-hidden="true" />
            삭제
          </button>
        </div>
        {(error || attendance.error) && (
          <p className="form-error" role="alert">
            {error || attendance.error}
          </p>
        )}
        <button
          className="button button-primary kiosk-submit"
          disabled={busy || digits.length !== 4}
          onClick={() => void run()}
        >
          {busy ? '확인 중…' : '회원 확인'}
        </button>
        <div className="kiosk-guidance">
          <p className="helper-text">30초 동안 입력이 없으면 화면을 초기화합니다.</p>
          <p className="helper-text">
            회원을 확인한 뒤 출석 저장을 눌러주세요. 저장 확인 후에만 완료됩니다.
          </p>
        </div>
      </>
    )
  }
  return <section aria-label="등록 기기 회원 조회">{content()}</section>
}
