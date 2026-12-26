import { useId, useRef, useState, type KeyboardEvent } from 'react'
import { Card } from '../components/ui/card'
import { TabsList, TabsTrigger } from '../components/ui/tabs'
import { EmptyState } from '../components/shared'
import type { RecentlyExpiredMember } from '../domain/adminDashboard'
import { dashboardRecentExpiryRange } from '../domain/membership'
import { DashboardExpiryTable } from './DashboardExpiryTable'

type MembershipType = RecentlyExpiredMember['membershipType']
const TABS = [
  { id: 'months', label: '개월권' },
  { id: 'sessions', label: '횟수권' },
] as const

type Props = {
  members: RecentlyExpiredMember[]
  today: string
  adminPath: string
  pending: boolean
}

/** 최근 만료 영역 안에서만 회원권 유형을 전환한다. */
export function DashboardRecentExpiryPanel({ members, today, adminPath, pending }: Props) {
  const prefix = useId()
  const [selected, setSelected] = useState<MembershipType>('months')
  const buttons = useRef(new Map<MembershipType, HTMLButtonElement>())
  const { from, through } = dashboardRecentExpiryRange(today)
  const visibleMembers = members.filter((member) => member.membershipType === selected)
  const panelId = `${prefix}-panel`

  function moveFocus(event: KeyboardEvent<HTMLButtonElement>, type: MembershipType) {
    const targets: Record<string, MembershipType> = {
      ArrowLeft: type === 'months' ? 'sessions' : 'months',
      ArrowRight: type === 'months' ? 'sessions' : 'months',
      Home: 'months',
      End: 'sessions',
    }
    const target = targets[event.key]
    if (!target) return
    event.preventDefault()
    setSelected(target)
    buttons.current.get(target)?.focus()
  }

  return (
    <Card asChild>
      <section
        className="panel dashboard-expiry-panel dashboard-recent-expiry-panel"
        aria-label="최근 만료"
        aria-busy={pending}
      >
        <div className="section-heading">
          <div>
            <h2>최근 만료</h2>
            <p className="dashboard-expiry-range">
              {from} ~ {through} · 최근 30일
            </p>
          </div>
        </div>
        <TabsList
          role="tablist"
          className="dashboard-expiry-tabs"
          aria-label="최근 만료 회원권 유형"
        >
          {TABS.map(({ id, label }) => (
            <TabsTrigger
              key={id}
              ref={(button) => {
                if (button) {
                  buttons.current.set(id, button)
                  return
                }
                buttons.current.delete(id)
              }}
              id={`${prefix}-${id}`}
              type="button"
              role="tab"
              aria-controls={panelId}
              aria-selected={selected === id}
              tabIndex={selected === id ? 0 : -1}
              onClick={() => setSelected(id)}
              onKeyDown={(event) => moveFocus(event, id)}
            >
              {label}
            </TabsTrigger>
          ))}
        </TabsList>
        <div id={panelId} role="tabpanel" aria-labelledby={`${prefix}-${selected}`} tabIndex={0}>
          {visibleMembers.length === 0 ? (
            <EmptyState title="최근 30일 내 만료된 회원이 없습니다" />
          ) : (
            <div
              key={selected}
              className="dashboard-recent-expiry-list"
              data-admin-list="dashboard-recent"
              data-admin-list-fit
            >
              <DashboardExpiryTable
                members={visibleMembers}
                today={today}
                adminPath={adminPath}
                recent
              />
            </div>
          )}
        </div>
      </section>
    </Card>
  )
}
