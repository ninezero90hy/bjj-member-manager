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
const credentials = [randomBytes(32).toString('base64url')]
const hash = (s: string) => createHash('sha256').update(s).digest('hex')
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const check = (condition: unknown, label: string) => { if (!condition) throw new Error(label) }
const run = promisify(execFile)
let phase = 'setup'
let server: ReturnType<typeof spawn> | undefined
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined
let expiry = 0
let beforeCounts: number[] = []
const sqlCounts = async (db: D1Database) => {
  const queries = [
    'SELECT count(*) AS total FROM members',
    "SELECT count(*) AS total FROM audit_logs WHERE operation = 'member_register'",
    'SELECT count(*) AS total FROM idempotency_requests',
    "SELECT count(*) AS total FROM audit_logs a JOIN members m ON m.id = a.member_id AND m.dojo_id = a.dojo_id WHERE a.dojo_id = 'rouge-suwon' AND a.actor_admin_id = 'section9-test-admin' AND a.operation = 'member_register' AND a.target_type = 'member' AND a.target_id = m.id",
  ]
  const rows = await db.batch<{ total: number }>(queries.map((query) => db.prepare(query)))
  return rows.map((row) => row.results[0]?.total ?? -1)
}
const stopServer = async () => {
  if (!server || server.exitCode !== null || server.signalCode !== null) return
  server.kill('SIGTERM')
  await Promise.race([new Promise<void>((resolve) => server!.once('exit', () => resolve())), wait(5_000)])
  if (server.exitCode === null && server.signalCode === null) {
    server.kill('SIGKILL')
    await new Promise<void>((resolve) => server!.once('exit', () => resolve()))
  }
}
try {
  await writeFile(configPath, JSON.stringify({
    name: 'section9-isolated-test', main: join(root, 'workers/index.ts'), compatibility_date: '2026-10-04', workers_dev: false, preview_urls: false,
    assets: { directory: join(root, 'dist', 'client'), not_found_handling: 'single-page-application', run_worker_first: ['/api', '/api/*'] },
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
    beforeCounts = await sqlCounts(db)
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
  phase = 'document-probe'
  const documentResponse = await fetch(`${origin}/admin/suwon`, { headers: { Accept: 'text/html' } })
  const documentType = documentResponse.headers.get('content-type') ?? ''
  const documentBody = await documentResponse.text()
  const documentHtml = documentType.toLowerCase().includes('text/html')
  const documentRoot = /<div\s+id=["']root["']/.test(documentBody)
  const documentScript = /<script\b[^>]*\bsrc=/.test(documentBody)
  console.log(`문서 probe status=${documentResponse.status} html=${documentHtml} root=${documentRoot} script=${documentScript}`)
  check(documentResponse.status === 200 && documentHtml && documentRoot && documentScript, 'SPA document unavailable')
  const apiProbe = await fetch(`${origin}/api/admin/auth/config`)
  const apiType = (apiProbe.headers.get('content-type') ?? '').toLowerCase().includes('application/json')
  const apiBody = apiType ? await apiProbe.json() as { enabled?: unknown; configured?: unknown } : undefined
  const apiReady = apiProbe.status === 200 && apiType && apiBody?.enabled === true && apiBody.configured === true
  console.log(`API probe status=${apiProbe.status} json=${apiType} configured=${apiReady}`)
  check(apiReady, 'worker auth configuration unavailable')
  if (!process.argv.includes('--document-only')) {
  const getMe = (credential: string) => fetch(`${origin}/api/admin/me`, { headers: { Cookie: `bjj_admin=${credential}`, 'X-Bjj-Request': '1' } })
  phase = 'server-session'
  const config = await (await fetch(`${origin}/api/admin/auth/config`)).json() as { enabled?: boolean; configured?: boolean }
  check(config.enabled && config.configured, 'test auth configuration')
  const initial = await getMe(credentials[0])
  check(initial.status === 200, 'server me initial')
  const initialBody = await initial.json() as { csrfToken?: string }
  check(typeof initialBody.csrfToken === 'string', 'server csrf missing')
  if (smoke) {
    phase = 'server-write-smoke'
    const result = await fetch(`${origin}/api/admin/dojos/rouge-suwon/members`, {
      method: 'POST',
      headers: { Origin: origin, Cookie: `bjj_admin=${credentials[0]}`, 'X-CSRF-Token': initialBody.csrfToken!, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID(), 'X-Bjj-Admin-Version': '1' },
      body: JSON.stringify({ name: '가상 증거 등록', phone: '010-1111-5678', registeredDate: '2026-10-05', note: '' }),
    })
    check(result.status === 201, 'write status')
    console.log('격리 실제 HTTP: 등록 응답 201')
  } else {
    phase = 'browser-launch'
    browser = await chromium.launch({ headless: !process.argv.includes('--headed') })
    phase = 'browser-registration'
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } })
    const page = await context.newPage()
    let releasePost = () => {}
    let releaseMe = () => {}
    let signalResponse = () => {}
    let signalMe = () => {}
    let signalDone = () => {}
    const postGate = new Promise<void>((resolve) => { releasePost = resolve })
    const meGate = new Promise<void>((resolve) => { releaseMe = resolve })
    const serverResponded = new Promise<void>((resolve) => { signalResponse = resolve })
    const authRequested = new Promise<void>((resolve) => { signalMe = resolve })
    const routeFinished = new Promise<void>((resolve) => { signalDone = resolve })
    let heldMe = false
    let postRequests = 0
    let getRequests = 0
    let postStatus = 0
    let lateDisposition = 'pending'
    let postFailed = false
    const limitedWait = (promise: Promise<void>, label: string) => Promise.race([promise, wait(15_000).then(() => { throw new Error(label) })])
    try {
      await context.addCookies([{ name: 'bjj_admin', value: credentials[0], url: origin, httpOnly: true, sameSite: 'Lax' }])
      page.on('request', (request) => {
        const path = new URL(request.url()).pathname
        if (path !== '/api/admin/dojos/rouge-suwon/members') return
        if (request.method() === 'POST') postRequests++
        if (request.method() === 'GET') getRequests++
      })
      page.on('requestfailed', (request) => {
        if (new URL(request.url()).pathname === '/api/admin/dojos/rouge-suwon/members' && request.method() === 'POST') postFailed = true
      })
      await page.route('**/api/admin/dojos/rouge-suwon/members', async (route) => {
        if (route.request().method() !== 'POST') return route.continue()
        try {
          const response = await route.fetch()
          postStatus = response.status()
          signalResponse()
          await postGate
          try { await route.fulfill({ response }); lateDisposition = 'delivered' }
          catch { lateDisposition = 'fulfill-failed' }
        } finally { signalDone() }
      })
      await page.route('**/api/admin/me', async (route) => {
        if (!heldMe) return route.continue()
        signalMe()
        await meGate
        await route.continue().catch(() => undefined)
      })
      await page.goto(`${origin}/admin/suwon/members`)
      await page.getByRole('button', { name: '회원 등록', exact: true }).waitFor({ state: 'visible' })
      const initialGets = getRequests
      await page.getByRole('button', { name: '회원 등록', exact: true }).click()
      const dialog = page.getByRole('dialog', { name: '회원 등록', exact: true })
      await dialog.getByLabel('이름', { exact: true }).fill('가상 증거 등록')
      await dialog.getByLabel('전화번호', { exact: true }).fill('010-1111-5678')
      await dialog.getByRole('button', { name: '저장', exact: true }).click()
      await limitedWait(serverResponded, 'server response timeout')
      check(postStatus === 201 && postRequests === 1, 'server save response')
      phase = 'browser-return-gate'
      heldMe = true
      // The browser focus event is synthetic; Worker, D1, POST and response are real.
      await page.evaluate(() => window.dispatchEvent(new Event('focus')))
      await limitedWait(authRequested, 'session recheck timeout')
      await dialog.waitFor({ state: 'detached' })
      check(new URL(page.url()).pathname === '/admin/suwon/members', 'url during recheck')
      check(postRequests === 1, 'write retransmitted during recheck')
      phase = 'browser-late-response'
      releasePost()
      await limitedWait(routeFinished, 'late handler timeout')
      if (lateDisposition === 'fulfill-failed') {
        for (let i = 0; i < 40 && !postFailed; i++) await wait(50)
        check(postFailed, 'late fulfill failure without request cancellation evidence')
        lateDisposition = 'cancelled'
      }
      check(lateDisposition === 'delivered' || lateDisposition === 'cancelled', 'late handler incomplete')
      check(postRequests === 1, 'write retransmitted after late result')
      check(new URL(page.url()).pathname === '/admin/suwon/members', 'late response navigated')
      phase = 'browser-fresh-query'
      releaseMe()
      await page.getByRole('cell', { name: '가상 증거 등록', exact: true }).waitFor({ state: 'visible' })
      check(getRequests > initialGets, 'fresh list missing')
      check(new URL(page.url()).pathname === '/admin/suwon/members', 'late success navigated')
      check(postRequests === 1, 'write retransmitted after recheck')
      console.log(`격리 브라우저: POST 1회·201, 늦은 응답 ${lateDisposition}, 새 조회 확인`)
    } finally {
      releasePost()
      releaseMe()
      await context.close()
    }
    await browser.close()
    browser = undefined
  }
  phase = 'persisted-d1-counts'
  await stopServer()
  const finalPlatform = await getPlatformProxy<{ DB: D1Database }>({ configPath, envFiles: [envFile], persist: { path: join(statePath, 'v3') }, remoteBindings: false })
  try {
    const after = await sqlCounts(finalPlatform.env.DB)
    check(after.every((value, index) => value - beforeCounts[index] === 1), 'member/audit/idempotency counts')
    console.log('격리 D1: 회원·등록 감사·멱등 기록 및 감사/회원 연결 각각 +1')
  } finally { await finalPlatform.dispose() }
  }
} catch {
  console.error(`격리 쓰기 증거 실행 실패: ${phase}; 상세 출력은 비활성화됨`)
  process.exitCode = 1
} finally {
  if (browser) await browser.close().catch(() => undefined)
  await stopServer()
  await rm(temp, { recursive: true, force: true })
}
