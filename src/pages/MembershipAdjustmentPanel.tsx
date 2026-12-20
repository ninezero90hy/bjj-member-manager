import { AdminMutationFeedback } from '../components/AdminMutationFeedback'
import { Button } from '../components/ui/button'
import { Input } from '../components/ui/input'
import { Textarea } from '../components/ui/textarea'
import { SelectControl } from '../components/SelectControl'
import { useId, useState } from 'react'
import { AdminActionDialog } from '../components/AdminActionDialog'
import type { ManagedMember } from '../domain/memberManagement'
import { addDays, calculateMembershipEndDate, daysUntil } from '../domain/membership'
import { useMemberAdminMutation } from '../hooks/useMemberAdminMutation'
import { handledAdminMutationRejection } from '../hooks/useAdminMutation'
import { MembershipDateRejection } from '../services/membershipDateRejection'
import { saveMembershipAdjustment } from '../services/membershipPurchase'

const TITLE = '이용기간 변경'

function endDateIssue(
  endDate: string,
  startDate: string,
  minimum: string,
  maximum: string | undefined,
) {
  try {
    addDays(startDate, 0)
    addDays(endDate, 0)
  } catch {
    return '변경할 마지막 이용일을 선택해 주세요.'
  }
  if (endDate < minimum) return `마지막 이용일은 ${minimum} 이상으로 선택해 주세요.`
  if (maximum && endDate > maximum) return `다음 회원권과 겹칩니다. ${maximum}까지 선택해 주세요.`
  return undefined
}

function describeChangedDays(days: number) {
  if (days > 0) return `${days}일 연장`
  if (days < 0) return `${Math.abs(days)}일 단축`
  return '이용일수 유지'
}

/** 선택한 이용권의 변경 전후 날짜를 확인하고 적격한 일정만 저장한다. */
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
  const period = member.membership
  const options =
    period?.schedules?.filter(
      (schedule) =>
        schedule.endDate >= today && (schedule.startDate <= today || schedule.isAdvance),
    ) ?? []
  const initial = options[0] ?? period
  const [input, setInput] = useState({
    scheduleId: options[0]?.id ?? '',
    startDate: initial?.startDate ?? '',
    endDate: initial?.endDate ?? '',
    reason: '',
    confirmed: false,
  })
  const [serverIssue, setServerIssue] = useState('')
  const mutation = useMemberAdminMutation(member, true, true)
  const endDateId = useId()
  const issueId = useId()
  const periodVersion = member.currentPeriodVersion
  const picked = options.find((schedule) => schedule.id === input.scheduleId)
  const target = picked ?? period
  if (!period || !target || !periodVersion || (!picked && period.startDate > today)) return null

  const pending = !!picked?.isAdvance && target.startDate > today
  const sessions = period.terms?.type === 'sessions'
  const next = options.find((schedule) => schedule.startDate > target.startDate)
  const earlierLimit = pending ? (picked?.protectedEndDate ?? target.endDate) : target.startDate
  function calculateMinimum() {
    if (!pending || input.startDate === target?.startDate || !picked?.durationMonths)
      return earlierLimit
    try {
      return calculateMembershipEndDate(input.startDate, picked.durationMonths)
    } catch {
      return earlierLimit
    }
  }
  const minimum =
    [calculateMinimum(), today, input.startDate, sessions ? target.endDate : ''].sort().at(-1) ??
    today
  const maximum = next ? addDays(next.startDate, -1) : undefined
  const overlapsOther = options.some(
    (schedule) =>
      schedule.id !== picked?.id &&
      schedule.startDate <= input.endDate &&
      input.startDate <= schedule.endDate,
  )
  const issue =
    endDateIssue(input.endDate, input.startDate, minimum, maximum) ??
    (overlapsOther ? '변경할 이용기간이 다른 회원권과 겹칩니다.' : undefined)
  const unchanged = input.endDate === target.endDate && input.startDate === target.startDate
  const valid =
    !issue &&
    !unchanged &&
    !serverIssue &&
    !pauseRestriction &&
    input.confirmed &&
    Boolean(input.reason.trim())
  const changedDays = issue
    ? 0
    : daysUntil(input.endDate, input.startDate) - daysUntil(target.endDate, target.startDate)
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
                      ...(picked ? { scheduleId: picked.id } : {}),
                      ...(pending ? { startDate: input.startDate } : {}),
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
            {options.length <= 1 && (
              <dl className="detail-list admin-dialog-details">
                <div>
                  <dt>변경할 회원권</dt>
                  <dd>{target.productName ?? '현재 이용권'}</dd>
                </div>
              </dl>
            )}
            {options.length > 1 && (
              <label>
                변경할 회원권
                <SelectControl
                  value={input.scheduleId}
                  onChange={(event) => {
                    const nextSchedule = options.find(
                      (schedule) => schedule.id === event.target.value,
                    )
                    if (!nextSchedule) return
                    setServerIssue('')
                    setInput({
                      ...input,
                      scheduleId: nextSchedule.id,
                      startDate: nextSchedule.startDate,
                      endDate: nextSchedule.endDate,
                      confirmed: false,
                    })
                  }}
                >
                  {options.map((option) => (
                    <option key={option.id} value={option.id}>
                      {option.productName ?? '회원권'} · {option.startDate} ~ {option.endDate} ·{' '}
                      {option.startDate > today ? '시작 전' : '이용 중'}
                    </option>
                  ))}
                </SelectControl>
              </label>
            )}
            <dl className="detail-list admin-dialog-details">
              <div>
                <dt>변경 전 이용기간</dt>
                <dd>
                  {target.startDate} ~ {target.endDate}
                </dd>
              </div>
            </dl>
            <label>
              시작일
              <Input
                type="date"
                value={input.startDate}
                readOnly={!pending}
                min={pending ? today : undefined}
                onChange={(event) => {
                  const startDate = event.target.value
                  let endDate = target.endDate
                  if (picked?.durationMonths && startDate && startDate !== target.startDate) {
                    try {
                      endDate = calculateMembershipEndDate(startDate, picked.durationMonths)
                    } catch {
                      endDate = ''
                    }
                  }
                  setServerIssue('')
                  setInput({ ...input, startDate, endDate, confirmed: false })
                }}
              />
            </label>
            <div>
              <label htmlFor={endDateId}>새 마지막 이용일</label>
              <Input
                id={endDateId}
                type="date"
                min={minimum}
                max={maximum}
                required
                aria-invalid={!!serverIssue || (!!issue && input.endDate !== target.endDate)}
                aria-describedby={dateError ? issueId : undefined}
                value={input.endDate}
                onChange={(event) => {
                  setServerIssue('')
                  setInput({ ...input, endDate: event.target.value, confirmed: false })
                }}
              />
              {picked && (
                <p className="field-hint">
                  선택 가능 날짜 {minimum}
                  {maximum ? ` ~ ${maximum}` : '부터'}
                </p>
              )}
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
                  <dt>변경 후 이용기간</dt>
                  <dd>
                    {input.startDate} ~ {input.endDate}
                  </dd>
                </div>
                <div>
                  <dt>변경 일수</dt>
                  <dd>{describeChangedDays(changedDays)}</dd>
                </div>
                {input.endDate === input.startDate && (
                  <div>
                    <dt>이용 가능일</dt>
                    <dd>{input.startDate} 하루</dd>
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
