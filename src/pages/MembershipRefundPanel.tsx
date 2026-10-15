import { useState } from 'react'
import { AdminActionDialog } from '../components/AdminActionDialog'
import type { ManagedMember } from '../domain/memberManagement'
import { MemberDialogDescription } from '../components/shared'
import { useAdminMutation } from '../hooks/useAdminMutation'
import { saveMembershipRefund } from '../services/membershipRefund'
export function MembershipRefundPanel({
  member,
  today,
  onSaved,
}: {
  member: ManagedMember
  today: string
  onSaved: () => void
}) {
  const [opened, setOpened] = useState(false)
  const [input, setInput] = useState({
    amount: '',
    refundDate: today,
    reason: '',
    confirmed: false,
  })
  const mutation = useAdminMutation()
  function finishSave() {
    setOpened(false)
    onSaved()
  }
  if (
    !member.membership ||
    member.currentPeriodVersion === undefined ||
    member.currentPeriodVersion === null
  )
    return null
  if (member.membership.status === 'refunded')
    return <p>이 기간은 이미 환불로 이용 중지됐습니다. 기존 환불 기록은 이력에서 확인해주세요.</p>
  return (
    <>
      <button className="button button-outline" onClick={() => setOpened(true)}>
        환불 결과 기록
      </button>
      <AdminActionDialog
        open={opened}
        title="환불 결과 기록·회원권 이용 중지"
        description={<MemberDialogDescription name={member.name} phone={member.phone} />}
        closeDisabled={mutation.locked}
        onClose={() => setOpened(false)}
      >
        <section aria-label="환불 결과 기록">
          <p>
            대상 기간 {member.membership.startDate}~{member.membership.endDate} · 저장하면 이
            회원권의 이용이 중지됩니다.
          </p>
          <p>
            이미 지급한 환불금액·일자를 기록하세요. 자동 계산·환불 지급·카드 취소는 실행하지 않으며,
            기간당 한 번만 기록합니다.
          </p>
          <details className="helper-text">
            <summary>보존되는 기록</summary>
            <p>원구매·결제·확정 날짜·회원 정보·휴회·출석 기록을 보존합니다.</p>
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
                !input.confirmed ||
                input.amount === '' ||
                !member.membership ||
                member.currentPeriodVersion === undefined ||
                member.currentPeriodVersion === null
              )
                return
              const refund = {
                memberVersion: member.version,
                periodId: member.membership.id,
                periodVersion: member.currentPeriodVersion,
                amount: Number(input.amount),
                refundDate: input.refundDate,
                reason: input.reason,
              }
              void mutation
                .submit((key, csrf, version, signal) =>
                  saveMembershipRefund(
                    member.branchId,
                    member.id,
                    refund,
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
                실제 환불금액(원)
                <input
                  type="number"
                  min={0}
                  step={1}
                  required
                  value={input.amount}
                  onChange={(event) =>
                    setInput({ ...input, amount: event.target.value, confirmed: false })
                  }
                />
              </label>
              <label>
                실제 환불일
                <input
                  type="date"
                  required
                  value={input.refundDate}
                  onChange={(event) =>
                    setInput({ ...input, refundDate: event.target.value, confirmed: false })
                  }
                />
              </label>
              <label>
                환불 사유
                <textarea
                  required
                  maxLength={2000}
                  value={input.reason}
                  onChange={(event) =>
                    setInput({ ...input, reason: event.target.value, confirmed: false })
                  }
                />
              </label>
              <p>
                기록할 금액: {input.amount || '미입력'}원 · 일자: {input.refundDate} · 변경 후: 환불
                이용 중지
              </p>
              <label>
                <input
                  type="checkbox"
                  required
                  checked={input.confirmed}
                  onChange={(event) => setInput({ ...input, confirmed: event.target.checked })}
                />
                실제 지급 결과·대상 기간과 환불 이용 중지를 확인했습니다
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
                disabled={mutation.busy || (!mutation.locked && !input.confirmed)}
              >
                {mutation.locked ? '저장 결과 확인' : '환불 기록 저장'}
              </button>
            </div>
          </form>
        </section>
      </AdminActionDialog>
    </>
  )
}
