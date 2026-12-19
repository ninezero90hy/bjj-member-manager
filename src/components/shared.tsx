import type { ReactNode } from 'react'
import type { MembershipContractTerms, MembershipStatus } from '../domain/types'
import { statusLabels } from '../config/statusLabels'
import { formatPhoneNumber } from '../domain/phone'
import { BusinessStatusBadge, type BusinessStatusTone } from './ui/badge'

export function PersonNameDescription({ name, children }: { name: string; children: ReactNode }) {
  return (
    <span className="person-name-description">
      <span className="person-name">{name}</span>
      <span>{' · '}</span>
      {children}
    </span>
  )
}

export function MemberDialogDescription({ name, phone }: { name: string; phone: string }) {
  return (
    <PersonNameDescription name={name}>
      <span className="member-dialog-phone">{formatPhoneNumber(phone)}</span>
    </PersonNameDescription>
  )
}

export function StatusBadge({ status }: { status: MembershipStatus }) {
  return <span className={`status-badge status-${status}`}>{statusLabels[status]}</span>
}

const membershipStatusTones: Record<MembershipStatus | 'withdrawn', BusinessStatusTone> = {
  active: 'positive',
  expired: 'warning',
  paused: 'warning',
  upcoming: 'info',
  none: 'neutral',
  refunded: 'negative',
  withdrawn: 'neutral',
}

export function AdminStatusBadge({ status }: { status: MembershipStatus | 'withdrawn' }) {
  return (
    <BusinessStatusBadge tone={membershipStatusTones[status]}>
      {status === 'withdrawn' ? '탈퇴' : statusLabels[status]}
    </BusinessStatusBadge>
  )
}

export function MemberDirectoryStatus({
  status,
  terms,
}: {
  status: MembershipStatus | 'withdrawn'
  terms?: MembershipContractTerms
}) {
  return (
    <span className="member-directory-status">
      <AdminStatusBadge status={status} />
      {terms?.type === 'sessions' && <span>남은 {terms.remainingSessions}회</span>}
    </span>
  )
}

export function PageHeading({
  eyebrow,
  title,
  description,
  action,
}: {
  eyebrow: string
  title: ReactNode
  description?: string
  action?: ReactNode
}) {
  return (
    <div className="page-heading">
      <div>
        <p className="eyebrow">{eyebrow}</p>
        <h1>{title}</h1>
        {description && <p className="page-description">{description}</p>}
      </div>
      {action}
    </div>
  )
}

export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty-state">
      <h2>{title}</h2>
      {children && <p>{children}</p>}
    </div>
  )
}
