import type { AttendanceEntry } from '../domain/adminAttendance'
import { loadAdminAttendance } from '../services/adminAttendance'
import { useAdminMutation } from './useAdminMutation'

export function useAttendanceAdminMutation(
  branchId: string,
  memberId: string,
  entry: AttendanceEntry,
) {
  return useAdminMutation(async (version, signal) => {
    const { entries } = await loadAdminAttendance(branchId, memberId, null, version, signal)
    const latest = entries.find(({ id }) => id === entry.id)
    return latest?.refundedMembership === true || latest?.version !== entry.version
  })
}
