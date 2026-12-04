import type { ReactNode } from 'react'
import type { MembershipStatus } from '../domain/types'
import { statusLabels } from '../config/statusLabels'
import { formatPhoneNumber } from '../domain/phone'
import { Badge } from './ui/badge'

/** 회원 작업 모달에서 긴 이름은 줄바꿈하고 전화번호는 한 묶음으로 표시한다. */
export function MemberDialogDescription({ name, phone }: { name: string; phone: string }) {
  return (
    <>
      {name}
      {' · '}
      <span className="member-dialog-phone">{formatPhoneNumber(phone)}</span>
    </>
  )
}

export function StatusBadge({ status }: { status: MembershipStatus }) {
  return <span className={`status-badge status-${status}`}>{statusLabels[status]}</span>
}

/** 관리자 회원 상태에 중립 공용 배지를 적용한다. */
export function AdminStatusBadge({ status }: { status: MembershipStatus }) {
  return <Badge className={`status-badge status-${status}`}>{statusLabels[status]}</Badge>
}

export function PageHeading({
  eyebrow,
  title,
  description,
  action,
}: {
  eyebrow: string
  title: string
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
