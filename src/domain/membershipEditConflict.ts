import type { ManagedMember } from './memberManagement'
import { hasExhaustedMembershipSessions, membershipPurchaseIsPaused } from './membership'

/** 최신 보호 조회로 동일 기간의 변경 자격을 판정한다. */
export function membershipEditConflict(
  originalPeriodId: string | undefined,
  latest: Pick<ManagedMember, 'withdrawnAt' | 'membership'>,
  today: string,
): 'withdrawn' | 'refunded' | 'expired' | 'paused' | undefined {
  if (latest.withdrawnAt) return 'withdrawn'
  const membership = latest.membership
  if (!membership || membership.id !== originalPeriodId) return undefined
  if (membership.status === 'refunded') return 'refunded'
  if (membership.endDate < today || hasExhaustedMembershipSessions(membership)) return 'expired'
  if (membershipPurchaseIsPaused(membership, today)) return 'paused'
  return undefined
}
