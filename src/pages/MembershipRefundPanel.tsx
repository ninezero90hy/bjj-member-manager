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
import { seoulDateAt } from '../domain/membership'
import { AdminStatusBadge } from '../components/shared'
import { InfoNotice } from '../components/InfoNotice'
import { useMemberAdminMutation } from '../hooks/useMemberAdminMutation'
import { saveMembershipRefund } from '../services/membershipRefund'
export function MembershipRefundPanel({
  member,
  today,
  onSaved,
  reserved = false,
}: {
  member: ManagedMember
  today: string
  onSaved: () => void
  reserved?: boolean
}) {
  const reasonField = useRef<RequiredReasonFieldHandle>(null)
  const [opened, setOpened] = useState(false)
  const [input, setInput] = useState({
    refundDate: today,
    reason: '',
    confirmed: false,
  })
  const mutation = useMemberAdminMutation(member)
  const valid = Boolean(input.refundDate && input.reason.trim()) && input.confirmed
  const reservation = member.reservation?.type === 'membership' ? member.reservation : undefined
  const target = reserved ? reservation : member.membership
  const periodId = reserved ? reservation?.periodId : member.membership?.id
  const periodVersion = reserved ? reservation?.periodVersion : member.currentPeriodVersion
  const title = reserved ? '예약 회원권 환불' : '환불 처리'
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
  if (!target || !periodId || !periodVersion)
    return (
      <Button size="lg" variant="outline" disabled>
        {title}
      </Button>
    )
  return (
    <>
      <Button
        size="lg"
        variant="outline"
        onClick={() => {
          setInput({ ...input, refundDate: reserved ? seoulDateAt(new Date()) : today })
          setOpened(true)
        }}
      >
        {title}
      </Button>
      <AdminActionDialog
        open={opened}
        title={title}
        closeDisabled={mutation.locked || mutation.busy}
        saveUnconfirmed={mutation.saveUnconfirmed}
        onClose={dismissDialog}
      >
        <section aria-label={title}>
          {opened && (
            <dl className="detail-list admin-dialog-details">
              {reserved && reservation?.estimatedStart ? (
                <>
                  <div>
                    <dt>예상 시작일</dt>
                    <dd>{reservation.startDate}</dd>
                  </div>
                  {reservation.fixedEnd && (
                    <div>
                      <dt>지정한 마지막 이용일</dt>
                      <dd>{reservation.endDate}</dd>
                    </div>
                  )}
                </>
              ) : (
                <div>
                  <dt>{reserved ? '예약 이용기간' : '현재 이용기간'}</dt>
                  <dd>
                    {target.startDate} ~ {target.endDate}
                  </dd>
                </div>
              )}
              {reserved ? (
                <div>
                  <dt>예약 상품</dt>
                  <dd>{target.productName}</dd>
                </div>
              ) : (
                <div>
                  <dt>현재 상태</dt>
                  <dd>
                    <AdminStatusBadge status={member.status} />
                  </dd>
                </div>
              )}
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
              if (mutation.locked) return
              if (!valid) return
              const refund = {
                memberVersion: member.version,
                periodId,
                periodVersion,
                refundDate: input.refundDate,
                reason: input.reason,
              }
              void mutation
                .submit((key, csrf, version, signal) =>
                  saveMembershipRefund(
                    member.branchId,
                    member.id,
                    reserved ? { ...refund, uncollected: false } : refund,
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
              {reserved && (
                <InfoNotice>
                  실제 환불일은 오늘이 기본값입니다. 환불하거나 카드 취소한 날이 다르면 날짜를 바꿔
                  주세요.
                </InfoNotice>
              )}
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
              onRetrySaved={finishSave}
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
                disabled={mutation.locked || mutation.refreshRequired || !valid}
              >
                저장
              </Button>
            </div>
          </form>
        </section>
      </AdminActionDialog>
    </>
  )
}
