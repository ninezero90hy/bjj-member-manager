import { RequiredReasonField } from '../components/ui/required-reason-field'
import { AdminMutationFeedback } from '../components/AdminMutationFeedback'
import { useId, useState } from 'react'
import { AdminActionDialog } from '../components/AdminActionDialog'
import { Button } from '../components/ui/button'
import { Input } from '../components/ui/input'
import type { ManagedMember } from '../domain/memberManagement'
import {
  isValidRemainingSessionCount,
  MAX_SESSION_ADJUSTMENT_REASON,
} from '../domain/membershipSessionAdjustment'
import { useMemberAdminMutation } from '../hooks/useMemberAdminMutation'
import { saveMembershipSessionAdjustment } from '../services/membershipSessionAdjustment'
import { InfoNotice } from '../components/InfoNotice'

/** 횟수권의 잔여 변경은 현재 약정과 사유를 확인하는 전용 처리로 연다. */
export function MembershipSessionAdjustmentPanel({
  member,
  onSaved,
  pauseRestriction,
}: {
  member: ManagedMember
  onSaved: () => void
  pauseRestriction?: string
}) {
  const terms = member.membership?.terms
  const [open, setOpen] = useState(false)
  const [remaining, setRemaining] = useState(
    terms?.type === 'sessions' ? String(terms.remainingSessions) : '',
  )
  const [reason, setReason] = useState('')
  const [formatError, setFormatError] = useState(false)
  const errorId = useId()
  const remainingId = useId()
  const mutation = useMemberAdminMutation(member, true, 'sessions')
  const periodId = member.membership?.id
  const periodVersion = member.currentPeriodVersion
  if (
    terms?.type !== 'sessions' ||
    member.withdrawnAt ||
    member.membership?.sessionsEndedOn ||
    !periodId ||
    !periodVersion
  )
    return null
  const remainingSessions = Number(remaining)
  function remainingError(): string | undefined {
    if (formatError) return '0, 1, 2처럼 숫자만 입력해 주세요.'
    if (remaining === '') return '변경할 남은 횟수를 입력해 주세요.'
    if (!isValidRemainingSessionCount(remainingSessions))
      return '입력할 수 있는 최대 횟수를 넘었어요.'
    if (member.status === 'upcoming' && remainingSessions === 0)
      return '이용기간이 시작된 뒤에 남은 횟수를 0회로 변경할 수 있습니다.'
    return undefined
  }
  const error = remainingError()
  const valid = !error && !pauseRestriction && !!reason.trim()
  const title = '남은 횟수 변경'
  function closeDialog() {
    setOpen(false)
    if (mutation.refreshRequired) onSaved()
  }
  return (
    <>
      <Button
        size="lg"
        variant="outline"
        disabled={!!pauseRestriction}
        onClick={() => {
          mutation.resetSettled()
          setRemaining(String(terms.remainingSessions))
          setReason('')
          setFormatError(false)
          setOpen(true)
        }}
      >
        {title}
      </Button>
      <AdminActionDialog
        open={open}
        title={title}
        closeDisabled={mutation.locked || mutation.busy}
        saveUnconfirmed={mutation.saveUnconfirmed}
        onClose={closeDialog}
      >
        <section aria-label={title}>
          <form
            className="registration-form"
            onSubmit={(event) => {
              event.preventDefault()
              if (!mutation.locked && !valid) return
              const save = mutation.locked
                ? mutation.submit()
                : mutation.submit((key, csrf, version, signal) =>
                    saveMembershipSessionAdjustment(
                      member.branchId,
                      member.id,
                      {
                        memberVersion: member.version,
                        periodId,
                        periodVersion,
                        remainingSessions,
                        reason,
                      },
                      key,
                      csrf,
                      version,
                      signal,
                    ),
                  )
              void save.then((saved) => {
                if (!saved) return
                setOpen(false)
                onSaved()
              })
            }}
          >
            <fieldset className="registration-fields" disabled={mutation.locked}>
              <div>
                <label htmlFor={remainingId}>변경할 남은 횟수</label>
                <Input
                  id={remainingId}
                  type="text"
                  inputMode="numeric"
                  required
                  aria-invalid={!!error}
                  aria-describedby={errorId}
                  value={remaining}
                  onChange={(event) => {
                    const value = event.target.value
                    if (!/^\d*$/.test(value)) {
                      setFormatError(true)
                      return
                    }
                    setRemaining(value)
                    setFormatError(false)
                  }}
                />
                {error ? (
                  <span id={errorId} className="form-error">
                    {error}
                  </span>
                ) : (
                  <InfoNotice id={errorId}>0회로 변경하면 횟수권 이용이 종료됩니다.</InfoNotice>
                )}
              </div>
              {open && (
                <RequiredReasonField
                  label="변경 사유"
                  value={reason}
                  maxLength={MAX_SESSION_ADJUSTMENT_REASON}
                  onChange={setReason}
                />
              )}
            </fieldset>
            <AdminMutationFeedback
              mutation={mutation}
              open={open}
              onRefresh={() => {
                setOpen(false)
                onSaved()
              }}
            />
            <div className="toolbar admin-action-footer">
              <Button
                size="lg"
                type="button"
                variant="outline"
                disabled={mutation.locked || mutation.busy}
                onClick={closeDialog}
              >
                취소
              </Button>
              <Button
                size="lg"
                type="submit"
                disabled={mutation.busy || mutation.refreshRequired || (!mutation.locked && !valid)}
              >
                {mutation.locked ? '저장 결과 확인' : '저장'}
              </Button>
            </div>
          </form>
        </section>
      </AdminActionDialog>
    </>
  )
}
