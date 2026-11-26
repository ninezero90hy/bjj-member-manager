import { spawn, execFile } from 'node:child_process'
import { randomBytes, randomUUID, createHash } from 'node:crypto'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { getPlatformProxy } from 'wrangler'
import type { D1Database } from '@cloudflare/workers-types'
import { chromium } from '@playwright/test'
import { seedDatabaseFixtures } from '../../../scripts/database/fixtures.ts'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const proofDir = fileURLToPath(new URL('./', import.meta.url))
const port = Number(process.env.SECTION9_PORT || 5189)
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('invalid local port')
const origin = `http://127.0.0.1:${port}`
const smoke = process.argv.includes('--smoke')
const temp = await mkdtemp(join(proofDir, 'run-'))
const statePath = join(temp, 'state')
const configPath = join(temp, 'wrangler.json')
const envFile = join(root, '.env.worker.example')
const credentials = [randomBytes(32).toString('base64url'), randomBytes(32).toString('base64url')]
const hash = (s: string) => createHash('sha256').update(s).digest('hex')
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const check = (condition: unknown, label: string) => { if (!condition) throw new Error(label) }
const run = promisify(execFile)
let phase = 'setup'
let server: ReturnType<typeof spawn> | undefined
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined
let expiry = 0
try {
  await writeFile(configPath, JSON.stringify({
    name: 'section9-isolated-test', main: join(root, 'workers/index.ts'), compatibility_date: '2026-10-04', workers_dev: false, preview_urls: false,
    vars: { APP_ENV: 'test', PREVIEW_ENABLED: 'false', AUTH_ENABLED: 'true', GOOGLE_CLIENT_ID: 'synthetic-test.apps.googleusercontent.com', AUTH_ORIGIN: origin, TEST_TODAY: '2026-10-05' },
    d1_databases: [{ binding: 'DB', database_name: 'section9-isolated-test', database_id: randomUUID(), migrations_dir: join(root, 'migrations'), remote: false }],
  }))
  await run(process.execPath, [join(root, 'node_modules/wrangler/bin/wrangler.js'), 'd1', 'migrations', 'apply', 'DB', '--config', configPath, '--env-file', envFile, '--local', '--persist-to', statePath], { cwd: root, timeout: 60_000 })
  const platform = await getPlatformProxy<{ DB: D1Database }>({ configPath, envFiles: [envFile], persist: { path: join(statePath, 'v3') }, remoteBindings: false })
  try {
    const db = platform.env.DB
    await seedDatabaseFixtures(db, 'test')
    const now = new Date().toISOString()
    expiry = Date.now() + (smoke ? 12_000 : 60_000)
    await db.batch([
      db.prepare('INSERT INTO admins (id, google_sub, role, created_at, updated_at, email, display_name) VALUES (?, ?, ?, ?, ?, ?, ?)').bind('section9-test-admin', 'section9-test-sub', 'branch_admin', now, now, 'section9@example.test', '가상 관리자'),
      db.prepare('INSERT INTO admin_dojo_permissions (admin_id, dojo_id, created_at) VALUES (?, ?, ?)').bind('section9-test-admin', 'rouge-suwon', now),
      ...credentials.map((credential, i) => db.prepare('INSERT INTO admin_sessions (id, admin_id, credential_hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?)').bind(`section9-test-session-${i}`, 'section9-test-admin', hash(credential), now, new Date(i === 0 ? Date.now() + 3_600_000 : expiry).toISOString())),
    ])
  } finally { await platform.dispose() }
  phase = 'vite-start'
  server = spawn(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), '--config', join(proofDir, 'real-vite.config.ts'), '--host', '127.0.0.1', '--port', String(port), '--strictPort'], {
    cwd: root, stdio: 'ignore', env: { ...process.env, SECTION9_CONFIG: configPath, SECTION9_STATE: statePath, CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV: 'false' },
  })
  for (let attempt = 0; attempt < 120; attempt++) {
    if (server.exitCode !== null) throw new Error('vite exited')
    try { if ((await fetch(`${origin}/api/admin/auth/config`)).ok) break } catch { /* waiting */ }
    if (attempt === 119) throw new Error('vite timeout')
    await wait(500)
  }
  const getMe = (credential: string) => fetch(`${origin}/api/admin/me`, { headers: { Cookie: `bjj_admin=${credential}`, 'X-Bjj-Request': '1' } })
  phase = 'server-session'
  const config = await (await fetch(`${origin}/api/admin/auth/config`)).json() as { enabled?: boolean; configured?: boolean }
  check(config.enabled && config.configured, 'test auth configuration')
  const initial = await getMe(credentials[0])
  check(initial.status === 200, 'server me initial')
  const initialBody = await initial.json() as { csrfToken?: string }
  check(typeof initialBody.csrfToken === 'string', 'server csrf missing')
  if (smoke) {
    const expiredInitial = await getMe(credentials[1])
    check(expiredInitial.status === 200, 'expiry initial')
    const logout = await fetch(`${origin}/api/admin/auth/logout`, { method: 'POST', headers: { Origin: origin, Cookie: `bjj_admin=${credentials[0]}`, 'X-CSRF-Token': initialBody.csrfToken! } })
    check(logout.status === 204, 'logout status')
    check((await getMe(credentials[0])).status === 401, 'revoked session status')
    await wait(Math.max(0, expiry - Date.now()) + 500)
    check((await getMe(credentials[1])).status === 401, 'expired session status')
    console.log('격리 실제 HTTP: 최초 200, 로그아웃 204, 폐기 401, 시간 경과 만료 401')
  } else {
    phase = 'browser-launch'
    browser = await chromium.launch({ headless: !process.argv.includes('--headed') })
    for (const scenario of ['logout', 'expired'] as const) {
      phase = `browser-${scenario}`
      const context = await browser.newContext({ viewport: { width: 1280, height: 900 } })
      const page = await context.newPage()
      const other = await context.newPage()
      try {
        await context.addCookies([{ name: 'bjj_admin', value: credentials[scenario === 'logout' ? 0 : 1], url: origin, httpOnly: true, sameSite: 'Lax' }])
        let delayed = false
        let resolveGate = () => {}
        const gate = new Promise<void>((resolve) => { resolveGate = resolve })
        let meRequests = 0
        let memberRequests = 0
        let businessWrites = 0
        let responseStatus = 0
        page.on('request', (request) => {
          const path = new URL(request.url()).pathname
          if (path === '/api/admin/dojos/rouge-suwon/members' && request.method() === 'GET') memberRequests++
          if (path.startsWith('/api/admin/dojos/') && request.method() !== 'GET') businessWrites++
        })
        await page.route('**/api/admin/me', async (route) => {
          meRequests++
          if (delayed) await gate
          const response = await route.fetch()
          if (delayed) responseStatus = response.status()
          await route.fulfill({ response }).catch(() => undefined)
        })
        await page.goto(`${origin}/admin/suwon`)
        await page.getByRole('article', { name: '오늘 출석 인원' }).waitFor()
        const session = await page.evaluate(async () => {
          const response = await fetch('/api/admin/me', { headers: { 'X-Bjj-Request': '1' } })
          if (!response.ok) throw new Error('session read failed')
          const value: { csrfToken: string } = await response.json()
          return value.csrfToken
        })
        await other.goto(`${origin}/kiosk`)
        if (scenario === 'logout') {
          const status = await other.evaluate(async (csrf) => (await fetch('/api/admin/auth/logout', { method: 'POST', headers: { 'X-CSRF-Token': csrf } })).status, session)
          check(status === 204, 'other tab logout')
        }
        if (scenario === 'expired') await wait(Math.max(0, expiry - Date.now()) + 500)
        const before = meRequests
        delayed = true
        // Explicitly synthetic: server/D1 boundary is real, OS tab focus is not asserted here.
        await page.evaluate(() => window.dispatchEvent(new Event('focus')))
        for (let i = 0; i < 100 && meRequests === before; i++) await wait(50)
        check(meRequests > before, 'return session request missing')
        await page.getByRole('link', { name: '회원 관리', exact: true }).click()
        check(new URL(page.url()).pathname === '/admin/suwon', 'premature navigation')
        check(memberRequests === 0 && businessWrites === 0, 'premature business request')
        resolveGate()
        await page.waitForURL('**/login')
        check(responseStatus === 401, 'server recheck status')
        check(memberRequests === 0 && businessWrites === 0, 'discarded intent requests')
        console.log(`격리 브라우저 ${scenario}: 서버 /me 401, 보류 GET/POST 0`)
      } finally { await context.close() }
    }
  }
} catch {
  console.error(`격리 증거 실행 실패: ${phase}; 상세 출력은 비활성화됨`)
  process.exitCode = 1
} finally {
  if (browser) await browser.close().catch(() => undefined)
  if (server && server.exitCode === null) {
    server.kill('SIGTERM')
    await Promise.race([new Promise<void>((resolve) => server!.once('exit', () => resolve())), wait(5_000)])
    if (server.exitCode === null) server.kill('SIGKILL')
  }
  await rm(temp, { recursive: true, force: true })
}
