import type { ManagedMember } from '../domain/memberManagement'
import { memberManagement } from '../services/memberManagement'
import { useAdminMutation } from './useAdminMutation'

/** 공통 CONFLICT는 저장에 사용한 회원과 이용기간 버전을 재조회해 확인한다. */
export function useMemberAdminMutation(member: ManagedMember, includePeriod = true) {
  return useAdminMutation(async (version, signal) => {
    const { member: latest } = await memberManagement.find(
      member.branchId,
      member.id,
      version,
      signal,
    )
    return (
      latest.version !== member.version ||
      (includePeriod &&
        (latest.membership?.id !== member.membership?.id ||
          latest.currentPeriodVersion !== member.currentPeriodVersion))
    )
  })
}
