import { useState } from 'react'
import { AdminActionDialog } from '../components/AdminActionDialog'
import type { ManagedMember } from '../domain/memberManagement'
import { MemberDialogDescription } from '../components/shared'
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
  function finishSave() {
    setOpened(false)
    onSaved()
  }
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
  return (
    <>
      <button className="button button-outline" onClick={() => setOpened(true)}>
        보상 일수 연장
      </button>
      <AdminActionDialog
        open={opened}
        title="보상 일수 연장"
        description={<MemberDialogDescription name={member.name} phone={member.phone} />}
        closeDisabled={mutation.locked}
        onClose={() => setOpened(false)}
      >
        <section aria-label="보상 일수 연장">
          <div className="membership-action-current">
            <strong>현재 이용기간</strong>
            <p>
              {member.membership.startDate} ~ {member.membership.endDate}
            </p>
          </div>
          <p className="membership-action-notice">보상해도 환불 이용 중지는 해제되지 않습니다.</p>
          <form
            className="registration-form"
            onSubmit={(event) => {
              event.preventDefault()
              if (mutation.locked) {
                void mutation.submit().then((saved) => {
                  if (saved) finishSave()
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
                  if (saved) finishSave()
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
                <p className="membership-action-result">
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
            <div className="toolbar admin-action-footer">
              <button
                type="button"
                className="button button-outline"
                disabled={mutation.locked}
                onClick={() => setOpened(false)}
              >
                취소
              </button>
              <button
                className="button button-primary"
                type="submit"
                disabled={mutation.busy || (!mutation.locked && (!plan || !input.confirmed))}
              >
                {mutation.locked ? '저장 결과 확인' : '보상 연장 저장'}
              </button>
            </div>
          </form>
        </section>
      </AdminActionDialog>
    </>
  )
}
