import {
  RequiredReasonField,
  type RequiredReasonFieldHandle,
} from '../components/ui/required-reason-field'
import { AdminMutationFeedback } from '../components/AdminMutationFeedback'
import { Button } from '../components/ui/button'
import { Input } from '../components/ui/input'
import { useRef, useState } from 'react'
import { AdminActionDialog } from '../components/AdminActionDialog'
import type { ManagedMember } from '../domain/memberManagement'
import { AdminStatusBadge } from '../components/shared'
import { InfoNotice } from '../components/InfoNotice'
import { useMemberAdminMutation } from '../hooks/useMemberAdminMutation'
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
  const reasonField = useRef<RequiredReasonFieldHandle>(null)
  const [opened, setOpened] = useState(false)
  const [input, setInput] = useState({
    refundDate: today,
    reason: '',
    confirmed: false,
  })
  const mutation = useMemberAdminMutation(member)
  const valid = input.confirmed && Boolean(input.reason.trim())
  function closeDialog() {
    mutation.resetSettled()
    setInput({ refundDate: today, reason: '', confirmed: false })
    setOpened(false)
  }
  function dismissDialog() {
    closeDialog()
    if (mutation.refreshRequired) onSaved()
  }
  function finishSave() {
    closeDialog()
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
      <Button size="lg" variant="outline" onClick={() => setOpened(true)}>
        환불 처리
      </Button>
      <AdminActionDialog
        open={opened}
        title="환불 처리"
        closeDisabled={mutation.locked || mutation.busy}
        saveUnconfirmed={mutation.saveUnconfirmed}
        onClose={dismissDialog}
      >
        <section aria-label="환불 처리">
          {opened && (
            <dl className="detail-list admin-dialog-details">
              <div>
                <dt>현재 이용기간</dt>
                <dd>
                  {member.membership.startDate} ~ {member.membership.endDate}
                </dd>
              </div>
              <div>
                <dt>현재 상태</dt>
                <dd>
                  <AdminStatusBadge status={member.status} />
                </dd>
              </div>
              <div>
                <dt>변경 후</dt>
                <dd>
                  <AdminStatusBadge status="refunded" />
                </dd>
              </div>
            </dl>
          )}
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
                !valid ||
                !member.membership ||
                member.currentPeriodVersion === undefined ||
                member.currentPeriodVersion === null
              )
                return
              const refund = {
                memberVersion: member.version,
                periodId: member.membership.id,
                periodVersion: member.currentPeriodVersion,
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
                실제 환불일
                <Input
                  type="date"
                  required
                  value={input.refundDate}
                  onChange={(event) =>
                    setInput({ ...input, refundDate: event.target.value, confirmed: false })
                  }
                />
              </label>
              {opened && (
                <RequiredReasonField
                  ref={reasonField}
                  label="환불 사유"
                  value={input.reason}
                  onChange={(reason) => setInput({ ...input, reason, confirmed: false })}
                />
              )}
              <InfoNotice>
                이미 환불금을 지급했거나 카드 취소한 결과를 기록합니다. 이 화면은 환불금을
                지급하거나 카드를 취소하지 않습니다. 저장하면 해당 회원권 이용이 중지됩니다. 기간당
                한 번만 기록할 수 있습니다.
              </InfoNotice>
              <label>
                <input
                  type="checkbox"
                  required
                  checked={input.confirmed}
                  onChange={(event) => {
                    const confirmed = event.target.checked
                    if (confirmed) reasonField.current?.revealError()
                    setInput({ ...input, confirmed })
                  }}
                />
                환불 지급 또는 카드 취소가 완료됐으며, 환불일·사유·대상 기간과 환불 이용 중지를
                확인했습니다
              </label>
            </fieldset>
            <AdminMutationFeedback
              mutation={mutation}
              open={opened}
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
                onClick={dismissDialog}
              >
                취소
              </Button>
              <Button
                size="lg"
                variant="default"
                type="submit"
                disabled={mutation.busy || mutation.refreshRequired || (!mutation.locked && !valid)}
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
