import type { AttendanceEntry } from '../domain/adminAttendance'
import { loadAdminAttendance } from '../services/adminAttendance'
import { useAdminMutation } from './useAdminMutation'

export function useAttendanceAdminMutation(
  branchId: string,
  memberId: string,
  entry: AttendanceEntry,
) {
  return useAdminMutation(async (version, signal) => {
    const { entries } = await loadAdminAttendance(
      branchId,
      memberId,
      entry.attendanceDate,
      version,
      signal,
    )
    return entries.find(({ id }) => id === entry.id)?.version !== entry.version
  })
}
