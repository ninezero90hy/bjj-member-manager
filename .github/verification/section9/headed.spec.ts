import { expect, test, type Locator, type Page } from '@playwright/test'
import type { AdminSession } from '../../../src/domain/admin.ts'
import type { AdminDashboard } from '../../../src/domain/adminDashboard.ts'
import type { MemberList } from '../../../src/domain/memberManagement.ts'
import type { ManagedProduct } from '../../../src/domain/productManagement.ts'
import type { KioskDevice } from '../../../src/domain/kioskDevice.ts'

const BRANCH = { id: 'rouge-suwon', slug: 'suwon', name: '수원점' }
const TODAY = '2026-10-07'
const SESSION_TIMEOUT_MS = 15_000

const dashboard: AdminDashboard = {
  branchId: BRANCH.id,
  today: TODAY,
  expiryThrough: '2026-10-14',
  attendanceCount: 7,
  activeCount: 11,
  expiringCount: 0,
  members: [],
}

function directory(name: string): MemberList & { environment: 'test' } {
  return {
    branchId: BRANCH.id,
    today: TODAY,
    environment: 'test',
    members: [
      {
        id: 'synthetic-navigation-member',
        branchId: BRANCH.id,
        name,
        phone: '01000001234',
        belt: 'white',
        stripes: 0,
        registeredDate: TODAY,
        note: '',
        withdrawnAt: null,
        version: 1,
        status: 'none',
      },
    ],
  }
}

async function generalMenuBoxes(menu: Locator) {
  const names = ['도장 현황', '회원 관리', '출석 기록', '기본 설정']
  return Promise.all(
    names.map((name) => menu.getByRole('link', { name, exact: true }).boundingBox()),
  )
}

function gate() {
  let release: () => void = () => undefined
  const waiting = new Promise<void>((resolve) => {
    release = resolve
  })
  return { waiting, release }
}

async function authentication(page: Page) {
  const pending = gate()
  const session: AdminSession = {
    admin: {
      id: 'synthetic-navigation-admin',
      name: '가상 전환 관리자',
      email: 'navigation@example.test',
      role: 'branch_admin',
      version: 1,
    },
    dojos: [BRANCH],
    csrfToken: 'synthetic-navigation-csrf',
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
  }
  const state = { checks: 0, completed: 0, hold: false, abort: false, status: 200, session }
  await page.route('**/api/admin/auth/config', (route) =>
    route.fulfill({
      json: {
        enabled: true,
        configured: true,
        previewEnabled: false,
        clientId: 'synthetic-navigation-client',
      },
    }),
  )
  await page.route('**/api/admin/me', async (route) => {
    state.checks += 1
    if (state.hold) await pending.waiting
    if (state.abort) {
      await route.abort('internetdisconnected').catch(() => undefined)
      state.completed += 1
      return
    }
    const json: AdminSession | { code: string; message: string } =
      state.status === 200 ? state.session : { code: 'AUTH_FAILURE', message: '가상 인증 실패' }
    await route.fulfill({ status: state.status, json }).catch(() => undefined)
    state.completed += 1
  })
  return { state, release: pending.release }
}

async function settingsFixtures(page: Page) {
  const requests = { count: 0 }
  const products: { branchId: string; products: ManagedProduct[] } = {
    branchId: BRANCH.id,
    products: [],
  }
  const devices: { branchId: string; devices: KioskDevice[] } = {
    branchId: BRANCH.id,
    devices: [],
  }
  await page.route('**/api/admin/dojos/rouge-suwon/products', (route) => {
    requests.count += 1
    return route.fulfill({ json: products })
  })
  await page.route('**/api/admin/dojos/rouge-suwon/kiosk-devices', (route) => {
    requests.count += 1
    return route.fulfill({ json: devices })
  })
  return requests
}


test('실제 탭 전환 중 최신 메뉴 반복 입력은 한 번 처리된다', async ({ page, context }, testInfo) => {
  const fs = await import('node:fs/promises')
  const { execFile } = await import('node:child_process')
  const { promisify } = await import('node:util')
  const xdotool = promisify(execFile)
  const native = async (...args: string[]) => { await xdotool('xdotool', args, { timeout: 5000 }) }
  let other: Page | undefined
  const records: Array<Record<string, unknown>> = []
  const log = (event: Record<string, unknown>) => records.push({ at: Date.now(), ...event })
  const kind = (url: string) => {
    const pathname = new URL(url).pathname
    if (pathname === '/api/admin/me') return 'me'
    if (pathname === '/api/admin/auth/config') return 'config'
    if (pathname === '/api/admin/dojos/rouge-suwon/dashboard') return 'dashboard'
    if (pathname === '/api/admin/dojos/rouge-suwon/members') return 'members'
    if (pathname === '/api/admin/dojos/rouge-suwon/attendances/members') return 'attendance'
    return null
  }
  page.on('request', (request) => {
    const type = kind(request.url())
    if (type) log({ event: 'request', kind: type, method: request.method() })
  })
  page.on('response', (response) => {
    const type = kind(response.url())
    if (type) log({ event: 'response', kind: type, status: response.status() })
  })
  page.on('requestfailed', (request) => {
    const type = kind(request.url())
    if (type) log({ event: 'requestfailed', kind: type })
  })
  await page.addInitScript(() => {
    const events: Array<Record<string, unknown>> = []
    Object.assign(window, { __section9Events: events })
    const alias = (node: EventTarget | null) => {
      if (!(node instanceof Element)) return 'other'
      const anchor = node.closest('a')
      const path = anchor?.getAttribute('href')?.split(/[?#]/)[0]
      const known: Record<string, string> = {
        '/admin/suwon': 'dashboard', '/admin/suwon/members': 'members',
        '/admin/suwon/attendance': 'attendance', '/admin/suwon/settings': 'settings',
      }
      return path ? known[path] ?? 'other' : 'other'
    }
    for (const method of ['pushState', 'replaceState'] as const) {
      const original = history[method].bind(history)
      history[method] = (...args) => {
        original(...args)
        events.push({ at: Date.now(), event: method, historyLength: history.length })
      }
    }
    for (const type of ['pointerdown', 'pointerup', 'click', 'focus', 'blur', 'visibilitychange', 'popstate']) {
      window.addEventListener(type, (event) => {
        const target = event.target instanceof Element ? event.target : null
        const item: Record<string, unknown> = {
          at: Date.now(), event: type, target: alias(event.target),
          connected: target?.isConnected ?? null, trusted: event.isTrusted,
          visible: document.visibilityState, historyLength: history.length,
        }
        events.push(item)
        queueMicrotask(() => { item.defaultPrevented = event.defaultPrevented; item.connectedAfter = target?.isConnected ?? null })
      }, true)
    }
  })
  const auth = await authentication(page)
  let memberRequests = 0
  let attendanceRequests = 0
  await page.route('**/api/admin/dojos/rouge-suwon/dashboard', (route) => route.fulfill({ json: dashboard }))
  await page.route('**/api/admin/dojos/rouge-suwon/members?*', (route) => {
    memberRequests += 1
    return route.fulfill({ json: directory('가상 복귀 회원') })
  })
  await page.route('**/api/admin/dojos/rouge-suwon/attendances/members?*', (route) => {
    attendanceRequests += 1
    return route.abort()
  })
  const snapshot = async (stage: string) => {
    const state = await page.evaluate(async () => {
      try {
        const modulePath = '/src/services/adminSession.ts'
        const module = await import(/* @vite-ignore */ modulePath)
        const { mode, epoch } = module.adminSession.getSnapshot()
        return { mode, epoch }
      } catch { return { mode: 'unavailable', epoch: null } }
    })
    log({ event: 'snapshot', stage, ...state, historyLength: await page.evaluate(() => history.length) })
  }
  try {
    await page.goto('/admin/suwon')
    await expect(page.getByRole('article', { name: '오늘 출석 인원' })).toBeVisible()
    await page.evaluate(() => { document.title = 'SECTION9_NATIVE_TAB_PROOF' })
    const found = await xdotool('xdotool', ['search', '--onlyvisible', '--name', 'SECTION9_NATIVE_TAB_PROOF'], { timeout: 5000 })
    const windows = found.stdout.trim().split(/\s+/).filter(Boolean)
    expect(windows).toHaveLength(1)
    const windowId = windows[0]
    expect(windowId).toMatch(/^\d+$/)
    await native('windowactivate', '--sync', windowId)
    const initialActive = await xdotool('xdotool', ['getactivewindow'], { timeout: 5000 })
    expect(initialActive.stdout.trim()).toBe(windowId)
    const originalSession = await context.newCDPSession(page)
    const originalWindow = await originalSession.send('Browser.getWindowForTarget')
    await originalSession.detach()
    await expect.poll(() => auth.state.completed).toBe(auth.state.checks)
    await expect(page.getByRole('article', { name: '오늘 출석 인원' })).toBeVisible()
    await snapshot('initial')
    const checks = auth.state.checks
    auth.state.hold = true
    const created = context.waitForEvent('page', { timeout: 10000 })
    ;[other] = await Promise.all([created, native('key', '--clearmodifiers', 'ctrl+t')])
    const otherSession = await context.newCDPSession(other)
    const otherWindow = await otherSession.send('Browser.getWindowForTarget')
    await otherSession.detach()
    expect(otherWindow.windowId).toBe(originalWindow.windowId)
    log({ event: 'native-tab-same-window', confirmed: true })
    await expect.poll(() => page.evaluate(() => document.visibilityState)).toBe('hidden')
    await native('key', '--clearmodifiers', 'ctrl+Page_Up')
    const returningActive = await xdotool('xdotool', ['getactivewindow'], { timeout: 5000 })
    expect(returningActive.stdout.trim()).toBe(windowId)
    await expect.poll(() => page.evaluate(() => document.visibilityState)).toBe('visible')
    await expect.poll(() => auth.state.checks).toBe(checks + 1)
    await snapshot('waiting')
    const events = await page.evaluate(() => (window as unknown as { __section9Events: Array<Record<string, unknown>> }).__section9Events)
    expect(events.some((event) => event.event === 'visibilitychange' && event.visible === 'hidden' && event.trusted)).toBe(true)
    expect(events.some((event) => event.event === 'visibilitychange' && event.visible === 'visible' && event.trusted)).toBe(true)
    for (const name of ['회원 관리', '출석 기록', '회원 관리', '회원 관리']) {
      await page.getByRole('link', { name, exact: true }).click()
    }
    await expect(page).toHaveURL(/\/admin\/suwon$/)
    expect(memberRequests).toBe(0)
    expect(attendanceRequests).toBe(0)
    await expect(page.getByRole('article', { name: '오늘 출석 인원' })).toHaveCount(0)
    auth.release()
    await expect(page).toHaveURL(/\/admin\/suwon\/members$/)
    await expect(page.getByRole('cell', { name: '가상 복귀 회원', exact: true })).toBeVisible()
    await expect(page.getByRole('link', { name: '회원 관리', exact: true })).toHaveAttribute('aria-current', 'page')
    expect(memberRequests).toBe(1)
    expect(attendanceRequests).toBe(0)
    await snapshot('completed')
  } finally {
    auth.release()
    try {
      const events = await page.evaluate(() => (window as unknown as { __section9Events: Array<Record<string, unknown>> }).__section9Events ?? [])
      await fs.writeFile(testInfo.outputPath('sanitized-timeline.json'), JSON.stringify({ records, events }, null, 2))
    } finally { if (other) await other.close() }
  }
})
