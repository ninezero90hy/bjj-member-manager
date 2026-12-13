import { AdminMutationFeedback } from '../components/AdminMutationFeedback'
import { Button } from '../components/ui/button'
import { Textarea } from '../components/ui/textarea'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { AdminActionDialog } from '../components/AdminActionDialog'
import { MemberDialogDescription } from '../components/shared'
import type { ManagedMember } from '../domain/memberManagement'
import type { MembershipPauseHistory } from '../domain/types'
import { hasExhaustedMembershipSessions, planPauseResolution } from '../domain/membership'
import { useMemberAdminMutation } from '../hooks/useMemberAdminMutation'
import { saveMembershipPauseResolution } from '../services/membershipPauseResolution'

/** 휴회별 초안과 저장 상태를 유지하며 취소 또는 조기 복귀의 작업 창을 연결한다. */
export function MembershipPauseResolutionPanel({
  member,
  pause,
  today,
  returnSlot,
  onSaved,
  open,
  onOpen,
  onClose,
}: {
  member: ManagedMember
  pause: MembershipPauseHistory
  today: string
  returnSlot: HTMLDivElement | null
  onSaved: () => void
  open: boolean
  onOpen: () => void
  onClose: () => void
}) {
  const [input, setInput] = useState({ reason: '', confirmed: false })
  const mutation = useMemberAdminMutation(member)
  const opener = useRef<HTMLButtonElement>(null)
  const focusFrame = useRef<number | undefined>(undefined)
  useEffect(() => () => cancelAnimationFrame(focusFrame.current ?? 0), [])
  function closeDialog() {
    onClose()
    focusFrame.current = requestAnimationFrame(() => {
      if (opener.current?.isConnected && opener.current.getClientRects().length)
        opener.current.focus()
    })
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
    return (
      <p>
        휴회 {pause.requestedStartDate} ~ {pause.requestedEndDate}: 남은 횟수가 없어 취소·복귀할 수
        없습니다.
      </p>
    )
  if (
    pause.registeredPurchaseCount === undefined ||
    pause.registeredPurchaseCount === null ||
    pause.currentPurchaseCount === undefined ||
    pause.currentPurchaseCount !== pause.registeredPurchaseCount
  )
    return (
      <p>
        휴회 {pause.requestedStartDate} ~ {pause.requestedEndDate}: 보존 이력이거나 등록 뒤 추가
        구매가 있어 변경할 수 없습니다. 필요한 보상·오류는 직접 기간 조정으로 처리해주세요.
      </p>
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
    return (
      <p>
        휴회 {pause.requestedStartDate} ~ {pause.requestedEndDate}: 현재 상태에서는 취소·복귀할 수
        없습니다. 필요한 보상·오류는 직접 기간 조정으로 처리해주세요.
      </p>
    )
  const isEarlyReturn = action === 'return'
  const label = isEarlyReturn ? '휴회 조기 복귀' : '휴회 취소'
  const requestedPeriod = `${pause.requestedStartDate} ~ ${pause.requestedEndDate}`
  const trigger = (
    <Button
      size="lg"
      ref={opener}
      className={isEarlyReturn ? 'tw:px-4' : 'membership-resolution-trigger'}
      type="button"
      variant="outline"
      aria-label={isEarlyReturn ? `${label} ${requestedPeriod}` : undefined}
      onClick={() => {
        cancelAnimationFrame(focusFrame.current ?? 0)
        onOpen()
      }}
    >
      {isEarlyReturn ? label : `${label} ${requestedPeriod}`}
    </Button>
  )
  return (
    <>
      {!isEarlyReturn && trigger}
      {/* 진입점만 표 위에 표시하고 휴회별 초안과 저장 상태는 이 패널에 둔다. */}
      {isEarlyReturn &&
        returnSlot &&
        createPortal(
          <div className="membership-pause-return-action">
            <span className="muted">원신청 기간 {requestedPeriod}</span>
            {trigger}
          </div>,
          returnSlot,
        )}
      {open && (
        <AdminActionDialog
          open
          title={label}
          description={<MemberDialogDescription name={member.name} phone={member.phone} />}
          closeDisabled={mutation.locked || mutation.busy}
          onClose={closeDialog}
        >
          <section aria-label={`${label} ${pause.requestedStartDate}`}>
            <h3>
              원신청: {pause.requestedStartDate} ~ {pause.requestedEndDate}
            </h3>
            <p>
              실제 휴회:{' '}
              {plan.actualStartDate && plan.actualEndDate
                ? `${plan.actualStartDate} ~ ${plan.actualEndDate}`
                : '없음'}
            </p>
            <p>
              마지막 이용일 {plan.beforeEndDate} → {plan.afterEndDate} · {plan.recoveredDays}일 회수
            </p>
            <details className="helper-text">
              <summary tabIndex={0}>보존되는 기록</summary>
              <p>원신청·구매·결제·출석 기록과 환불 이용 중지는 유지합니다.</p>
            </details>
            {action === 'return' && (
              <p>오늘({today}, 한국 시간) 복귀 · 어제까지 휴회 유지, 오늘부터 미사용 일수 회수</p>
            )}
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
                <label>
                  취소·복귀 사유(선택)
                  <Textarea
                    maxLength={2000}
                    value={input.reason}
                    onChange={(event) =>
                      setInput({ ...input, reason: event.target.value, confirmed: false })
                    }
                  />
                </label>
                <label>
                  <input
                    type="checkbox"
                    required
                    checked={input.confirmed}
                    onChange={(event) => setInput({ ...input, confirmed: event.target.checked })}
                  />
                  회수 일수·실제 휴회·변경 전후 날짜를 확인했습니다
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
                  취소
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
