import { AdminMutationFeedback } from '../components/AdminMutationFeedback'
import { useState } from 'react'
import { AdminActionDialog } from '../components/AdminActionDialog'
import { MemberDialogDescription } from '../components/shared'
import { Button } from '../components/ui/button'
import { Input } from '../components/ui/input'
import { Textarea } from '../components/ui/textarea'
import type { ManagedMember } from '../domain/memberManagement'
import {
  isValidRemainingSessionCount,
  MAX_SESSION_ADJUSTMENT_REASON,
} from '../domain/membershipSessionAdjustment'
import { useMemberAdminMutation } from '../hooks/useMemberAdminMutation'
import { saveMembershipSessionAdjustment } from '../services/membershipCompensation'

/** 횟수권의 잔여 변경은 현재 약정과 사유를 확인하는 전용 처리로 연다. */
export function MembershipSessionAdjustmentPanel({
  member,
  onSaved,
}: {
  member: ManagedMember
  onSaved: () => void
}) {
  const terms = member.membership?.terms
  const [open, setOpen] = useState(false)
  const [remaining, setRemaining] = useState(
    terms?.type === 'sessions' ? String(terms.remainingSessions) : '',
  )
  const [reason, setReason] = useState('')
  const mutation = useMemberAdminMutation(member)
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
  const valid =
    remaining !== '' && isValidRemainingSessionCount(remainingSessions) && !!reason.trim()
  const title = '남은 횟수 변경'
  return (
    <>
      <Button size="lg" variant="outline" onClick={() => setOpen(true)}>
        {title}
      </Button>
      <AdminActionDialog
        open={open}
        title={title}
        description={<MemberDialogDescription name={member.name} phone={member.phone} />}
        closeDisabled={mutation.locked || mutation.busy}
        onClose={() => setOpen(false)}
      >
        <section aria-label={title}>
          <p>현재 남은 횟수 {terms.remainingSessions}회</p>
          <p>0 이상의 안전한 정수를 최종 남은 횟수로 입력해주세요.</p>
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
              <label>
                변경할 남은 횟수
                <Input
                  type="number"
                  required
                  min={0}
                  max={Number.MAX_SAFE_INTEGER}
                  step={1}
                  value={remaining}
                  onChange={(event) => setRemaining(event.target.value)}
                />
              </label>
              <label className="form-field-wide">
                변경 사유
                <Textarea
                  required
                  maxLength={MAX_SESSION_ADJUSTMENT_REASON}
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                />
              </label>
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
                onClick={() => setOpen(false)}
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
