import {
  RequiredReasonField,
  type RequiredReasonFieldHandle,
} from '../components/ui/required-reason-field'
import { useEffect, useRef, useState } from 'react'
import { AdminActionDialog } from '../components/AdminActionDialog'
import { AdminMutationFeedback } from '../components/AdminMutationFeedback'
import { InfoNotice } from '../components/InfoNotice'
import { AdminStatusBadge } from '../components/shared'
import { Button } from '../components/ui/button'
import { formatKoreanDateTime } from '../domain/dateTime'
import type { ManagedMember } from '../domain/memberManagement'
import {
  isPurchaseCancellationBlock,
  MAX_PURCHASE_CANCELLATION_REASON_LENGTH,
  type PurchaseCancellationBlock,
  type PurchaseCancellationEligibility,
} from '../domain/purchaseCancellation'
import type { MembershipPurchaseHistory } from '../domain/types'
import { useAdminAuth } from '../hooks/useAdminAuth'
import { handledAdminMutationRejection } from '../hooks/useAdminMutation'
import { useMemberAdminMutation } from '../hooks/useMemberAdminMutation'
import { AdminAuthError, requiresAdminSessionRefresh } from '../services/adminAuth'
import { memberManagement } from '../services/memberManagement'

const title = '구매 기록 취소'
const blockMessages: Record<PurchaseCancellationBlock, string> = {
  PREVIOUS_MEMBERSHIP: '이전에 등록한 회원권이 있어 이 구매를 취소할 수 없습니다.',
  MONTH_EXTENSION: '개월권 연장 구매는 취소할 수 없습니다.',
  SESSION_EXTENSION: '횟수권 추가 구매는 취소할 수 없습니다.',
  ATTENDANCE_EXISTS: '출석 기록이 있어 취소할 수 없습니다.',
  LATER_PURCHASE: '이후에 등록한 구매 기록이 있어 취소할 수 없습니다.',
  PAUSE_EXISTS: '휴회 기록이 있어 취소할 수 없습니다.',
  COMPENSATION_EXISTS: '보상 기록이 있어 취소할 수 없습니다.',
  PERIOD_ADJUSTMENT_EXISTS: '기간 조정 기록이 있어 취소할 수 없습니다.',
  SESSION_ADJUSTMENT_EXISTS: '횟수 조정 기록이 있어 취소할 수 없습니다.',
  REFUND_EXISTS: '환불 기록이 있어 취소할 수 없습니다.',
  HISTORICAL_PURCHASE: '과거 구매는 조회할 수 있으며 취소는 할 수 없습니다.',
  UNVERIFIABLE_PURCHASE: '원래 기록을 확인할 수 없어 취소할 수 없습니다.',
  ALREADY_CANCELLED: '이미 취소된 구매입니다. 구매 이력에서 취소 기록을 확인해주세요.',
}

type EligibilityLookup = {
  attempt: number
  adminVersion: number
  result: PurchaseCancellationEligibility | 'error'
}

/** 대상 구매의 서버 확인, 수납 확인 및 같은 요청으로 재확인하는 저장 흐름을 연결한다. */
export function MembershipPurchaseCancellationDialog({
  member,
  purchase,
  periodVersion,
  paymentMethods,
  onClose,
  onSaved,
}: {
  member: ManagedMember
  purchase: MembershipPurchaseHistory
  periodVersion: number
  paymentMethods: string[]
  onClose: () => void
  onSaved: () => void
}) {
  const { session, refreshSession } = useAdminAuth()
  const mutation = useMemberAdminMutation(member)
  const adminVersion = session?.admin.version
  const { branchId, id: memberId } = member
  const { id: purchaseId } = purchase
  const [attempt, setAttempt] = useState(0)
  const [lookup, setLookup] = useState<EligibilityLookup>()
  const reasonField = useRef<RequiredReasonFieldHandle>(null)
  const [reason, setReason] = useState('')
  const [paymentNotReceived, setPaymentNotReceived] = useState(false)
  const [rejection, setRejection] = useState<PurchaseCancellationBlock>()
  const eligibility =
    lookup?.attempt === attempt && lookup.adminVersion === adminVersion ? lookup.result : undefined

  useEffect(() => {
    if (adminVersion === undefined) return
    const controller = new AbortController()
    const scope = { attempt, adminVersion }
    memberManagement
      .purchaseCancellationEligibility(
        branchId,
        memberId,
        purchaseId,
        adminVersion,
        controller.signal,
      )
      .then((result) => {
        if (!controller.signal.aborted) setLookup({ ...scope, result })
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return
        if (requiresAdminSessionRefresh(error)) {
          void refreshSession()
          return
        }
        setLookup({ ...scope, result: 'error' })
      })
    return () => controller.abort()
  }, [branchId, memberId, purchaseId, adminVersion, attempt, refreshSession])

  const eligible = eligibility && eligibility !== 'error' && eligibility.status === 'eligible'
  const canSubmit =
    eligible &&
    !rejection &&
    Boolean(reason.trim()) &&
    (!eligibility.hasPayment || paymentNotReceived)

  function submitCancellation() {
    if (mutation.locked) {
      void mutation.submit().then((saved) => {
        if (saved) onSaved()
      })
      return
    }
    if (!canSubmit) return
    const input = { memberVersion: member.version, periodVersion, reason, paymentNotReceived }
    void mutation
      .submit(async (key, csrf, version, signal) => {
        try {
          await memberManagement.cancelPurchase(
            branchId,
            memberId,
            purchaseId,
            input,
            key,
            csrf,
            version,
            signal,
          )
        } catch (error) {
          if (
            signal.aborted ||
            !(error instanceof AdminAuthError) ||
            error.status !== 409 ||
            !isPurchaseCancellationBlock(error.code)
          ) {
            throw error
          }
          setRejection(error.code)
          return handledAdminMutationRejection
        }
      })
      .then((saved) => {
        if (saved) onSaved()
      })
  }

  function renderBlock(code: PurchaseCancellationBlock) {
    return (
      <>
        <p className="form-error" role="alert">
          {blockMessages[code]}
        </p>
        {code === 'ALREADY_CANCELLED' && (
          <Button type="button" variant="outline" onClick={onSaved}>
            구매 이력 다시 조회
          </Button>
        )}
      </>
    )
  }

  function renderEligibility() {
    if (!eligibility) return <p role="status">구매 기록 취소 가능 여부를 확인하는 중입니다.</p>
    if (eligibility === 'error') {
      return (
        <div role="alert" className="form-error">
          <p>구매 기록 취소 가능 여부를 확인하지 못했습니다.</p>
          <Button type="button" variant="outline" onClick={() => setAttempt((value) => value + 1)}>
            취소 가능 여부 다시 조회
          </Button>
        </div>
      )
    }
    if (eligibility.status === 'blocked') {
      return (
        <>
          {eligibility.detail && (
            <dl className="detail-list admin-dialog-details">
              <div>
                <dt>{eligibility.detail.label}</dt>
                <dd>{eligibility.detail.value}</dd>
              </div>
            </dl>
          )}
          {renderBlock(eligibility.code)}
        </>
      )
    }
    return (
      <>
        <fieldset className="registration-fields" disabled={mutation.locked || !!rejection}>
          {eligibility.hasPayment && (
            <div className="form-field-wide">
              <InfoNotice>
                지점 수납 장부나 영수증에서 실제로 받은 돈이 있는지 확인해주세요. 돈을 받았다면 이
                창을 닫고 회원 상세의 <strong>다른 처리 → 환불 처리</strong>를 이용해주세요.
              </InfoNotice>
              <label>
                <input
                  type="checkbox"
                  required
                  checked={paymentNotReceived}
                  onChange={(event) => {
                    const checked = event.target.checked
                    if (checked) reasonField.current?.revealError()
                    setPaymentNotReceived(checked)
                  }}
                />
                이 구매로 받은 돈이 없음을 확인했습니다.
              </label>
            </div>
          )}
          <RequiredReasonField
            ref={reasonField}
            label="취소 사유"
            value={reason}
            maxLength={MAX_PURCHASE_CANCELLATION_REASON_LENGTH}
            onChange={setReason}
          />
          <dl className="detail-list admin-dialog-details membership-action-result">
            <div>
              <dt>취소 전 회원권</dt>
              <dd className="tw:flex tw:flex-wrap tw:items-center tw:gap-2">
                <span>{member.membership?.productName ?? purchase.productName}</span>
                <AdminStatusBadge status={member.status} />
              </dd>
            </div>
            <div>
              <dt>취소 후 회원권</dt>
              <dd>
                <AdminStatusBadge status="none" />
              </dd>
            </div>
          </dl>
        </fieldset>
      </>
    )
  }

  return (
    <AdminActionDialog
      open
      title={title}
      closeDisabled={mutation.locked || mutation.busy}
      saveUnconfirmed={mutation.saveUnconfirmed}
      onClose={onClose}
    >
      <section aria-label="선택한 구매">
        <dl className="detail-list admin-dialog-details">
          <div>
            <dt>당시 상품</dt>
            <dd>{purchase.productName}</dd>
          </div>
          <div>
            <dt>구매일</dt>
            <dd>{purchase.purchasedAt ? formatKoreanDateTime(purchase.purchasedAt) : '—'}</dd>
          </div>
          <div>
            <dt>당시 계산한 이용기간</dt>
            <dd>
              {purchase.calculatedStartDate} ~ {purchase.calculatedEndDate}
            </dd>
          </div>
          {purchase.initialRemainingSessions !== undefined && (
            <div>
              <dt>구매 당시 남은 횟수</dt>
              <dd>{purchase.initialRemainingSessions}회</dd>
            </div>
          )}
          <div>
            <dt>결제 수단</dt>
            <dd>{paymentMethods.length ? paymentMethods.join(', ') : '—'}</dd>
          </div>
        </dl>
        <form
          className="registration-form"
          onSubmit={(event) => {
            event.preventDefault()
            submitCancellation()
          }}
        >
          {renderEligibility()}
          {rejection && renderBlock(rejection)}
          <AdminMutationFeedback mutation={mutation} onRefresh={onSaved} />
          <div className="toolbar admin-action-footer">
            <Button
              size="lg"
              type="button"
              variant="outline"
              disabled={mutation.locked || mutation.busy}
              onClick={onClose}
            >
              닫기
            </Button>
            {eligible && !rejection && (
              <Button
                size="lg"
                type="submit"
                disabled={
                  mutation.busy || mutation.refreshRequired || (!mutation.locked && !canSubmit)
                }
              >
                {mutation.locked ? '저장 결과 확인' : title}
              </Button>
            )}
          </div>
        </form>
      </section>
    </AdminActionDialog>
  )
}
