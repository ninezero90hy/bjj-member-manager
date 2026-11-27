import { expect, it } from 'vitest'
import {
  configureAdminRouteNavigation,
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
  expect(isAccessNoticeDestination({ focusFromAccessNotice: true })).toBe(true)
  expect(isAccessNoticeDestination({ focusFromAccessNotice: false })).toBe(false)
  expect(isAccessNoticeDestination(null)).toBe(false)
})
