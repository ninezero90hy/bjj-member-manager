import { InfoNotice } from '../components/InfoNotice'
import { UNLIMITED_WEEKLY_ATTENDANCE_DAYS } from '../domain/membershipProductTerms'
import { useId, useRef, useState, type KeyboardEvent } from 'react'
import { CalendarCheck, CreditCard, UserRound } from 'lucide-react'
import { AdminStatusBadge } from '../components/shared'
import { hasExhaustedMembershipSessions } from '../domain/membership'
import type { ManagedMember } from '../domain/memberManagement'
import type { CurrentMembership } from '../domain/types'
import { AdminAttendancePanel } from './AdminAttendancePanel'
import { AdminAttendanceMutation } from './AdminAttendanceMutation'
import type { AttendanceEntry } from '../domain/adminAttendance'
import { MemberChangeHistory } from './MemberChangeHistory'
import { MemberChangePanel } from './MemberChangePanel'
import { MemberMembershipWorkspace, MemberSummaryHeading } from './MemberMembershipWorkspace'
import { formatPhoneNumber } from '../domain/phone'
import type { HistoryTab } from './MemberHistoryPanel'
import { TabsList, TabsTrigger } from '../components/ui/tabs'
import { Card } from '../components/ui/card'
import { Button } from '../components/ui/button'

const detailTabs = [
  { id: 'membership', label: '회원권', icon: CreditCard },
  { id: 'information', label: '회원 정보', icon: UserRound },
  { id: 'attendance', label: '출석', icon: CalendarCheck },
] as const

export type MemberDetailTab = (typeof detailTabs)[number]['id']

function membershipAvailability(member: ManagedMember) {
  if (!member.membership || member.status === 'none') return '등록된 회원권이 없습니다.'
  if (member.status === 'withdrawn') return '탈퇴 상태이며 이전 이용기간은 보존 기록입니다.'
  if (member.status === 'refunded') return '환불로 이용 중지됨 · 표시 기간은 보존 기록입니다.'
  if (member.status === 'expired' && member.membership.sessionsEndedOn)
    return `횟수 소진으로 ${member.membership.sessionsEndedOn}에 이용이 종료되었습니다.`
  if (member.status === 'expired' && hasExhaustedMembershipSessions(member.membership))
    return '남은 횟수가 없어 만료된 회원권입니다.'
  if (member.status === 'expired' && member.membership.terms?.type === 'sessions')
    return `만료 · 마지막 이용일 ${member.membership.endDate}`
  if (member.status === 'expired') return `${member.membership.endDate}에 만료된 기간입니다.`
  if (member.status === 'paused')
    return `마지막 이용일 ${member.membership.endDate} · 휴회 중에는 이용할 수 없습니다.`
  if (member.status === 'upcoming') {
    const next = member.membership.schedules?.[0] ?? member.membership
    return `${next.startDate}부터 ${next.endDate}까지 이용 가능 (시작 전)`
  }
}

function membershipEndLabel(membership: CurrentMembership) {
  if (membership.sessionsEndedOn) return '실제 이용 종료일'
  if (hasExhaustedMembershipSessions(membership)) return '계약 종료일'
  return '마지막 이용일'
}

/** 같은 회원의 탭 전환은 입력과 미확정 저장 요청을 유지하고 회원 변경 시 부모 키로 초기화한다. */
export function MemberDetailWorkspace({
  member,
  today,
  revision,
  onSaved,
  selectedTab,
  onTabChange,
  selectedHistoryTab,
  onHistoryTabChange,
}: {
  member: ManagedMember
  today: string
  revision: number
  onSaved: () => void
  selectedTab: MemberDetailTab
  onTabChange: (tab: MemberDetailTab) => void
  selectedHistoryTab: HistoryTab
  onHistoryTabChange: (tab: HistoryTab) => void
}) {
  const prefix = useId()
  const [informationOpen, setInformationOpen] = useState(false)
  const informationOpener = useRef<HTMLButtonElement>(null)
  const [attendanceRevision, setAttendanceRevision] = useState(0)
  const [attendanceWithdrawn, setAttendanceWithdrawn] = useState(false)
  const [attendanceAction, setAttendanceAction] = useState<{
    entry: AttendanceEntry
    opener: HTMLButtonElement
  }>()
  function closeAttendance() {
    const opener = attendanceAction?.opener
    setAttendanceAction(undefined)
    requestAnimationFrame(() => {
      if (opener?.isConnected && opener.getClientRects().length) {
        opener.focus()
        return
      }
      tabButtons.current.get('attendance')?.focus()
    })
  }
  const tabButtons = useRef(new Map<MemberDetailTab, HTMLButtonElement>())
  const scope = `${member.branchId}:${member.id}`
  const availability = membershipAvailability(member)
  const shownSchedule = member.membership?.schedules?.[0]
  const upcoming = member.status === 'upcoming' ? shownSchedule : undefined
  const nextSchedule = member.membership?.schedules?.find(
    (schedule) => schedule.startDate > today && schedule.id !== shownSchedule?.id,
  )
  const currentSchedule =
    member.status === 'active' || member.status === 'paused' ? shownSchedule : undefined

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
      <Card className="panel member-profile-summary" role="region" aria-label="회원 요약">
        <MemberSummaryHeading
          member={member}
          today={today}
          onSaved={onSaved}
          identity={
            <div className="member-summary-identity">
              <div>
                <div className="member-summary-title">
                  <h1 className="person-name">{member.name}</h1>
                  <AdminStatusBadge
                    status={member.status}
                    label={upcoming ? '시작 전' : undefined}
                  />
                </div>
                <p className="member-summary-phone">{formatPhoneNumber(member.phone)}</p>
                {availability && (
                  <InfoNotice className="member-summary-availability">
                    {availability}
                    {member.status === 'none' &&
                      member.withdrawnAt === null &&
                      member.currentPeriodVersion !== undefined && (
                        <>
                          <br /> 새 회원권을 등록할 수 있습니다.
                        </>
                      )}
                  </InfoNotice>
                )}
              </div>
            </div>
          }
          editAction={
            <Button
              className="member-summary-edit-trigger"
              size="lg"
              variant="outline"
              type="button"
              ref={informationOpener}
              disabled={member.withdrawnAt !== null}
              onClick={() => {
                selectTab('information', false)
                setInformationOpen(true)
              }}
            >
              회원 정보 수정
            </Button>
          }
        />
        <dl className="detail-list member-summary-grid">
          <div>
            <dt>등록일</dt>
            <dd>{member.registeredDate}</dd>
          </div>
          <div className="member-summary-note">
            <dt>메모</dt>
            <dd tabIndex={0}>{member.note || '—'}</dd>
          </div>
        </dl>
        {member.membership && (
          <div className="member-current-period">
            <h2>
              {member.status === 'withdrawn' ||
              member.status === 'refunded' ||
              member.status === 'expired'
                ? '기록된 이용기간'
                : '현재 이용기간'}
            </h2>
            <dl className="detail-list member-period-grid">
              <div>
                <dt>시작일</dt>
                <dd>{upcoming?.startDate ?? member.membership.startDate}</dd>
              </div>
              <div>
                <dt>
                  {member.membership.status === 'refunded'
                    ? '기존 마지막 이용일'
                    : membershipEndLabel(member.membership)}
                </dt>
                <dd>{upcoming?.endDate ?? member.membership.endDate}</dd>
              </div>
              {member.membership.status === 'refunded' && member.membership.refundEndedOn && (
                <div>
                  <dt>환불로 이용이 종료된 날짜</dt>
                  <dd>{member.membership.refundEndedOn}</dd>
                </div>
              )}
              <div>
                <dt>{member.membership.schedules ? '회원권 상품' : '최근 구매 상품'}</dt>
                <dd>{member.membership.productName}</dd>
              </div>
              {currentSchedule &&
                (currentSchedule.startDate !== member.membership.startDate ||
                  currentSchedule.endDate !== member.membership.endDate) && (
                  <div>
                    <dt>이 회원권의 적용 기간</dt>
                    <dd>
                      {currentSchedule.startDate} ~ {currentSchedule.endDate}
                    </dd>
                  </div>
                )}
              {nextSchedule && (
                <div className="member-next-period">
                  <dt>다음 회원권</dt>
                  <dd>
                    {nextSchedule.productName ?? '회원권'} · {nextSchedule.startDate}부터
                    {nextSchedule.weeklyAttendanceDays !== undefined &&
                      ` · 주 ${nextSchedule.weeklyAttendanceDays}일`}
                  </dd>
                </div>
              )}
              {upcoming?.weeklyAttendanceDays !== undefined && (
                <div>
                  <dt>이용 시작 후 주 출석 한도</dt>
                  <dd>
                    {upcoming.weeklyAttendanceDays === UNLIMITED_WEEKLY_ATTENDANCE_DAYS
                      ? '무제한'
                      : `주 ${upcoming.weeklyAttendanceDays}일`}
                  </dd>
                </div>
              )}
              {!upcoming &&
                member.membership.terms?.type === 'months' &&
                member.membership.attendedWeekDays !== undefined && (
                  <div>
                    <dt>이번 주 출석 (월~일)</dt>
                    <dd>
                      {member.membership.attendedWeekDays}일 ·{' '}
                      {member.membership.terms.weeklyAttendanceDays ===
                      UNLIMITED_WEEKLY_ATTENDANCE_DAYS
                        ? '무제한'
                        : `주 ${member.membership.terms.weeklyAttendanceDays}일 약정`}
                    </dd>
                  </div>
                )}
              {member.membership.terms?.type === 'sessions' && (
                <div>
                  <dt>남은 횟수</dt>
                  <dd>{member.membership.terms.remainingSessions}회</dd>
                </div>
              )}
            </dl>
          </div>
        )}
        {member.reservation?.type === 'membership' && (
          <div className="member-current-period">
            <h2>예약 회원권</h2>
            <dl className="detail-list member-period-grid">
              <div>
                <dt>{member.reservation.estimatedStart ? '예상 시작일' : '시작일'}</dt>
                <dd>{member.reservation.startDate}</dd>
              </div>
              {(!member.reservation.estimatedStart || member.reservation.fixedEnd) && (
                <div>
                  <dt>{member.reservation.fixedEnd ? '지정한 마지막 이용일' : '마지막 이용일'}</dt>
                  <dd>{member.reservation.endDate}</dd>
                </div>
              )}
              <div>
                <dt>회원권 상품</dt>
                <dd>{member.reservation.productName}</dd>
              </div>
            </dl>
            {member.reservation.estimatedStart && (
              <InfoNotice className="field-hint">
                현재권의 남은 횟수가 0회가 되면 예약권 시작일이 앞당겨질 수 있습니다.
              </InfoNotice>
            )}
          </div>
        )}
      </Card>
      {attendanceAction && (
        <AdminAttendanceMutation
          branchId={member.branchId}
          memberId={member.id}
          entry={attendanceAction.entry}
          onClose={closeAttendance}
          onSaved={() => setAttendanceRevision((value) => value + 1)}
          onWithdrawn={() => {
            setAttendanceWithdrawn(true)
            closeAttendance()
            setAttendanceRevision((value) => value + 1)
            onSaved()
          }}
        />
      )}
      <TabsList className="member-detail-tabs" role="tablist" aria-label="회원 상세 보기">
        {detailTabs.map((tab, index) => (
          <TabsTrigger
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
          </TabsTrigger>
        ))}
      </TabsList>
      <div
        className="member-detail-tabpanel"
        id={panelId('membership')}
        role="tabpanel"
        aria-labelledby={tabId('membership')}
        tabIndex={0}
        hidden={selectedTab !== 'membership'}
      >
        <MemberMembershipWorkspace
          member={member}
          today={today}
          onSaved={onSaved}
          selectedHistoryTab={selectedHistoryTab}
          onHistoryTabChange={onHistoryTabChange}
        />
      </div>
      <div
        className="member-detail-tabpanel"
        id={panelId('information')}
        role="tabpanel"
        aria-labelledby={tabId('information')}
        tabIndex={0}
        hidden={selectedTab !== 'information'}
      >
        {(informationOpen || member.withdrawnAt !== null) && (
          <MemberChangePanel
            key={`edit:${scope}:${member.version}`}
            member={member}
            openerRef={informationOpener}
            onClose={() => setInformationOpen(false)}
            onReload={onSaved}
          />
        )}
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
        <AdminAttendancePanel
          memberId={member.id}
          revision={revision + attendanceRevision}
          onCorrect={
            member.withdrawnAt || attendanceWithdrawn
              ? undefined
              : (entry, opener) => setAttendanceAction({ entry, opener })
          }
        />
      </div>
    </div>
  )
}
