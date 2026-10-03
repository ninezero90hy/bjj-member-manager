import { branches } from '../config/branches'
import { demoMembers } from '../domain/demo'
import { maskName, phoneLastFour } from '../domain/membership'
import type { Member } from '../domain/types'

export type KioskMember = Pick<Member, 'id' | 'membership'> & {
  displayName: string
}

/** Replace this adapter with an authenticated server API for real operation. */
export interface MemberRepository {
  list(branchId: string): Promise<Member[]>
  findById(branchId: string, id: string): Promise<Member | undefined>
  lookupForKiosk(branchId: string, lastFour: string): Promise<KioskMember[]>
}

function membersForBranch(branchId: string) {
  if (!branches.some((branch) => branch.id === branchId))
    throw new Error('등록되지 않은 지점입니다.')
  return demoMembers.filter((member) => member.branchId === branchId)
}

/** Fictional, read-only fixtures. No registration, check-in or remote storage. */
export const memberRepository: MemberRepository = {
  async list(branchId) {
    return structuredClone(membersForBranch(branchId))
  },
  async findById(branchId, id) {
    return structuredClone(membersForBranch(branchId).find((member) => member.id === id))
  },
  async lookupForKiosk(branchId, lastFour) {
    if (!/^\d{4}$/.test(lastFour)) throw new Error('번호 뒤 4자리를 입력해주세요.')
    return membersForBranch(branchId)
      .filter((member) => phoneLastFour(member.phone) === lastFour)
      .map((member) => ({
        id: member.id,
        displayName: maskName(member.name),
        membership: member.membership ? { ...member.membership } : undefined,
      }))
  },
}
