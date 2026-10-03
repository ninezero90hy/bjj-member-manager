import type { ReactNode } from 'react'
import type { MembershipStatus } from '../domain/types'
import { statusLabels } from '../config/statusLabels'

export function StatusBadge({ status }: { status: MembershipStatus }) {
  return <span className={`status-badge status-${status}`}>{statusLabels[status]}</span>
}

export function PageHeading({
  eyebrow,
  title,
  description,
  action,
}: {
  eyebrow: string
  title: string
  description: string
  action?: ReactNode
}) {
  return (
    <div className="page-heading">
      <div>
        <p className="eyebrow">{eyebrow}</p>
        <h1>{title}</h1>
        <p className="page-description">{description}</p>
      </div>
      {action}
    </div>
  )
}

export function EmptyState({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="empty-state">
      <h2>{title}</h2>
      <p>{children}</p>
    </div>
  )
}
