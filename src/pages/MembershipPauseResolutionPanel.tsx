import { useState } from 'react'
import type { ManagedMember } from '../domain/memberManagement'
import type { MembershipPauseHistory } from '../domain/types'
import { planPauseResolution } from '../domain/membership'
import { useAdminMutation } from '../hooks/useAdminMutation'
import { saveMembershipPauseResolution } from '../services/membershipPauseResolution'
export function MembershipPauseResolutionPanel({
  member,
  pause,
  today,
  onSaved,
}: {
  member: ManagedMember
  pause: MembershipPauseHistory
  today: string
  onSaved: () => void
}) {
  const [input, setInput] = useState({ reason: '', confirmed: false })
  const mutation = useAdminMutation()
  const period = member.membership
  if (
    !period ||
    period.id !== pause.periodId ||
    pause.status !== 'registered' ||
    member.currentPeriodVersion === undefined ||
    member.currentPeriodVersion === null
  )
    return null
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
  const label = action === 'cancel' ? '휴회 취소' : '휴회 조기 복귀'
  return (
    <section className="panel" aria-label={`${label} ${pause.requestedStartDate}`}>
      <h3>
        {label}: {pause.requestedStartDate} ~ {pause.requestedEndDate}
      </h3>
      <p>
        현재 마지막 이용일 {plan.beforeEndDate} → {plan.afterEndDate} · 회수 {plan.recoveredDays}일.
        원신청·구매·결제·출석 기록과 환불 이용 중지는 유지합니다.
      </p>
      {action === 'return' && (
        <p>
          서버 한국 날짜 {today}부터 복귀합니다. 어제까지의 실제 휴회는 보존하고 오늘부터 남은
          일수만 회수합니다.
        </p>
      )}
      <form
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
            <textarea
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
        {mutation.error && (
          <p className="form-error" role="alert">
            {mutation.error}
          </p>
        )}
        <div className="toolbar">
          <button
            className="button button-primary"
            type="submit"
            disabled={mutation.busy || (!mutation.locked && !input.confirmed)}
          >
            {mutation.locked ? '같은 요청 다시 확인' : `${label} 저장`}
          </button>
          <button
            className="button button-outline"
            type="button"
            disabled={mutation.locked}
            onClick={onSaved}
          >
            최신 회원 정보 다시 확인
          </button>
        </div>
      </form>
    </section>
  )
}
