import { afterEach, expect, it } from 'vitest'
import {
  beginMemberFilterNavigation,
  clearMemberFilterNavigation,
  isMemberFilterNavigation,
} from './adminInPageNavigation'

afterEach(clearMemberFilterNavigation)

it('화면 안 목록 입력만 해당 경로와 검색에 일회성으로 적용한다', () => {
  const path = '/admin/suwon/members'
  const state = beginMemberFilterNavigation(path, '?q=abc')
  const location = { pathname: path, search: '?q=abc', state }
  expect(isMemberFilterNavigation(path, location)).toBe(true)
  expect(isMemberFilterNavigation('/admin/gwangju/members', location)).toBe(false)
  expect(isMemberFilterNavigation(path, { ...location, search: '?q=other' })).toBe(false)
  expect(isMemberFilterNavigation(path, { ...location, pathname: `${path}/member` })).toBe(false)
  clearMemberFilterNavigation()
  expect(isMemberFilterNavigation(path, location)).toBe(false)
})

it('새 입력은 이전 의도를 폐기한다', () => {
  const path = '/admin/suwon/members'
  const previous = beginMemberFilterNavigation(path, '?q=a')
  const latest = beginMemberFilterNavigation(path, '?q=ab')
  expect(isMemberFilterNavigation(path, { pathname: path, search: '?q=a', state: previous })).toBe(
    false,
  )
  expect(isMemberFilterNavigation(path, { pathname: path, search: '?q=ab', state: latest })).toBe(
    true,
  )
})
