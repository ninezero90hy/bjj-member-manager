import type { AttendanceSummary } from './adminAttendance.ts'
import type { MemberList } from './memberManagement.ts'

export type AttendanceMember = {
  memberId: string
  name: string
  phoneLast4: string | null
  count: number
}

function compareMembers(left: AttendanceMember, right: AttendanceMember) {
  if (left.count !== right.count) return right.count - left.count
  if (left.name !== right.name) return left.name < right.name ? -1 : 1
  if (left.memberId === right.memberId) return 0
  return left.memberId < right.memberId ? -1 : 1
}

/** 성공한 같은 지점 회원 조회와 집계만 합쳐 등록 회원의 0회와 탈퇴 보존 기록을 구분한다. */
export function attendanceMembers(summary: AttendanceSummary, directory: MemberList) {
  if (summary.branchId !== directory.branchId)
    throw new RangeError('출석 회원의 지점을 확인해주세요.')
  const counts = new Map(summary.members.map((member) => [member.memberId, member]))
  const members = new Map<string, AttendanceMember>()
  for (const member of directory.members) {
    const count = counts.get(member.id)?.count ?? 0
    if (member.withdrawnAt !== null && count === 0) continue
    members.set(member.id, {
      memberId: member.id,
      name: member.name,
      phoneLast4: member.phone.slice(-4),
      count,
    })
  }
  for (const member of summary.members) {
    if (members.has(member.memberId)) continue
    members.set(member.memberId, {
      memberId: member.memberId,
      name: member.name,
      phoneLast4: null,
      count: member.count,
    })
  }
  return [...members.values()].sort(compareMembers)
}
