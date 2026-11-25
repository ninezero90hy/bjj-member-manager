import { describe, expect, it } from 'vitest'
import type { AttendanceSummary } from './adminAttendance'
import { attendanceMembers } from './attendanceMembers'
import type { ManagedMember, MemberList } from './memberManagement'

const SUMMARY: AttendanceSummary = {
  branchId: 'synthetic-dojo',
  today: '2026-11-25',
  startDate: '2026-10-01',
  endDate: '2026-11-15',
  members: [
    { memberId: 'first', name: '김민준', count: 5, lastAttendanceDate: '2026-11-12' },
    { memberId: 'second', name: '김민준', count: 4, lastAttendanceDate: '2026-11-10' },
  ],
  totalAttendances: 9,
}

function member(id: string, withdrawnAt: string | null = null): ManagedMember {
  return {
    id,
    branchId: SUMMARY.branchId,
    name: '김민준',
    phone: '01000001234',
    belt: 'white',
    stripes: 0,
    note: '',
    registeredDate: '2024-01-01',
    withdrawnAt,
    version: 1,
    status: withdrawnAt ? 'withdrawn' : 'none',
  }
}

const DIRECTORY: MemberList = {
  branchId: SUMMARY.branchId,
  today: SUMMARY.today,
  members: [member('zero'), member('second'), member('first')],
}

describe('기간 출석 회원 목록', () => {
  it('같은 이름·전화 끝번호라도 회원 ID별 횟수와 정상 조회한 0회를 구분한다', () => {
    expect(attendanceMembers(SUMMARY, DIRECTORY)).toEqual([
      { memberId: 'first', name: '김민준', phoneLast4: '1234', count: 5 },
      { memberId: 'second', name: '김민준', phoneLast4: '1234', count: 4 },
      { memberId: 'zero', name: '김민준', phoneLast4: '1234', count: 0 },
    ])
  })

  it('탈퇴 회원은 기간 내 보존 기록이 있으면 포함하고 기록 없는 탈퇴 회원은 제외한다', () => {
    const directory: MemberList = {
      ...DIRECTORY,
      members: [
        member('first', '2026-11-20T00:00:00.000Z'),
        member('withdrawn-zero', '2026-11-20T00:00:00.000Z'),
      ],
    }
    expect(attendanceMembers(SUMMARY, directory)).toEqual([
      { memberId: 'first', name: '김민준', phoneLast4: '1234', count: 5 },
      { memberId: 'second', name: '김민준', phoneLast4: null, count: 4 },
    ])
  })

  it('현재 회원 명단에 없는 집계의 보존 기록도 이름·ID·횟수를 유지한다', () => {
    expect(attendanceMembers(SUMMARY, { ...DIRECTORY, members: [] })).toEqual([
      { memberId: 'first', name: '김민준', phoneLast4: null, count: 5 },
      { memberId: 'second', name: '김민준', phoneLast4: null, count: 4 },
    ])
  })

  it('정상 조회한 빈 집계에서 등록 회원 전체를 0회로 표시하고 원본은 바꾸지 않는다', () => {
    const summary: AttendanceSummary = { ...SUMMARY, members: [], totalAttendances: 0 }
    const rows = attendanceMembers(summary, DIRECTORY)
    expect(rows.map((row) => [row.memberId, row.count])).toEqual([
      ['first', 0],
      ['second', 0],
      ['zero', 0],
    ])
    expect(DIRECTORY.members.map((row) => row.id)).toEqual(['zero', 'second', 'first'])
    expect(SUMMARY.members.map((row) => row.count)).toEqual([5, 4])
  })

  it('서로 다른 지점의 성공 목록도 출석 집계와 합치지 않는다', () => {
    expect(() => attendanceMembers(SUMMARY, { ...DIRECTORY, branchId: 'other-dojo' })).toThrow(
      '지점',
    )
  })
})
