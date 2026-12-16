import type { ManagedMember } from '../domain/memberManagement'
import { memberManagement } from '../services/memberManagement'
import { membershipEditConflict } from '../domain/membershipEditConflict'
import { useAdminMutation } from './useAdminMutation'

/** 공통 CONFLICT는 저장에 사용한 회원과 이용기간 버전을 재조회해 확인한다. */
export function useMemberAdminMutation(
  member: ManagedMember,
  includePeriod = true,
  detectIneligible: boolean | 'sessions' = false,
) {
  return useAdminMutation(async (version, signal) => {
    const { member: latest, today } = await memberManagement.find(
      member.branchId,
      member.id,
      version,
      signal,
    )
    if (latest.withdrawnAt && !member.withdrawnAt) return 'withdrawn'
    if (detectIneligible) {
      const conflict = membershipEditConflict(member.membership?.id, latest, today)
      if (conflict === 'expired' && detectIneligible === 'sessions') return 'expired-sessions'
      if (conflict) return conflict
    }
    return (
      latest.version !== member.version ||
      (includePeriod &&
        (latest.membership?.id !== member.membership?.id ||
          latest.currentPeriodVersion !== member.currentPeriodVersion))
    )
  })
}
