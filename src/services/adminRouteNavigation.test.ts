import { expect, it } from 'vitest'
import { ADMIN_BRANCH_ROUTE_ID } from '../config/adminNavigation'
import {
  configureAdminRouteNavigation,
  getAdminNavigationBranchSlug,
  isAccessNoticeDestination,
  isAdminNavigation,
} from './adminRouteNavigation'

it('Router와 같은 대소문자 및 디코딩 규칙으로 보호 목적지를 판별한다', () => {
  configureAdminRouteNavigation([
    {
      id: 'root',
      children: [
        {
          id: 'admin-auth',
          children: [
            { path: '/admin' },
            {
              id: ADMIN_BRANCH_ROUTE_ID,
              path: '/admin/:branchSlug',
              children: [
                { index: true },
                { path: 'members' },
                { path: 'members/:memberId' },
                { path: 'attendance' },
              ],
            },
            { path: '/admin/accounts' },
          ],
        },
        { path: '/kiosk/:branchSlug' },
        { path: '*' },
      ],
    },
  ])
  const navigation = (pathname: string) => ({
    state: 'loading',
    location: { pathname, search: '', hash: '', state: null, key: 'test' },
  })
  expect(isAdminNavigation(navigation('/AdMiN/suwon/members'))).toBe(true)
  expect(isAdminNavigation(navigation('/%61dmin/suwon/members'))).toBe(true)
  expect(isAdminNavigation(navigation('/administer'))).toBe(false)
  expect(isAdminNavigation(navigation('/kiosk/suwon'))).toBe(false)
  expect(isAdminNavigation({ state: 'idle' })).toBe(false)
  expect(isAdminNavigation({ state: 'loading' })).toBe(false)
  expect(getAdminNavigationBranchSlug(navigation('/%61dmin/%67wangju/attendance'))).toBe('gwangju')
  expect(getAdminNavigationBranchSlug(navigation('/AdMiN/suwon/members'))).toBe('suwon')
  expect(getAdminNavigationBranchSlug(navigation('/admin/accounts'))).toBeUndefined()
  expect(getAdminNavigationBranchSlug(navigation('/kiosk/suwon'))).toBeUndefined()
  expect(getAdminNavigationBranchSlug(navigation('/admin/unassigned/unknown'))).toBeUndefined()
  expect(getAdminNavigationBranchSlug({ state: 'idle' })).toBeUndefined()
  expect(getAdminNavigationBranchSlug({ state: 'loading' })).toBeUndefined()
  expect(isAccessNoticeDestination({ focusFromAccessNotice: true })).toBe(true)
  expect(isAccessNoticeDestination({ focusFromAccessNotice: false })).toBe(false)
  expect(isAccessNoticeDestination(null)).toBe(false)
})
