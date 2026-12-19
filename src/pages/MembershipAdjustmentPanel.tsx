import { AdminMutationFeedback } from '../components/AdminMutationFeedback'
import { Button } from '../components/ui/button'
import { Input } from '../components/ui/input'
import { Textarea } from '../components/ui/textarea'
import { useId, useState } from 'react'
import { AdminActionDialog } from '../components/AdminActionDialog'
import type { ManagedMember } from '../domain/memberManagement'
import { addDays, daysUntil } from '../domain/membership'
import { useMemberAdminMutation } from '../hooks/useMemberAdminMutation'
import { handledAdminMutationRejection } from '../hooks/useAdminMutation'
import { MembershipDateRejection } from '../services/membershipDateRejection'
import { saveMembershipAdjustment } from '../services/membershipPurchase'

const TITLE = '마지막 이용일 변경'

function endDateIssue(endDate: string, previousEndDate: string, startDate: string, today: string) {
  try {
    addDays(endDate, 0)
  } catch {
    return '변경할 마지막 이용일을 선택해 주세요.'
  }
  if (endDate < today) return '오늘부터 마지막 이용일을 선택해 주세요.'
  if (endDate < startDate) return '시작일보다 이른 마지막 이용일은 선택할 수 없습니다.'
  if (endDate === previousEndDate) return '변경할 마지막 이용일을 선택해 주세요.'
  return undefined
}

export function MembershipAdjustmentPanel({
  member,
  today,
  onSaved,
  pauseRestriction,
}: {
  member: ManagedMember
  today: string
  onSaved: () => void
  pauseRestriction?: string
}) {
  const [open, setOpen] = useState(false)
  const [input, setInput] = useState({
    endDate: member.membership?.endDate ?? '',
    reason: '',
    confirmed: false,
  })
  const [serverIssue, setServerIssue] = useState('')
  const mutation = useMemberAdminMutation(member, true, true)
  const endDateId = useId()
  const issueId = useId()
  const period = member.membership
  const periodVersion = member.currentPeriodVersion
  if (!period || !periodVersion || period.terms?.type === 'sessions') return null

  const issue = endDateIssue(input.endDate, period.endDate, period.startDate, today)
  const minimum = today > period.startDate ? today : period.startDate
  const valid =
    !issue && !serverIssue && !pauseRestriction && input.confirmed && Boolean(input.reason.trim())
  const changedDays = issue ? 0 : daysUntil(input.endDate, period.endDate)
  const dateError = serverIssue || issue

  function finishSave() {
    setOpen(false)
    onSaved()
  }

  return (
    <>
      <Button
        size="lg"
        variant="outline"
        disabled={!!pauseRestriction}
        onClick={() => setOpen(true)}
      >
        {TITLE}
      </Button>
      <AdminActionDialog
        open={open}
        title={TITLE}
        closeDisabled={mutation.locked || mutation.busy}
        onClose={() => setOpen(false)}
      >
        <form
          className="registration-form"
          aria-label={TITLE}
          onSubmit={(event) => {
            event.preventDefault()
            if (!mutation.locked && !valid) return
            const save = mutation.locked
              ? mutation.submit()
              : mutation.submit((key, csrf, version, signal) =>
                  saveMembershipAdjustment(
                    member.branchId,
                    member.id,
                    {
                      endDate: input.endDate,
                      reason: input.reason,
                      memberVersion: member.version,
                      periodId: period.id,
                      periodVersion,
                    },
                    key,
                    csrf,
                    version,
                    signal,
                  ).catch((error: unknown) => {
                    if (!(error instanceof MembershipDateRejection)) throw error
                    if (!signal.aborted) setServerIssue(error.message)
                    return handledAdminMutationRejection
                  }),
                )
            void save.then((saved) => {
              if (saved) finishSave()
            })
          }}
        >
          <fieldset className="registration-fields" disabled={mutation.locked}>
            <dl className="detail-list admin-dialog-details">
              <div>
                <dt>고정된 시작일</dt>
                <dd>{period.startDate}</dd>
              </div>
              <div>
                <dt>현재 마지막 이용일</dt>
                <dd>{period.endDate}</dd>
              </div>
            </dl>
            <div>
              <label htmlFor={endDateId}>변경 마지막 이용일</label>
              <Input
                id={endDateId}
                type="date"
                min={minimum}
                required
                aria-invalid={!!serverIssue || (!!issue && input.endDate !== period.endDate)}
                aria-describedby={dateError ? issueId : undefined}
                value={input.endDate}
                onChange={(event) => {
                  setServerIssue('')
                  setInput({ ...input, endDate: event.target.value, confirmed: false })
                }}
              />
              {dateError && (
                <p id={issueId} className="form-error" role="status">
                  {dateError}
                </p>
              )}
            </div>
            <label>
              변경 사유
              <Textarea
                required
                maxLength={2000}
                value={input.reason}
                onChange={(event) =>
                  setInput({ ...input, reason: event.target.value, confirmed: false })
                }
              />
            </label>
            {!dateError && (
              <dl className="detail-list admin-dialog-details membership-action-result">
                <div>
                  <dt>변경 후 마지막 이용일</dt>
                  <dd>{input.endDate}</dd>
                </div>
                <div>
                  <dt>변경 일수</dt>
                  <dd>
                    {changedDays > 0 ? `${changedDays}일 연장` : `${Math.abs(changedDays)}일 단축`}
                  </dd>
                </div>
                {input.endDate === period.startDate && (
                  <div>
                    <dt>이용 가능일</dt>
                    <dd>{period.startDate} 하루</dd>
                  </div>
                )}
              </dl>
            )}
            {pauseRestriction && (
              <p className="form-error" role="alert">
                {pauseRestriction}
              </p>
            )}
            <label>
              <input
                type="checkbox"
                required
                checked={input.confirmed}
                onChange={(event) => setInput({ ...input, confirmed: event.target.checked })}
              />
              변경 전후 날짜와 사유를 확인했습니다
            </label>
          </fieldset>
          <AdminMutationFeedback mutation={mutation} open={open} onRefresh={finishSave} />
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
      </AdminActionDialog>
    </>
  )
}
