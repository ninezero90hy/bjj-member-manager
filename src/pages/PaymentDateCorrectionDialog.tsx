import { useId, useState } from 'react'
import { AdminActionDialog } from '../components/AdminActionDialog'
import { AdminMutationFeedback } from '../components/AdminMutationFeedback'
import { Button } from '../components/ui/button'
import { Input } from '../components/ui/input'
import { RequiredReasonField } from '../components/ui/required-reason-field'
import type { ManagedMember } from '../domain/memberManagement'
import { PAYMENT_REFUND_DATE_MESSAGE } from '../domain/paymentDate'
import type { PaymentHistory } from '../domain/types'
import { handledAdminMutationRejection, useAdminMutation } from '../hooks/useAdminMutation'
import { AdminAuthError } from '../services/adminAuth'
import { savePaymentDate } from '../services/paymentDate'

export function PaymentDateCorrectionDialog({
  member,
  payment,
  today,
  onClose,
  onSaved,
}: {
  member: ManagedMember
  payment: PaymentHistory
  today: string
  onClose: () => void
  onSaved: () => void
}) {
  const [date, setDate] = useState(payment.actualPaidDate ?? '')
  const [reason, setReason] = useState('')
  const [dateError, setDateError] = useState('')
  const [conflicted, setConflicted] = useState(false)
  const mutation = useAdminMutation()
  const errorId = useId()
  const sequence = payment.dateChanges?.[0]?.sequence ?? 0
  const canSubmit = date && date <= today && date !== payment.actualPaidDate && !!reason.trim()

  function submit() {
    if (mutation.locked) {
      void mutation.submit().then((saved) => {
        if (saved) onSaved()
      })
      return
    }
    if (!canSubmit || conflicted) return
    void mutation
      .submit(async (key, csrf, version, signal) => {
        try {
          await savePaymentDate(
            member.branchId,
            member.id,
            payment.id,
            { date, reason, sequence },
            key,
            csrf,
            version,
            signal,
          )
        } catch (error) {
          if (error instanceof AdminAuthError && error.code === 'PAYMENT_AFTER_REFUND') {
            setDateError(PAYMENT_REFUND_DATE_MESSAGE)
            return handledAdminMutationRejection
          }
          if (error instanceof AdminAuthError && error.status === 409) {
            setConflicted(true)
            return handledAdminMutationRejection
          }
          throw error
        }
      })
      .then((saved) => {
        if (saved) onSaved()
      })
  }

  function closeDialog() {
    if (conflicted) {
      onSaved()
      return
    }
    onClose()
  }

  return (
    <AdminActionDialog
      open
      title="결제일 정정"
      onClose={closeDialog}
      closeDisabled={mutation.locked}
      saveUnconfirmed={mutation.saveUnconfirmed}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault()
          submit()
        }}
      >
        <fieldset className="registration-fields" disabled={mutation.locked || conflicted}>
          <dl className="detail-list admin-dialog-details">
            <div>
              <dt>현재 실제 결제일</dt>
              <dd>{payment.actualPaidDate ?? '미확인'}</dd>
            </div>
          </dl>
          <div className="form-field-wide">
            <label>
              새 실제 결제일
              <Input
                type="date"
                required
                max={today}
                value={date}
                aria-invalid={!!dateError}
                aria-describedby={dateError ? errorId : undefined}
                onChange={(event) => {
                  setDate(event.target.value)
                  setDateError('')
                }}
              />
            </label>
            {dateError && (
              <p id={errorId} className="form-error" role="alert">
                {dateError}
              </p>
            )}
          </div>
          <RequiredReasonField label="정정 사유" value={reason} onChange={setReason} />
        </fieldset>
        {conflicted && (
          <p role="alert" className="form-error">
            다른 변경이 반영됐습니다. 최신 결제 이력을 다시 확인해주세요.
          </p>
        )}
        <AdminMutationFeedback mutation={mutation} onRefresh={onSaved} />
        <div className="admin-action-footer">
          <Button type="button" variant="outline" disabled={mutation.locked} onClick={closeDialog}>
            취소
          </Button>
          {conflicted && (
            <Button type="button" onClick={onSaved}>
              결제 이력 다시 조회
            </Button>
          )}
          {!conflicted && (
            <Button type="submit" disabled={mutation.busy || (!mutation.locked && !canSubmit)}>
              {mutation.locked ? '결과 다시 확인' : '저장'}
            </Button>
          )}
        </div>
      </form>
    </AdminActionDialog>
  )
}
