import { RequiredReasonField } from '../components/ui/required-reason-field'
import { AdminMutationFeedback } from '../components/AdminMutationFeedback'
import { Button } from '../components/ui/button'
import { Input } from '../components/ui/input'
import { AdminActionDialog } from '../components/AdminActionDialog'
import {
  ATTENDANCE_MEMBER_WITHDRAWN,
  ATTENDANCE_MEMBERSHIP_REFUNDED,
  REFUNDED_ATTENDANCE_CORRECTION_MESSAGE,
  attendanceTimeInput,
  attendanceCorrectionInstant,
} from '../domain/adminAttendance'
import { formatKoreanTime } from '../domain/dateTime'
import { useState } from 'react'
import type { AttendanceEntry, AttendanceReceipt } from '../domain/adminAttendance'
import { useAttendanceAdminMutation } from '../hooks/useAttendanceAdminMutation'
import { AdminAuthError } from '../services/adminAuth'
import { handledAdminMutationRejection } from '../hooks/useAdminMutation'
import { AdminSaveConflictDialog } from '../components/AdminSaveConflictDialog'
import { saveAdminAttendance } from '../services/adminAttendance'

/** 불명확한 요청은 입력과 키를 잠그고 최초 저장 결과 확인을 현재 출석 승인과 구분한다. */
export function AdminAttendanceMutation({
  branchId,
  memberId,
  entry,
  onSaved,
  onClose,
  onWithdrawn,
}: {
  branchId: string
  memberId: string
  entry: AttendanceEntry
  onSaved: () => void
  onClose: () => void
  onWithdrawn: () => void
}) {
  const [reason, setReason] = useState('')
  const [time, setTime] = useState(attendanceTimeInput(entry.checkedInAt))
  const [withdrawn, setWithdrawn] = useState(false)
  const [refunded, setRefunded] = useState(false)
  const [receipt, setReceipt] = useState<AttendanceReceipt>()
  const mutation = useAttendanceAdminMutation(branchId, memberId, entry)
  function closeDialog() {
    onClose()
    if (mutation.refreshRequired || refunded) onSaved()
  }
  function resultMessage() {
    if (!receipt) return null
    if (receipt.replayed)
      return (
        <p role="status">
          과거 저장 결과를 확인했습니다. 현재 이용 가능 승인이 아닙니다. 기록 ID:{' '}
          {receipt.attendanceId}
        </p>
      )
    return <p role="status">출석 시각을 정정했습니다.</p>
  }
  return (
    <AdminActionDialog
      open
      title="출석 시각 정정"
      description="출석일·회원은 유지하고 시각만 정정합니다."
      closeDisabled={mutation.busy || mutation.locked}
      saveUnconfirmed={mutation.saveUnconfirmed}
      onClose={closeDialog}
    >
      <dl className="detail-list admin-dialog-details">
        <div>
          <dt>출석일</dt>
          <dd>
            <time dateTime={entry.attendanceDate}>{entry.attendanceDate}</time>
          </dd>
        </div>
        <div>
          <dt>현재 출석 시각</dt>
          <dd>
            <time dateTime={entry.checkedInAt}>{formatKoreanTime(entry.checkedInAt)}</time>
          </dd>
        </div>
      </dl>
      <form
        className="registration-form"
        onSubmit={(event) => {
          event.preventDefault()
          if (mutation.locked || refunded) return
          if (!reason.trim()) return
          const input = {
            version: entry.version,
            checkedInAt: attendanceCorrectionInstant(entry.attendanceDate, time),
            reason,
          }
          void mutation
            .submit(async (key, csrf, version, signal) => {
              try {
                const confirmed = await saveAdminAttendance(
                  branchId,
                  memberId,
                  input,
                  entry.id,
                  key,
                  csrf,
                  version,
                  signal,
                )
                if (!signal.aborted) setReceipt(confirmed)
              } catch (error: unknown) {
                if (
                  !signal.aborted &&
                  error instanceof AdminAuthError &&
                  error.code === ATTENDANCE_MEMBERSHIP_REFUNDED &&
                  error.status === 409
                ) {
                  setRefunded(true)
                  return handledAdminMutationRejection
                }
                if (
                  !signal.aborted &&
                  error instanceof AdminAuthError &&
                  error.code === ATTENDANCE_MEMBER_WITHDRAWN &&
                  (error.status === 404 || error.status === 409)
                ) {
                  setWithdrawn(true)
                  return handledAdminMutationRejection
                }
                throw error
              }
            })
            .then((saved) => {
              if (saved) onSaved()
            })
        }}
      >
        <fieldset
          disabled={mutation.locked || Boolean(receipt) || refunded}
          className="registration-fields"
        >
          <label>
            정정할 한국 시각
            <Input
              type="time"
              step="1"
              required
              value={time}
              onChange={(event) => setTime(event.target.value)}
            />
          </label>
          <RequiredReasonField label="출석 정정 사유" value={reason} onChange={setReason} />
        </fieldset>
        <AdminMutationFeedback
          mutation={mutation}
          onRetrySaved={onSaved}
          onRefresh={() => {
            onClose()
            onSaved()
          }}
        />
        {refunded && <p role="alert">{REFUNDED_ATTENDANCE_CORRECTION_MESSAGE}</p>}
        {withdrawn && <AdminSaveConflictDialog conflict="withdrawn" onConfirm={onWithdrawn} />}
        {resultMessage()}
        <div className="admin-action-footer">
          {!receipt && (
            <Button
              size="lg"
              type="button"
              variant="outline"
              disabled={mutation.busy || mutation.locked}
              onClick={closeDialog}
            >
              취소
            </Button>
          )}
          <Button
            size="lg"
            type="submit"
            variant="default"
            disabled={
              mutation.busy ||
              mutation.refreshRequired ||
              refunded ||
              Boolean(receipt) ||
              mutation.locked ||
              !reason.trim()
            }
          >
            저장
          </Button>
          {receipt && (
            <Button
              size="lg"
              type="button"
              variant="outline"
              onClick={() => {
                onClose()
              }}
            >
              닫기
            </Button>
          )}
        </div>
      </form>
    </AdminActionDialog>
  )
}
