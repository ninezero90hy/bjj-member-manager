import { demoMembers } from '../domain/demo'
import { maskName, phoneLastFour } from '../domain/membership'
import type { Member } from '../domain/types'

export type KioskMember = Pick<Member, 'id' | 'membership'> & {
  displayName: string
}

/** Replace this adapter with an authenticated server API for real operation. */
export interface MemberRepository {
  list(): Promise<Member[]>
  findById(id: string): Promise<Member | undefined>
  lookupForKiosk(lastFour: string): Promise<KioskMember[]>
}

/** Fictional, read-only fixtures. No registration, check-in or remote storage. */
export const memberRepository: MemberRepository = {
  async list() {
    return structuredClone(demoMembers)
  },
  async findById(id) {
    return structuredClone(demoMembers.find((member) => member.id === id))
  },
  async lookupForKiosk(lastFour) {
    if (!/^\d{4}$/.test(lastFour)) throw new Error('번호 뒤 4자리를 입력해주세요.')
    return demoMembers
      .filter((member) => phoneLastFour(member.phone) === lastFour)
      .map((member) => ({
        id: member.id,
        displayName: maskName(member.name),
        membership: member.membership ? { ...member.membership } : undefined,
      }))
  },
}
