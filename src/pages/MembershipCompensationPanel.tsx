import { useState } from 'react'
import type { ManagedMember } from '../domain/memberManagement'
import { planMembershipCompensation } from '../domain/membership'
import { useAdminMutation } from '../hooks/useAdminMutation'
import { saveMembershipCompensation } from '../services/membershipCompensation'
export function MembershipCompensationPanel({
  member,
  onSaved,
}: {
  member: ManagedMember
  onSaved: () => void
}) {
  const [opened, setOpened] = useState(false)
  const [input, setInput] = useState({ days: 1, reason: '', confirmed: false })
  const mutation = useAdminMutation()
  function compensationPlan() {
    if (!member.membership) return undefined
    try {
      return planMembershipCompensation(member.membership, input.days)
    } catch {
      return undefined
    }
  }
  const plan = compensationPlan()
  if (
    !member.membership ||
    member.currentPeriodVersion === undefined ||
    member.currentPeriodVersion === null
  )
    return null
  if (!opened)
    return (
      <button className="button button-outline" onClick={() => setOpened(true)}>
        보상 일수 연장
      </button>
    )
  return (
    <section className="panel" aria-label="보상 일수 연장">
      <h2>보상 일수 연장</h2>
      <p>
        현재 기간: {member.membership.startDate} ~ {member.membership.endDate}. 이전
        기간·원구매·결제·휴회 원문을 보존합니다. 환불 이용 중지 상태는 보상으로 해제되지 않습니다.
      </p>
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
            !plan ||
            !input.confirmed ||
            !member.membership ||
            member.currentPeriodVersion === undefined ||
            member.currentPeriodVersion === null
          )
            return
          const compensation = {
            memberVersion: member.version,
            periodId: member.membership.id,
            periodVersion: member.currentPeriodVersion,
            days: input.days,
            reason: input.reason,
          }
          void mutation
            .submit((key, csrf, version, signal) =>
              saveMembershipCompensation(
                member.branchId,
                member.id,
                compensation,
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
            보상 일수
            <input
              type="number"
              min={1}
              step={1}
              required
              value={input.days}
              onChange={(event) =>
                setInput({ ...input, days: Number(event.target.value), confirmed: false })
              }
            />
          </label>
          <label>
            보상 사유
            <textarea
              required
              maxLength={2000}
              value={input.reason}
              onChange={(event) =>
                setInput({ ...input, reason: event.target.value, confirmed: false })
              }
            />
          </label>
          {plan && (
            <p>
              보상 후 기간: {plan.startDate} ~ {plan.endDate} (+{plan.daysDelta}일)
            </p>
          )}
          <label>
            <input
              type="checkbox"
              required
              checked={input.confirmed}
              onChange={(event) => setInput({ ...input, confirmed: event.target.checked })}
            />
            보상 일수·사유·변경 전후 날짜를 확인했습니다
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
            disabled={mutation.busy || (!mutation.locked && (!plan || !input.confirmed))}
          >
            {mutation.locked ? '같은 요청 다시 확인' : '보상 연장 저장'}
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
