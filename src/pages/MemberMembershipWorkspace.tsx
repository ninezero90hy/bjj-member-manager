import type { ReactNode } from 'react'
import { Button } from '../components/ui/button'
import { InfoNotice } from '../components/InfoNotice'
import { hasExhaustedMembershipSessions, membershipPurchaseIsPaused } from '../domain/membership'
import type { ManagedMember } from '../domain/memberManagement'
import { MemberHistoryPanel, type HistoryTab } from './MemberHistoryPanel'
import { MemberOtherActions } from './MemberOtherActions'
import { MembershipAdjustmentPanel } from './MembershipAdjustmentPanel'
import { MembershipPausePanel } from './MembershipPausePanel'
import { MembershipPurchasePanel } from './MembershipPurchasePanel'
import { MembershipSessionAdjustmentPanel } from './MembershipSessionAdjustmentPanel'
import { MembershipRefundPanel } from './MembershipRefundPanel'

/** 회원 식별 정보, 예약 휴회 안내와 현재 이용 상태에 맞는 작업을 요약 카드 상단에 배치한다. */
export function MemberSummaryHeading({
  member,
  today,
  onSaved,
  identity,
  editAction,
}: {
  member: ManagedMember
  today: string
  onSaved: () => void
  identity: ReactNode
  editAction: ReactNode
}) {
  const scope = `${member.branchId}:${member.id}:${member.version}:${member.membership?.id}:${member.currentPeriodVersion}`
  const hasCurrentPeriod =
    member.membership &&
    member.currentPeriodVersion !== undefined &&
    member.currentPeriodVersion !== null
  const paused = membershipPurchaseIsPaused(member.membership, today)
  const restricted =
    member.status === 'expired' ||
    member.status === 'refunded' ||
    member.status === 'withdrawn' ||
    hasExhaustedMembershipSessions(member.membership) ||
    paused
  const reservedPause = !restricted
    ? member.membership?.pauses.find((pause) => pause.startDate > today)
    : undefined
  const pauseRestriction = reservedPause
    ? `예약 휴회(${reservedPause.startDate} ~ ${reservedPause.endDate})가 있습니다. 취소 가능 여부는 휴회 이력에서 확인할 수 있습니다. 취소할 수 없으면 휴회가 끝난 뒤 다시 확인해 주세요.`
    : undefined
  const nextSchedule = member.membership?.schedules?.find((schedule) => schedule.startDate > today)
  const isSessions = member.membership?.terms?.type === 'sessions'
  const reservationPending = member.reservation?.type === 'membership'
  const canRegisterPause = !restricted && !isSessions && member.status === 'active'
  const canAdjust =
    !restricted &&
    (member.status === 'active' || nextSchedule?.isAdvance || nextSchedule?.canCorrectStart)
  const canRefund = hasCurrentPeriod && member.status !== 'refunded'

  return (
    <div className="member-summary-heading" data-reserved-pause={reservedPause ? '' : undefined}>
      {identity}
      {pauseRestriction && (
        <InfoNotice className="member-summary-pause-notice" role="status">
          {pauseRestriction}
        </InfoNotice>
      )}
      <div className="member-summary-actions">
        {member.status !== 'withdrawn' && (
          <MembershipPurchasePanel
            member={member}
            today={today}
            onSaved={onSaved}
            pauseRestriction={pauseRestriction}
          />
        )}
        {editAction}
        {hasCurrentPeriod && member.status !== 'withdrawn' && (
          <MemberOtherActions key={`${member.branchId}:${member.id}`}>
            {pauseRestriction && <InfoNotice>예약 휴회로 일부 처리가 제한됩니다.</InfoNotice>}
            {reservationPending && <InfoNotice>예약 회원권을 먼저 환불해주세요.</InfoNotice>}
            {canRegisterPause && !reservationPending ? (
              <MembershipPausePanel
                key={`pause:${scope}`}
                member={member}
                today={today}
                onSaved={onSaved}
              />
            ) : (
              <Button size="lg" variant="outline" disabled>
                휴회 등록
              </Button>
            )}
            {canAdjust && !reservationPending ? (
              <MembershipAdjustmentPanel
                key={`adjustment:${member.branchId}:${member.id}`}
                member={member}
                today={today}
                pauseRestriction={pauseRestriction}
                onSaved={onSaved}
              />
            ) : (
              <Button size="lg" variant="outline" disabled>
                이용기간 변경
              </Button>
            )}
            {canRefund && !reservationPending ? (
              <MembershipRefundPanel
                key={`refund:${scope}`}
                member={member}
                today={today}
                onSaved={onSaved}
              />
            ) : (
              <Button size="lg" variant="outline" disabled>
                환불 처리
              </Button>
            )}
            <MembershipRefundPanel
              key={`reserved-refund:${scope}`}
              member={member}
              today={today}
              onSaved={onSaved}
              reserved
            />
            {reservationPending && isSessions && (
              <Button size="lg" variant="outline" disabled>
                남은 횟수 변경
              </Button>
            )}
            {!restricted && !reservationPending && (
              <MembershipSessionAdjustmentPanel
                key={`sessions:${scope}`}
                member={member}
                pauseRestriction={pauseRestriction}
                onSaved={onSaved}
              />
            )}
          </MemberOtherActions>
        )}
      </div>
    </div>
  )
}

/** 현재 이용기간과 보존 이력을 함께 읽고 변경은 상단의 작업 창에서 처리한다. */
export function MemberMembershipWorkspace({
  member,
  today,
  onSaved,
  selectedHistoryTab,
  onHistoryTabChange,
}: {
  member: ManagedMember
  today: string
  onSaved: () => void
  selectedHistoryTab: HistoryTab
  onHistoryTabChange: (tab: HistoryTab) => void
}) {
  return (
    <div className="member-membership-workspace">
      <MemberHistoryPanel
        branchId={member.branchId}
        memberId={member.id}
        currentPeriodId={member.membership?.id}
        managedMember={member}
        today={today}
        onSaved={onSaved}
        compact
        selectedTab={selectedHistoryTab}
        onSelectTab={onHistoryTabChange}
      />
    </div>
  )
}
