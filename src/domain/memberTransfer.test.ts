import { expect, it } from 'vitest'
import {
  MEMBER_TRANSFER_HEADERS,
  reviewMemberImport,
  parseMemberSnapshot,
  memberTransferTable,
} from './memberTransfer'
const header = [...MEMBER_TRANSFER_HEADERS]
it('normalizes phones, retains leading zero and permits family rows while rejecting identical registrations', () => {
  const result = reviewMemberImport([
    header,
    ['', '가상가', '010-1111-1234', '2026-10-07', ''],
    ['', '가상나', '01011111234', '2026-10-07', ''],
    ['', '가상가', '01011111234', '2026-10-07', ''],
  ])
  expect(result[0].input?.phone).toBe('01011111234')
  expect(result[1].input?.name).toBe('가상나')
  expect(result[2].error).toContain('같은')
})
it('rejects IDs, numeric phone cells, invalid dates and unknown columns before import', () => {
  const rows = reviewMemberImport([
    header,
    ['existing', '가상', '01011111234', '2026-10-07', ''],
    ['', '가상', 1011111234, '2026-10-07', ''],
    ['', '가상', '01011111234', '2026-02-30', ''],
    ['', '가상', '01011111234', '2026-10-07', '', 'unsupported'],
  ])
  expect(rows.every((row) => row.error && !row.input)).toBe(true)
  expect(rows.map((row) => row.row)).toEqual([2, 3, 4, 5])
  expect(() => reviewMemberImport([['전화번호', '이름']])).toThrow()
  expect(() => reviewMemberImport([header])).toThrow()
  expect(() => reviewMemberImport([header, ...Array.from({ length: 501 }, () => [])])).toThrow()
})
it('verifies export branch, IDs and exact input shape without conflating shared phone numbers', () => {
  const first = {
    id: 'synthetic-first',
    name: '가상가',
    phone: '01011111234',
    registeredDate: '2026-10-07',
    note: '=SUM(1,2)',
  }
  const second = { ...first, id: 'synthetic-second', name: '가상나' }
  expect(
    memberTransferTable(
      parseMemberSnapshot({ branchId: 'suwon', members: [first, second] }, 'suwon').members,
    )[1],
  ).toEqual(['synthetic-first', '가상가', '01011111234', '2026-10-07', '=SUM(1,2)'])
  expect(() => parseMemberSnapshot({ branchId: 'other', members: [first] }, 'suwon')).toThrow()
  expect(() =>
    parseMemberSnapshot({ branchId: 'suwon', members: [first, first] }, 'suwon'),
  ).toThrow()
  expect(() =>
    parseMemberSnapshot(
      { branchId: 'suwon', members: [{ ...first, credential: 'private' }] },
      'suwon',
    ),
  ).toThrow()
})
