import type { AttendanceSummary } from '../domain/adminAttendance'
import { attendanceMembers } from '../domain/attendanceMembers'
import { memberManagement } from './memberManagement'

/** 현재 지점 권한을 검사하는 회원 API가 성공한 뒤에만 출석이 없는 회원을 0회로 연결한다. */
export async function loadAttendanceMembers(
  summary: AttendanceSummary,
  version: number,
  signal?: AbortSignal,
) {
  const directory = await memberManagement.list(
    summary.branchId,
    { q: '', status: 'all' },
    version,
    signal,
  )
  signal?.throwIfAborted()
  return attendanceMembers(summary, directory)
}
