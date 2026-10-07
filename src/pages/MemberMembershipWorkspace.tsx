import { useId, useRef, type KeyboardEvent } from 'react'
import { EmptyState } from '../components/shared'
import type { ManagedMember } from '../domain/memberManagement'
import { MemberHistoryPanel } from './MemberHistoryPanel'
import { MembershipAdjustmentPanel } from './MembershipAdjustmentPanel'
import { MembershipCompensationPanel } from './MembershipCompensationPanel'
import { MembershipPausePanel } from './MembershipPausePanel'
import { MembershipPurchasePanel } from './MembershipPurchasePanel'
import { MembershipRefundPanel } from './MembershipRefundPanel'

const membershipTabs = [
  { id: 'purchase', label: '구매·연장' },
  { id: 'pause', label: '휴회' },
  { id: 'adjustment', label: '기간 조정' },
  { id: 'refund', label: '환불' },
  { id: 'history', label: '이력' },
] as const

export type MembershipDetailTab = (typeof membershipTabs)[number]['id']

/** 회원권 업무를 나누어 보여주며 화면 전환으로 입력과 미확정 저장 요청을 폐기하지 않는다. */
export function MemberMembershipWorkspace({
  member,
  today,
  onSaved,
  selectedTab,
  onTabChange,
}: {
  member: ManagedMember
  today: string
  onSaved: () => void
  selectedTab: MembershipDetailTab
  onTabChange: (tab: MembershipDetailTab) => void
}) {
  const prefix = useId()
  const tabButtons = useRef(new Map<MembershipDetailTab, HTMLButtonElement>())
  const scope = `${member.branchId}:${member.id}`
  const missingCurrentMembership =
    !member.membership ||
    member.currentPeriodVersion === undefined ||
    member.currentPeriodVersion === null

  function selectTab(tab: MembershipDetailTab, focus: boolean) {
    onTabChange(tab)
    if (focus) tabButtons.current.get(tab)?.focus()
  }

  function navigateTabs(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const lastIndex = membershipTabs.length - 1
    const destinations = new Map([
      ['ArrowLeft', (index + lastIndex) % membershipTabs.length],
      ['ArrowRight', (index + 1) % membershipTabs.length],
      ['Home', 0],
      ['End', lastIndex],
    ])
    const nextIndex = destinations.get(event.key)
    if (nextIndex === undefined) return
    event.preventDefault()
    const nextTab = membershipTabs[nextIndex]
    if (nextTab) selectTab(nextTab.id, true)
  }

  function tabId(tab: MembershipDetailTab) {
    return `${prefix}-${tab}-tab`
  }

  function panelId(tab: MembershipDetailTab) {
    return `${prefix}-${tab}-panel`
  }

  return (
    <div className="member-membership-workspace">
      <div
        className="member-detail-tabs member-membership-tabs"
        role="tablist"
        aria-label="회원권 관리 보기"
      >
        {membershipTabs.map((tab, index) => (
          <button
            key={tab.id}
            ref={(button) => {
              if (button) {
                tabButtons.current.set(tab.id, button)
                return
              }
              tabButtons.current.delete(tab.id)
            }}
            id={tabId(tab.id)}
            type="button"
            role="tab"
            className="member-detail-tab member-membership-tab"
            aria-controls={panelId(tab.id)}
            aria-selected={selectedTab === tab.id}
            tabIndex={selectedTab === tab.id ? 0 : -1}
            onClick={() => selectTab(tab.id, false)}
            onKeyDown={(event) => navigateTabs(event, index)}
          >
            {tab.label}
          </button>
        ))}
      </div>
      <div
        className="member-detail-tabpanel member-membership-panel"
        id={panelId('purchase')}
        role="tabpanel"
        aria-labelledby={tabId('purchase')}
        tabIndex={0}
        hidden={selectedTab !== 'purchase'}
      >
        <section className="member-membership-actions" aria-label="회원권 구매 처리">
          <MembershipPurchasePanel
            key={`purchase:${scope}:${member.version}`}
            member={member}
            today={today}
            onSaved={onSaved}
          />
        </section>
      </div>
      <div
        className="member-detail-tabpanel member-membership-panel"
        id={panelId('pause')}
        role="tabpanel"
        aria-labelledby={tabId('pause')}
        tabIndex={0}
        hidden={selectedTab !== 'pause'}
      >
        <section className="member-membership-actions" aria-label="휴회 처리">
          <MembershipPausePanel
            key={`pause:${scope}:${member.version}`}
            member={member}
            today={today}
            onSaved={onSaved}
          />
        </section>
        <section className="panel member-membership-guide" aria-label="휴회 이력 안내">
          <h2>등록한 휴회 확인</h2>
          <p className="helper-text">
            휴회 기록과 취소·조기 복귀 가능한 항목은 회원권 이력에서 확인합니다.
          </p>
          <button
            type="button"
            className="button button-outline"
            onClick={() => selectTab('history', true)}
          >
            휴회 이력 보기
          </button>
        </section>
      </div>
      <div
        className="member-detail-tabpanel member-membership-panel"
        id={panelId('adjustment')}
        role="tabpanel"
        aria-labelledby={tabId('adjustment')}
        tabIndex={0}
        hidden={selectedTab !== 'adjustment'}
      >
        <section className="member-membership-actions" aria-label="이용기간 조정 처리">
          <MembershipCompensationPanel
            key={`compensation:${scope}:${member.version}`}
            member={member}
            onSaved={onSaved}
          />
          <MembershipAdjustmentPanel
            key={`adjustment:${scope}:${member.version}`}
            member={member}
            onSaved={onSaved}
          />
          {missingCurrentMembership && (
            <section className="panel">
              <EmptyState title="조정할 이용기간이 없습니다">
                회원권을 등록한 뒤 이용기간을 조정할 수 있습니다.
              </EmptyState>
            </section>
          )}
        </section>
      </div>
      <div
        className="member-detail-tabpanel member-membership-panel"
        id={panelId('refund')}
        role="tabpanel"
        aria-labelledby={tabId('refund')}
        tabIndex={0}
        hidden={selectedTab !== 'refund'}
      >
        <section className="member-membership-actions" aria-label="환불 처리">
          <MembershipRefundPanel
            key={`refund:${scope}:${member.version}`}
            member={member}
            today={today}
            onSaved={onSaved}
          />
          {missingCurrentMembership && (
            <section className="panel">
              <EmptyState title="환불할 회원권이 없습니다">
                환불 기록은 현재 회원권이 있는 경우에만 남길 수 있습니다.
              </EmptyState>
            </section>
          )}
        </section>
      </div>
      <div
        className="member-detail-tabpanel member-membership-panel member-records-workspace"
        id={panelId('history')}
        role="tabpanel"
        aria-labelledby={tabId('history')}
        tabIndex={0}
        hidden={selectedTab !== 'history'}
      >
        <MemberHistoryPanel
          branchId={member.branchId}
          memberId={member.id}
          currentPeriodId={member.membership?.id}
          managedMember={member}
          today={today}
          onSaved={onSaved}
        />
      </div>
    </div>
  )
}
