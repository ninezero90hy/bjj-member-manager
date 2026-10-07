import { useId, useRef, type KeyboardEvent } from 'react'
import { CalendarCheck, CreditCard, UserRound } from 'lucide-react'
import { StatusBadge } from '../components/shared'
import type { ManagedMember } from '../domain/memberManagement'
import { AdminAttendancePanel } from './AdminAttendancePanel'
import { MemberChangeHistory } from './MemberChangeHistory'
import { MemberChangePanel } from './MemberChangePanel'
import { MemberHistoryPanel } from './MemberHistoryPanel'
import { MembershipAdjustmentPanel } from './MembershipAdjustmentPanel'
import { MembershipCompensationPanel } from './MembershipCompensationPanel'
import { MembershipPausePanel } from './MembershipPausePanel'
import { MembershipPurchasePanel } from './MembershipPurchasePanel'
import { MembershipRefundPanel } from './MembershipRefundPanel'

const detailTabs = [
  { id: 'membership', label: '회원권 관리', icon: CreditCard },
  { id: 'information', label: '회원 정보', icon: UserRound },
  { id: 'attendance', label: '출석', icon: CalendarCheck },
] as const

export type MemberDetailTab = (typeof detailTabs)[number]['id']

function membershipAvailability(member: ManagedMember) {
  if (!member.membership) return '등록된 회원권이 없습니다.'
  if (member.status === 'withdrawn') return '탈퇴 상태이며 이전 이용기간은 보존 기록입니다.'
  if (member.status === 'refunded')
    return '환불로 이용 중지된 기간입니다. 표시된 날짜는 보존 기록이며 이용 가능 안내가 아닙니다.'
  if (member.status === 'expired') return `${member.membership.endDate}에 만료된 기간입니다.`
  if (member.status === 'paused')
    return `${member.membership.endDate}까지의 이용기간이며 현재 휴회 날짜에는 이용할 수 없습니다.`
  if (member.status === 'upcoming')
    return `${member.membership.startDate}부터 ${member.membership.endDate}까지 이용 가능 (시작 전)`
  return `${member.membership.endDate}까지 이용 가능`
}

/** 같은 회원의 탭 전환은 입력과 미확정 저장 요청을 유지하고 회원 변경 시 부모 키로 초기화한다. */
export function MemberDetailWorkspace({
  member,
  today,
  revision,
  onSaved,
  selectedTab,
  onTabChange,
}: {
  member: ManagedMember
  today: string
  revision: number
  onSaved: () => void
  selectedTab: MemberDetailTab
  onTabChange: (tab: MemberDetailTab) => void
}) {
  const prefix = useId()
  const tabButtons = useRef(new Map<MemberDetailTab, HTMLButtonElement>())
  const scope = `${member.branchId}:${member.id}`

  function selectTab(tab: MemberDetailTab, focus: boolean) {
    onTabChange(tab)
    if (focus) tabButtons.current.get(tab)?.focus()
  }

  function navigateTabs(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const lastIndex = detailTabs.length - 1
    const destinations: Record<string, number> = {
      ArrowLeft: (index + lastIndex) % detailTabs.length,
      ArrowRight: (index + 1) % detailTabs.length,
      Home: 0,
      End: lastIndex,
    }
    const nextIndex = destinations[event.key]
    if (nextIndex === undefined) return
    event.preventDefault()
    const nextTab = detailTabs[nextIndex]
    if (nextTab) selectTab(nextTab.id, true)
  }

  function tabId(tab: MemberDetailTab) {
    return `${prefix}-${tab}-tab`
  }

  function panelId(tab: MemberDetailTab) {
    return `${prefix}-${tab}-panel`
  }

  return (
    <div className="member-detail-workspace">
      <section className="panel member-profile-summary" aria-label="회원 요약">
        <div className="section-heading member-summary-heading">
          <div className="member-summary-title">
            <h2>회원 요약</h2>
            {member.status === 'withdrawn' ? (
              <span className="status-badge">탈퇴</span>
            ) : (
              <StatusBadge status={member.status} />
            )}
          </div>
          <button
            type="button"
            className="button button-outline"
            onClick={() => selectTab('information', true)}
          >
            회원 정보 수정
          </button>
        </div>
        <dl className="detail-list member-summary-grid">
          <div>
            <dt>전화번호</dt>
            <dd>{member.phone}</dd>
          </div>
          <div>
            <dt>등록일</dt>
            <dd>{member.registeredDate}</dd>
          </div>
          <div>
            <dt>벨트·스트라이프</dt>
            <dd>
              {member.belt} · {member.stripes}그랄
            </dd>
          </div>
          <div>
            <dt>현재 이용기간</dt>
            <dd>
              {member.membership
                ? `${member.membership.startDate} ~ ${member.membership.endDate}`
                : '등록된 회원권 없음'}
            </dd>
          </div>
          <div>
            <dt>최근 구매 상품</dt>
            <dd>{member.membership?.productName ?? '—'}</dd>
          </div>
          <div className="member-summary-note">
            <dt>메모</dt>
            <dd>{member.note || '—'}</dd>
          </div>
        </dl>
        <p className="helper-text member-summary-availability">{membershipAvailability(member)}</p>
      </section>
      <div className="member-detail-tabs" role="tablist" aria-label="회원 상세 보기">
        {detailTabs.map((tab, index) => (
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
            className="member-detail-tab"
            aria-controls={panelId(tab.id)}
            aria-selected={selectedTab === tab.id}
            tabIndex={selectedTab === tab.id ? 0 : -1}
            onClick={() => selectTab(tab.id, false)}
            onKeyDown={(event) => navigateTabs(event, index)}
          >
            <tab.icon size={18} className="member-detail-tab-icon" aria-hidden="true" />
            {tab.label}
          </button>
        ))}
      </div>
      <div
        className="member-detail-tabpanel member-membership-workspace"
        id={panelId('membership')}
        role="tabpanel"
        aria-labelledby={tabId('membership')}
        tabIndex={0}
        hidden={selectedTab !== 'membership'}
      >
        <section className="member-membership-actions" aria-label="회원권 처리">
          <MembershipPurchasePanel
            key={`purchase:${scope}:${member.version}`}
            member={member}
            today={today}
            onSaved={onSaved}
          />
          <MembershipPausePanel
            key={`pause:${scope}:${member.version}`}
            member={member}
            today={today}
            onSaved={onSaved}
          />
          <MembershipRefundPanel
            key={`refund:${scope}:${member.version}`}
            member={member}
            today={today}
            onSaved={onSaved}
          />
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
        </section>
        <div className="member-records-workspace">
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
      <div
        className="member-detail-tabpanel"
        id={panelId('information')}
        role="tabpanel"
        aria-labelledby={tabId('information')}
        tabIndex={0}
        hidden={selectedTab !== 'information'}
      >
        <MemberChangePanel
          key={`edit:${scope}:${member.version}`}
          member={member}
          onReload={onSaved}
        />
        <MemberChangeHistory
          key={`changes:${scope}:${member.version}`}
          branchId={member.branchId}
          memberId={member.id}
        />
      </div>
      <div
        className="member-detail-tabpanel"
        id={panelId('attendance')}
        role="tabpanel"
        aria-labelledby={tabId('attendance')}
        tabIndex={0}
        hidden={selectedTab !== 'attendance'}
      >
        <AdminAttendancePanel key={`attendance:${scope}:${revision}`} memberId={member.id} />
      </div>
    </div>
  )
}
