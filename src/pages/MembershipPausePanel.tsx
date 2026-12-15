import { AdminMutationFeedback } from '../components/AdminMutationFeedback'
import { Button } from '../components/ui/button'
import { Input } from '../components/ui/input'
import { Textarea } from '../components/ui/textarea'
import { useState } from 'react'
import { AdminActionDialog } from '../components/AdminActionDialog'
import type { ManagedMember } from '../domain/memberManagement'
import { MemberDialogDescription } from '../components/shared'
import { evaluatePauseRequest, hasExhaustedMembershipSessions } from '../domain/membership'
import { useMemberAdminMutation } from '../hooks/useMemberAdminMutation'
import { saveMembershipPause } from '../services/membershipPause'
export function MembershipPausePanel({
  member,
  onSaved,
  today,
}: {
  member: ManagedMember
  today: string
  onSaved: () => void
}) {
  const [opened, setOpened] = useState(false)
  const [input, setInput] = useState({
    startDate: today,
    endDate: today,
    reason: '',
    confirmed: false,
  })
  const mutation = useMemberAdminMutation(member, true, true)
  function finishSave() {
    setOpened(false)
    onSaved()
  }
  function pausePlan() {
    if (!member.membership) return undefined
    try {
      return evaluatePauseRequest(
        member.membership,
        { startDate: input.startDate, endDate: input.endDate },
        today,
      )
    } catch {
      return undefined
    }
  }
  const plan = pausePlan()
  function pauseIssue() {
    if (!plan) return '휴회 시작일·종료일을 확인해주세요.'
    if (plan.allowed) return undefined
    if (plan.reason === 'overlapping_pause') return '기존 휴회와 겹치지 않는 날짜를 선택해주세요.'
    if (plan.reason === 'start_outside_period')
      return '현재 회원권 이용기간 안에서 휴회 시작일을 선택해주세요.'
    if (plan.reason === 'refunded')
      return '환불로 이용 중지된 회원권에는 휴회를 등록할 수 없습니다.'
    if (plan.reason === 'not_started') return '회원권 이용 시작 후 휴회를 등록할 수 있습니다.'
    if (plan.reason === 'expired') return '만료된 회원권에는 휴회를 등록할 수 없습니다.'
    return '현재 회원권을 확인해주세요.'
  }
  const issue = pauseIssue()
  const hasOpenPause = member.membership?.pauses.some((pause) => pause.endDate >= today) ?? false
  if (
    member.withdrawnAt !== null ||
    !member.membership ||
    member.currentPeriodVersion === undefined ||
    member.currentPeriodVersion === null ||
    hasExhaustedMembershipSessions(member.membership)
  )
    return null
  return (
    <>
      <Button size="lg" variant="outline" disabled={hasOpenPause} onClick={() => setOpened(true)}>
        휴회 등록
      </Button>
      {hasOpenPause && <p>이미 예약된 휴회가 있어요. 휴회 이력에서 일정을 확인해 주세요.</p>}
      <AdminActionDialog
        open={opened}
        title="휴회 등록"
        description={<MemberDialogDescription name={member.name} phone={member.phone} />}
        closeDisabled={mutation.locked || mutation.busy}
        onClose={() => setOpened(false)}
      >
        <section aria-label="휴회 등록">
          <div className="membership-action-current">
            <strong>현재 이용기간</strong>
            <p>
              {member.membership.startDate} ~ {member.membership.endDate}
            </p>
          </div>
          <p className="membership-action-notice">
            휴회 양끝 날짜를 포함한 일수만큼 연장되며, 휴회 중에는 이용할 수 없습니다. 환불 이용
            중지는 휴회로 해제할 수 없습니다.
          </p>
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
                !plan?.allowed ||
                !input.confirmed ||
                !member.membership ||
                member.currentPeriodVersion === undefined ||
                member.currentPeriodVersion === null
              )
                return
              const pause = {
                memberVersion: member.version,
                periodId: member.membership.id,
                periodVersion: member.currentPeriodVersion,
                startDate: input.startDate,
                endDate: input.endDate,
                expectedToday: today,
                reason: input.reason,
              }
              void mutation
                .submit((key, csrf, version, signal) =>
                  saveMembershipPause(
                    member.branchId,
                    member.id,
                    pause,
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
                휴회 시작일
                <Input
                  type="date"
                  required
                  value={input.startDate}
                  onChange={(event) =>
                    setInput({ ...input, startDate: event.target.value, confirmed: false })
                  }
                />
              </label>
              <label>
                휴회 종료일
                <Input
                  type="date"
                  required
                  value={input.endDate}
                  onChange={(event) =>
                    setInput({ ...input, endDate: event.target.value, confirmed: false })
                  }
                />
              </label>
              {issue && (
                <p role="status" className="helper-text">
                  {issue}
                </p>
              )}
              <label>
                휴회 사유(선택)
                <Textarea
                  maxLength={2000}
                  value={input.reason}
                  onChange={(event) =>
                    setInput({ ...input, reason: event.target.value, confirmed: false })
                  }
                />
              </label>
              {plan?.allowed && (
                <p className="membership-action-result">
                  휴회 후 기간: {member.membership.startDate} ~ {plan.afterEndDate} (+
                  {plan.grantedDays}
                  일)
                </p>
              )}
              <label>
                <input
                  type="checkbox"
                  required
                  checked={input.confirmed}
                  onChange={(event) => setInput({ ...input, confirmed: event.target.checked })}
                />
                휴회 전체 일수·변경 전후 날짜를 확인했습니다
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
                  (!mutation.locked && (!plan?.allowed || !input.confirmed))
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
