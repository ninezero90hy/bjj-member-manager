import { ChevronDown } from 'lucide-react'
import type { ReactNode } from 'react'
import { hasExhaustedMembershipSessions, membershipPurchaseIsPaused } from '../domain/membership'
import type { ManagedMember } from '../domain/memberManagement'
import { MemberHistoryPanel, type HistoryTab } from './MemberHistoryPanel'
import { MembershipAdjustmentPanel } from './MembershipAdjustmentPanel'
import { MembershipCompensationPanel } from './MembershipCompensationPanel'
import { MembershipPausePanel } from './MembershipPausePanel'
import { MembershipPurchasePanel } from './MembershipPurchasePanel'
import { MembershipSessionAdjustmentPanel } from './MembershipSessionAdjustmentPanel'
import { MembershipRefundPanel } from './MembershipRefundPanel'

/** 주요 구매는 바로 제공하고 나머지 업무는 이름이 있는 메뉴에서 입력 창으로 연다. */
export function MemberMembershipActions({
  member,
  today,
  onSaved,
  children,
}: {
  member: ManagedMember
  today: string
  onSaved: () => void
  children: ReactNode
}) {
  const scope = `${member.branchId}:${member.id}:${member.version}:${member.currentPeriodVersion}`
  const hasCurrentPeriod =
    member.membership &&
    member.currentPeriodVersion !== undefined &&
    member.currentPeriodVersion !== null
  const restricted =
    member.status === 'expired' ||
    member.status === 'refunded' ||
    member.status === 'withdrawn' ||
    hasExhaustedMembershipSessions(member.membership) ||
    membershipPurchaseIsPaused(member.membership, today)
  return (
    <>
      {member.status !== 'withdrawn' && !membershipPurchaseIsPaused(member.membership, today) && (
        <MembershipPurchasePanel member={member} today={today} onSaved={onSaved} />
      )}
      {children}
      {hasCurrentPeriod &&
        restricted &&
        member.status !== 'withdrawn' &&
        member.status !== 'refunded' && (
          <MembershipRefundPanel
            key={`refund:${scope}`}
            member={member}
            today={today}
            onSaved={onSaved}
          />
        )}
      {hasCurrentPeriod && !restricted && (
        <details className="member-other-actions">
          <summary className="button button-outline">
            다른 처리 <ChevronDown size={16} aria-hidden="true" />
          </summary>
          <div className="member-other-actions-menu">
            <MembershipPausePanel
              key={`pause:${scope}`}
              member={member}
              today={today}
              onSaved={onSaved}
            />
            <MembershipCompensationPanel
              key={`compensation:${scope}`}
              member={member}
              onSaved={onSaved}
            />
            <MembershipAdjustmentPanel
              key={`adjustment:${scope}`}
              member={member}
              today={today}
              onSaved={onSaved}
            />
            <MembershipRefundPanel
              key={`refund:${scope}`}
              member={member}
              today={today}
              onSaved={onSaved}
            />
            <MembershipSessionAdjustmentPanel
              key={`sessions:${scope}`}
              member={member}
              onSaved={onSaved}
            />
          </div>
        </details>
      )}
    </>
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
