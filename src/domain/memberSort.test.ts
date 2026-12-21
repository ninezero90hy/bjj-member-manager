import { describe, expect, it } from 'vitest'
import {
  effectiveMemberSort,
  parseSortFields,
  sortAvailable,
  sortEndDate,
  sortMembers,
} from './memberSort'

describe('관리자 회원 정렬', () => {
  const members = [
    {
      id: 'b',
      name: '김가',
      registeredDate: '2020-01-01',
      updatedAt: '2024-01-01T00:00:00Z',
      lastAttendanceDate: null,
      attendanceCount: 0,
      endDate: '2024-01-01',
    },
    {
      id: 'a',
      name: '김가',
      registeredDate: '2024-01-01',
      updatedAt: '2024-01-03T00:00:00Z',
      lastAttendanceDate: '2024-01-02',
      attendanceCount: 2,
      endDate: '2024-01-10',
    },
    {
      id: 'c',
      name: 'Anna',
      registeredDate: '2024-01-01',
      updatedAt: '2024-01-02T00:00:00Z',
      lastAttendanceDate: '2023-12-01',
      attendanceCount: 1,
      endDate: null,
    },
  ]
  it('기본 배열을 보존하고 출석 없음과 만료된 기간은 끝에 둔다', () => {
    expect(sortMembers(members, 'default', '2024-01-02')).toBe(members)
    expect(sortMembers(members, 'recent', '2024-01-02').map((m) => m.id)).toEqual(['a', 'c', 'b'])
    expect(sortMembers(members, 'oldest', '2024-01-02').map((m) => m.id)).toEqual(['c', 'a', 'b'])
    expect(sortMembers(members, 'expiry', '2024-01-02').map((m) => m.id)[0]).toBe('a')
    expect(members.map((m) => m.id)).toEqual(['b', 'a', 'c'])
  })
  it('동일 이름의 날짜와 횟수 동률을 ID로 결정한다', () => {
    const tied = [
      { ...members[0], id: 'b' },
      { ...members[0], id: 'a' },
    ]
    for (const sort of ['registered', 'updated', 'recent', 'count', 'name'] as const)
      expect(sortMembers(tied, sort, '2024-01-02').map((m) => m.id)).toEqual(['a', 'b'])
  })
  it('누락 또는 잘못된 응답과 0일 또는 출석 기록 없음을 구별한다', () => {
    const good = parseSortFields({
      registeredDate: '2024-01-01',
      lastAttendanceDate: null,
      attendanceCount: 0,
    })
    const bad = parseSortFields({
      registeredDate: '2024-02-31',
      lastAttendanceDate: 'bad',
      attendanceCount: -1,
    })
    expect(good).toEqual({
      registeredDate: '2024-01-01',
      lastAttendanceDate: null,
      attendanceCount: 0,
    })
    expect(bad).toEqual({})
    const rows = [
      { id: 'a', name: 'A', ...good },
      { id: 'b', name: 'B', ...bad },
    ]
    expect(sortAvailable(rows, 'count')).toBe(false)
    expect(effectiveMemberSort(rows, 'recent')).toBe('default')
    expect(effectiveMemberSort(rows, 'count')).toBe('default')
    expect(effectiveMemberSort(rows, 'expiry', { attendance: true })).toBe('default')
    expect(sortMembers(rows, 'count', '2024-01-01')).toBe(rows)
  })
})

it('만료 임박 정렬은 오늘을 포함하는 환불·탈퇴되지 않은 현재 기간만 사용한다', () => {
  const today = '2024-01-02'
  const membership = { status: 'active' as const, startDate: today, endDate: today }
  expect(sortEndDate({ membership }, today)).toBe(today)
  expect(
    sortEndDate({ membership: { ...membership, startDate: '2024-01-03' } }, today),
  ).toBeUndefined()
  expect(
    sortEndDate({ membership: { ...membership, endDate: '2024-01-01' } }, today),
  ).toBeUndefined()
  expect(sortEndDate({ membership: { ...membership, status: 'refunded' } }, today)).toBeUndefined()
  expect(sortEndDate({ membership, withdrawnAt: '2024-01-02T01:00:00Z' }, today)).toBeUndefined()
})

it('#292 만료 임박순에서는 소진·이관 0회를 날짜 만료와 함께 뒤에서 이름순으로 정렬한다', () => {
  const today = '2026-12-13'
  const base = { status: 'active' as const, startDate: '2026-12-01' }
  const rows = [
    {
      id: 'exhausted',
      name: '다정',
      membership: {
        ...base,
        endDate: today,
        terms: { type: 'sessions' as const, remainingSessions: 0 },
      },
    },
    { id: 'expired', name: '나정', membership: { ...base, endDate: '2026-12-12' } },
    {
      id: 'imported',
      name: '가정',
      membership: {
        ...base,
        endDate: '2026-12-31',
        terms: { type: 'sessions' as const, remainingSessions: 0 },
      },
    },
    { id: 'missing', name: '라정' },
    { id: 'active-later', name: '한별', membership: { ...base, endDate: '2026-12-23' } },
    { id: 'later-tie-z', name: '가나다', membership: { ...base, endDate: '2026-12-23' } },
    { id: 'later-tie-a', name: '가나다', membership: { ...base, endDate: '2026-12-23' } },
    {
      id: 'active-earlier',
      name: '하람',
      membership: {
        ...base,
        endDate: today,
        terms: { type: 'sessions' as const, remainingSessions: 1 },
      },
    },
  ]
  const sortable = rows.map((row) => ({ ...row, endDate: sortEndDate(row, today) }))
  expect(sortMembers(sortable, 'expiry', today).map(({ id }) => id)).toEqual([
    'active-earlier',
    'later-tie-a',
    'later-tie-z',
    'active-later',
    'imported',
    'expired',
    'exhausted',
    'missing',
  ])
})
