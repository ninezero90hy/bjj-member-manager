import { formatKoreanTime } from '../domain/dateTime'
import { attendanceTimeInput, attendanceCorrectionInstant } from '../domain/adminAttendance'
import { useState } from 'react'
import type { AttendanceEntry, AttendanceReceipt } from '../domain/adminAttendance'
import { useAdminMutation } from '../hooks/useAdminMutation'
import { saveAdminAttendance } from '../services/adminAttendance'

/** 불명확한 요청은 입력과 키를 잠그고 최초 저장 결과 확인을 현재 출석 승인과 구분한다. */
export function AdminAttendanceMutation({
  branchId,
  memberId,
  entry,
  onSaved,
}: {
  branchId: string
  memberId: string
  entry?: AttendanceEntry
  onSaved: () => void
}) {
  const [opened, setOpened] = useState(false)
  const [reason, setReason] = useState('')
  const [time, setTime] = useState(entry ? attendanceTimeInput(entry.checkedInAt) : '')
  const [receipt, setReceipt] = useState<AttendanceReceipt>()
  const mutation = useAdminMutation()
  if (!opened)
    return (
      <button type="button" className="button button-outline" onClick={() => setOpened(true)}>
        {entry ? '출석 시각 정정' : '관리자 수동 출석'}
      </button>
    )
  function resultMessage() {
    if (!receipt) return null
    if (receipt.replayed)
      return (
        <p role="status">
          과거 저장 결과를 확인했습니다. 현재 이용 가능 승인이 아닙니다. 기록 ID:{' '}
          {receipt.attendanceId}
        </p>
      )
    if (receipt.outcome === 'already_checked_in')
      return (
        <p role="status">
          이미 출석했습니다. 최초 출석 시각: {formatKoreanTime(receipt.checkedInAt)}
        </p>
      )
    return (
      <p role="status">
        {receipt.outcome === 'corrected' ? '출석 시각을 정정했습니다.' : '출석을 저장했습니다.'}
      </p>
    )
  }
  return (
    <section className="panel" aria-label={entry ? '출석 시각 정정' : '관리자 수동 출석'}>
      <h3>{entry ? '출석 시각 정정' : '관리자 수동 출석'}</h3>
      <p>
        {entry
          ? `${entry.attendanceDate} · 출석일·회원은 유지하고 시각만 정정합니다.`
          : '오늘(한국 시간) 출석을 기록합니다. 이용 제한 회원은 출석할 수 없습니다.'}
      </p>
      <form
        className="registration-form"
        onSubmit={(event) => {
          event.preventDefault()
          if (mutation.locked) {
            void mutation.submit().then((saved) => {
              if (saved) onSaved()
            })
            return
          }
          if (!reason.trim()) return
          const input = entry
            ? {
                version: entry.version,
                checkedInAt: attendanceCorrectionInstant(entry.attendanceDate, time),
                reason,
              }
            : { reason }
          void mutation
            .submit(async (key, csrf, version, signal) => {
              const confirmed = await saveAdminAttendance(
                branchId,
                memberId,
                input,
                entry?.id ?? null,
                key,
                csrf,
                version,
                signal,
              )
              if (!signal.aborted) setReceipt(confirmed)
            })
            .then((saved) => {
              if (saved) onSaved()
            })
        }}
      >
        <fieldset disabled={mutation.locked || Boolean(receipt)} className="registration-fields">
          {entry && (
            <label>
              정정할 한국 시각
              <input
                type="time"
                step="1"
                required
                value={time}
                onChange={(event) => setTime(event.target.value)}
              />
            </label>
          )}
          <label>
            {entry ? '출석 정정 사유' : '수동 출석 사유'}
            <textarea
              required
              maxLength={2000}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            />
          </label>
        </fieldset>
        {mutation.error && (
          <p className="form-error" role="alert">
            {mutation.error}
          </p>
        )}
        {resultMessage()}
        <div className="form-actions">
          <button
            type="submit"
            className="button button-primary"
            disabled={mutation.busy || Boolean(receipt) || (!mutation.locked && !reason.trim())}
          >
            {mutation.locked ? '같은 출석 요청 다시 확인' : '출석 확정 저장'}
          </button>
          {receipt && (
            <button
              type="button"
              className="button button-outline"
              onClick={() => {
                setReceipt(undefined)
                setReason('')
                setOpened(false)
              }}
            >
              새 출석 요청 준비
            </button>
          )}
        </div>
      </form>
    </section>
  )
}
