import type { AttendanceMembers } from './adminAttendance.ts'

export type AttendanceMemberFilters = { q: string; includeExpired: boolean }
export type AttendanceMember = AttendanceMembers['members'][number]
export type AttendanceMembersResult = AttendanceMembers
export type AttendanceMembersQueryResult = AttendanceMembers
