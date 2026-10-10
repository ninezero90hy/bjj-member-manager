import { ChevronDown } from 'lucide-react'
import type { ReactNode } from 'react'
import { EmptyState } from '../components/shared'
import type { ManagedMember } from '../domain/memberManagement'
import { MemberHistoryPanel } from './MemberHistoryPanel'
import { MembershipAdjustmentPanel } from './MembershipAdjustmentPanel'
import { MembershipCompensationPanel } from './MembershipCompensationPanel'
import { MembershipPausePanel } from './MembershipPausePanel'
import { MembershipPurchasePanel } from './MembershipPurchasePanel'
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
  const scope = `${member.branchId}:${member.id}:${member.version}`
  const hasCurrentPeriod =
    member.membership &&
    member.currentPeriodVersion !== undefined &&
    member.currentPeriodVersion !== null
  return (
    <>
      <MembershipPurchasePanel member={member} today={today} onSaved={onSaved} />
      {children}
      {hasCurrentPeriod && (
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
              onSaved={onSaved}
            />
            <MembershipRefundPanel
              key={`refund:${scope}`}
              member={member}
              today={today}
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
}: {
  member: ManagedMember
  today: string
  onSaved: () => void
}) {
  const stopped =
    member.status === 'withdrawn' || member.status === 'refunded' || member.status === 'expired'
  return (
    <div className="member-membership-workspace">
      <section className="panel member-current-period" aria-label="현재 이용기간">
        <h2>{stopped ? '기록된 이용기간' : '현재 이용기간'}</h2>
        {!member.membership && (
          <EmptyState title="등록된 회원권이 없습니다">
            상단의 회원권 등록에서 상품과 이용기간을 확인해주세요.
          </EmptyState>
        )}
        {member.membership && (
          <dl className="detail-list member-period-grid">
            <div>
              <dt>시작일</dt>
              <dd>{member.membership.startDate}</dd>
            </div>
            <div>
              <dt>마지막 이용일</dt>
              <dd>{member.membership.endDate}</dd>
            </div>
            <div>
              <dt>최근 구매 상품</dt>
              <dd>{member.membership.productName}</dd>
            </div>
          </dl>
        )}
      </section>
      <MemberHistoryPanel
        branchId={member.branchId}
        memberId={member.id}
        currentPeriodId={member.membership?.id}
        managedMember={member}
        today={today}
        onSaved={onSaved}
        compact
      />
    </div>
  )
}
