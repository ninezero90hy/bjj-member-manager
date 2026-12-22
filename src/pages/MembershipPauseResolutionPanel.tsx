import { markRetainedMaintenanceDraft } from '../services/maintenanceStatus'
import { AdminMutationFeedback } from '../components/AdminMutationFeedback'
import { Button } from '../components/ui/button'
import { NoteInput } from '../components/ui/input'
import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { AdminActionDialog } from '../components/AdminActionDialog'
import type { ManagedMember } from '../domain/memberManagement'
import type { MembershipPauseHistory } from '../domain/types'
import { addDays, hasExhaustedMembershipSessions, planPauseResolution } from '../domain/membership'
import { useMemberAdminMutation } from '../hooks/useMemberAdminMutation'
import { saveMembershipPauseResolution } from '../services/membershipPauseResolution'
import { InfoNotice } from '../components/InfoNotice'

/** 휴회별 초안과 저장 상태를 유지하며 취소 또는 조기 복귀의 작업 창을 연결한다. */
export function MembershipPauseResolutionPanel({
  member,
  pause,
  today,
  noticeSlot,
  onSaved,
  open,
  onOpen,
  onClose,
}: {
  member: ManagedMember
  pause: MembershipPauseHistory
  today: string
  noticeSlot: HTMLDivElement | null
  onSaved: () => void
  open: boolean
  onOpen: () => void
  onClose: () => void
}) {
  const [input, setInput] = useState({ reason: '', confirmed: false })
  const draftId = useId()
  const draftEdited = input.reason !== '' || input.confirmed
  useEffect(() => {
    markRetainedMaintenanceDraft(draftId, draftEdited)
    return () => markRetainedMaintenanceDraft(draftId, false)
  }, [draftId, draftEdited])
  const mutation = useMemberAdminMutation(member)
  const opener = useRef<HTMLButtonElement>(null)
  const summary = useRef<HTMLDListElement>(null)
  const focusFrame = useRef<number | undefined>(undefined)
  useEffect(() => () => cancelAnimationFrame(focusFrame.current ?? 0), [])
  useEffect(() => {
    if (open && mutation.busy) summary.current?.focus()
  }, [open, mutation.busy])
  function closeDialog() {
    onClose()
    focusFrame.current = requestAnimationFrame(() => {
      if (opener.current?.isConnected && opener.current.getClientRects().length)
        opener.current.focus()
    })
  }
  function renderNotice(message: string) {
    if (!noticeSlot) return null
    return createPortal(
      <p>
        휴회 {pause.requestedStartDate} ~ {pause.requestedEndDate}: {message}
      </p>,
      noticeSlot,
    )
  }
  const period = member.membership
  if (
    !period ||
    period.id !== pause.periodId ||
    pause.status !== 'registered' ||
    member.currentPeriodVersion === undefined ||
    member.currentPeriodVersion === null
  )
    return null
  if (hasExhaustedMembershipSessions(period))
    return renderNotice('남은 횟수가 없어 취소·복귀할 수 없습니다.')
  if (
    pause.registeredPurchaseCount === undefined ||
    pause.registeredPurchaseCount === null ||
    pause.currentPurchaseCount === undefined ||
    pause.currentPurchaseCount !== pause.registeredPurchaseCount
  )
    return renderNotice(
      '보존 이력이거나 등록 뒤 추가 구매가 있어 변경할 수 없습니다. 휴회가 끝난 뒤 가능한 처리를 다시 확인해 주세요.',
    )
  const action = today < pause.requestedStartDate ? 'cancel' : 'return'
  function resolutionPlan() {
    if (
      !period ||
      pause.registeredPurchaseCount === undefined ||
      pause.currentPurchaseCount === undefined
    )
      return undefined
    try {
      return planPauseResolution(
        period,
        {
          ...pause,
          registeredPurchaseCount: pause.registeredPurchaseCount,
          currentPurchaseCount: pause.currentPurchaseCount,
        },
        today,
        action,
      )
    } catch {
      return undefined
    }
  }
  const plan = resolutionPlan()
  if (!plan)
    return renderNotice(
      '현재 상태에서는 취소·복귀할 수 없습니다. 휴회가 끝난 뒤 가능한 처리를 다시 확인해 주세요.',
    )
  const isEarlyReturn = action === 'return'
  const label = isEarlyReturn ? '휴회 조기 복귀' : '휴회 취소'
  const requestedPeriod = `${pause.requestedStartDate} ~ ${pause.requestedEndDate}`
  return (
    <>
      <Button
        size="sm"
        ref={opener}
        className="membership-resolution-trigger"
        type="button"
        variant="outline"
        aria-label={`${label} ${requestedPeriod}`}
        onClick={() => {
          cancelAnimationFrame(focusFrame.current ?? 0)
          onOpen()
        }}
      >
        {label}
      </Button>
      {open && (
        <AdminActionDialog
          open
          title={label}
          closeDisabled={mutation.locked || mutation.busy}
          onClose={closeDialog}
        >
          <section aria-label={`${label} ${pause.requestedStartDate}`}>
            <dl
              className="detail-list admin-dialog-details"
              ref={summary}
              tabIndex={mutation.locked || mutation.busy ? 0 : undefined}
            >
              <div>
                <dt>신청 기간</dt>
                <dd>{requestedPeriod}</dd>
              </div>
              {isEarlyReturn && (
                <div>
                  <dt>실제 휴회 기간</dt>
                  <dd>
                    {plan.actualStartDate && plan.actualEndDate
                      ? `${plan.actualStartDate} ~ ${plan.actualEndDate}`
                      : '없음'}
                  </dd>
                </div>
              )}
              <div>
                <dt>회수 일수</dt>
                <dd>{plan.recoveredDays}일</dd>
              </div>
              <div>
                <dt>변경 전 마지막 이용일</dt>
                <dd>{plan.beforeEndDate}</dd>
              </div>
              <div>
                <dt>변경 후 마지막 이용일</dt>
                <dd>{plan.afterEndDate}</dd>
              </div>
            </dl>
            {pause.scheduledChanges?.map((schedule) => {
              const shifted = schedule.beforeStartDate !== schedule.afterStartDate
              const startDate = shifted
                ? addDays(schedule.afterStartDate, -plan.recoveredDays)
                : schedule.afterStartDate
              return (
                <InfoNotice key={schedule.id}>
                  {schedule.productName ?? '회원권'} · {schedule.afterStartDate} ~{' '}
                  {schedule.afterEndDate}
                  {' → '}
                  {startDate} ~ {addDays(schedule.afterEndDate, -plan.recoveredDays)}
                </InfoNotice>
              )
            })}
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
                if (
                  !input.confirmed ||
                  !period ||
                  member.currentPeriodVersion === undefined ||
                  member.currentPeriodVersion === null
                )
                  return
                const resolution = {
                  memberVersion: member.version,
                  periodId: period.id,
                  periodVersion: member.currentPeriodVersion,
                  expectedToday: today,
                  reason: input.reason,
                }
                void mutation
                  .submit((key, csrf, version, signal) =>
                    saveMembershipPauseResolution(
                      member.branchId,
                      member.id,
                      pause.id,
                      action,
                      resolution,
                      key,
                      csrf,
                      version,
                      signal,
                    ),
                  )
                  .then((saved) => {
                    if (saved) onSaved()
                  })
              }}
            >
              <fieldset className="registration-fields" disabled={mutation.locked}>
                <label className="form-field-wide">
                  취소·복귀 사유(선택)
                  <NoteInput
                    maxLength={2000}
                    value={input.reason}
                    onChange={(event) =>
                      setInput({ ...input, reason: event.target.value, confirmed: false })
                    }
                  />
                </label>
                {isEarlyReturn && (
                  <InfoNotice>
                    오늘({today}, 한국 시간) 복귀 · 어제까지 휴회 유지, 오늘부터 미사용 일수 회수
                  </InfoNotice>
                )}
                <label>
                  <input
                    type="checkbox"
                    required
                    checked={input.confirmed}
                    onChange={(event) => setInput({ ...input, confirmed: event.target.checked })}
                  />
                  {isEarlyReturn
                    ? '회수 일수·실제 휴회·변경 전후 날짜를 확인했습니다'
                    : '신청 기간·회수 일수·변경 전후 날짜를 확인했습니다'}
                </label>
              </fieldset>
              <AdminMutationFeedback
                mutation={mutation}
                open={open}
                onRefresh={() => {
                  closeDialog()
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
                  {isEarlyReturn ? '취소' : '닫기'}
                </Button>
                <Button
                  size="lg"
                  variant="default"
                  type="submit"
                  disabled={
                    mutation.busy ||
                    mutation.refreshRequired ||
                    (!mutation.locked && !input.confirmed)
                  }
                >
                  {mutation.locked ? '같은 요청 다시 확인' : '저장'}
                </Button>
              </div>
            </form>
          </section>
        </AdminActionDialog>
      )}
    </>
  )
}
