import { expect, it, vi } from 'vitest'
import { consumeAdminLandingRedirect, createAdminLandingRedirect } from './adminLandingRedirect'

it('내부 이동 표식은 지점과 인증 세대가 일치하는 한 번만 사용할 수 있다', () => {
  const state = createAdminLandingRedirect('/admin/suwon', 4)
  expect(consumeAdminLandingRedirect('/admin/suwon', 4, state)).toBe(true)
  expect(consumeAdminLandingRedirect('/admin/suwon', 4, state)).toBe(false)
})

it('다른 지점이나 바뀐 인증 세대에는 표식을 사용할 수 없다', () => {
  const first = createAdminLandingRedirect('/admin/suwon', 4)
  expect(consumeAdminLandingRedirect('/admin/other', 4, first)).toBe(false)
  const second = createAdminLandingRedirect('/admin/suwon', 4)
  expect(consumeAdminLandingRedirect('/admin/suwon', 5, second)).toBe(false)
})

it('시간이 지난 내부 이동 표식은 사용할 수 없다', () => {
  vi.useFakeTimers()
  try {
    const state = createAdminLandingRedirect('/admin/suwon', 4)
    vi.advanceTimersByTime(10_001)
    expect(consumeAdminLandingRedirect('/admin/suwon', 4, state)).toBe(false)
  } finally {
    vi.useRealTimers()
  }
})
