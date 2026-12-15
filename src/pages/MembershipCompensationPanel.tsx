import { AdminMutationFeedback } from '../components/AdminMutationFeedback'
import { Button } from '../components/ui/button'
import { Input } from '../components/ui/input'
import { Textarea } from '../components/ui/textarea'
import { useState } from 'react'
import { AdminActionDialog } from '../components/AdminActionDialog'
import type { ManagedMember } from '../domain/memberManagement'
import { MemberDialogDescription } from '../components/shared'
import { hasExhaustedMembershipSessions, planMembershipCompensation } from '../domain/membership'
import { useMemberAdminMutation } from '../hooks/useMemberAdminMutation'
import { saveMembershipCompensation } from '../services/membershipCompensation'
export function MembershipCompensationPanel({
  member,
  onSaved,
}: {
  member: ManagedMember
  onSaved: () => void
}) {
  const [opened, setOpened] = useState(false)
  const [input, setInput] = useState({ days: '1', reason: '', confirmed: false })
  const mutation = useMemberAdminMutation(member, true, true)
  function finishSave() {
    setOpened(false)
    onSaved()
  }
  function compensationPlan() {
    if (!member.membership || !/^\d+$/.test(input.days)) return undefined
    try {
      return planMembershipCompensation(member.membership, Number(input.days))
    } catch {
      return undefined
    }
  }
  const plan = compensationPlan()
  if (
    !member.membership ||
    member.currentPeriodVersion === undefined ||
    member.currentPeriodVersion === null ||
    hasExhaustedMembershipSessions(member.membership)
  )
    return null
  return (
    <>
      <Button size="lg" variant="outline" onClick={() => setOpened(true)}>
        보상 일수 연장
      </Button>
      <AdminActionDialog
        open={opened}
        title="보상 일수 연장"
        description={<MemberDialogDescription name={member.name} phone={member.phone} />}
        closeDisabled={mutation.locked || mutation.busy}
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
                days: plan.daysDelta,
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
                <Input
                  type="number"
                  min={1}
                  max={Number.MAX_SAFE_INTEGER}
                  step={1}
                  required
                  value={input.days}
                  onChange={(event) =>
                    setInput({ ...input, days: event.target.value, confirmed: false })
                  }
                />
              </label>
              <label>
                보상 사유
                <Textarea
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
            <AdminMutationFeedback
              mutation={mutation}
              open={opened}
              onRefresh={() => {
                setOpened(false)
                onSaved()
              }}
            />
            <div className="toolbar admin-action-footer">
              <Button
                size="lg"
                type="button"
                variant="outline"
                disabled={mutation.locked || mutation.busy}
                onClick={() => setOpened(false)}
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
                  (!mutation.locked && input.days !== '' && (!plan || !input.confirmed))
                }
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
