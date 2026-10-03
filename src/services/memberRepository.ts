import type { BranchPreviewData, Member } from '../domain/types.ts'

export type KioskMember = Pick<Member, 'id' | 'membership'> & { displayName: string }

export interface MemberRepository {
  snapshot(branchId: string): Promise<BranchPreviewData>
  list(branchId: string): Promise<Member[]>
  findById(branchId: string, id: string): Promise<Member | undefined>
  lookupForKiosk(branchId: string, lastFour: string): Promise<KioskMember[]>
}

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(path, { ...options, cache: 'no-store' })
  if (!response.ok) throw new Error('데이터 조회에 실패했습니다.')
  return response.json() as Promise<T>
}
const branchPath = (branchId: string) => `/api/preview/branches/${encodeURIComponent(branchId)}`

/** Read-only fictional preview API. GitHub credentials and the cache stay on the server. */
export const memberRepository: MemberRepository = {
  snapshot(branchId) {
    return request<BranchPreviewData>(branchPath(branchId))
  },
  async list(branchId) {
    return (await this.snapshot(branchId)).members
  },
  async findById(branchId, id) {
    return (await this.list(branchId)).find((member) => member.id === id)
  },
  lookupForKiosk(branchId, lastFour) {
    if (!/^\d{4}$/.test(lastFour)) return Promise.reject(new Error('번호 뒤 4자리를 입력해주세요.'))
    return request<KioskMember[]>(`${branchPath(branchId)}/kiosk`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lastFour }),
    })
  },
}
