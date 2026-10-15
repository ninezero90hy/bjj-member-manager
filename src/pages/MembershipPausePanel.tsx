import { useState } from 'react'
import { AdminActionDialog } from '../components/AdminActionDialog'
import type { ManagedMember } from '../domain/memberManagement'
import { MemberDialogDescription } from '../components/shared'
import { evaluatePauseRequest } from '../domain/membership'
import { useAdminMutation } from '../hooks/useAdminMutation'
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
  const mutation = useAdminMutation()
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
  if (
    member.withdrawnAt !== null ||
    !member.membership ||
    member.currentPeriodVersion === undefined ||
    member.currentPeriodVersion === null
  )
    return null
  return (
    <>
      <button className="button button-outline" onClick={() => setOpened(true)}>
        휴회 등록
      </button>
      <AdminActionDialog
        open={opened}
        title="휴회 등록"
        description={<MemberDialogDescription name={member.name} phone={member.phone} />}
        closeDisabled={mutation.locked}
        onClose={() => setOpened(false)}
      >
        <section aria-label="휴회 등록">
          <p>
            현재 기간 {member.membership.startDate}~{member.membership.endDate}. 환불 이용 중지는
            휴회로 해제할 수 없습니다.
          </p>
          <p>
            {plan?.allowed
              ? `휴회 양끝 날짜를 포함해 ${plan.grantedDays}일 연장되며, 휴회 중에는 이용할 수 없습니다.`
              : '휴회 양끝 날짜를 포함한 일수만큼 연장되며, 휴회 중에는 이용할 수 없습니다.'}
          </p>
          <details className="helper-text">
            <summary>보존되는 기록</summary>
            <p>이전 기간·원구매·결제·휴회 원문은 보존합니다.</p>
          </details>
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
                <input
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
                <input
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
                <textarea
                  maxLength={2000}
                  value={input.reason}
                  onChange={(event) =>
                    setInput({ ...input, reason: event.target.value, confirmed: false })
                  }
                />
              </label>
              {plan?.allowed && (
                <p>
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
                disabled={
                  mutation.busy || (!mutation.locked && (!plan?.allowed || !input.confirmed))
                }
              >
                {mutation.locked ? '저장 결과 확인' : '휴회 등록 저장'}
              </button>
            </div>
          </form>
        </section>
      </AdminActionDialog>
    </>
  )
}
