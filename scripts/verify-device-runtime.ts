import assert from 'node:assert/strict'
import { unstable_dev } from 'wrangler'
import type { MemberActor } from '../workers/members/registration.ts'
import { sessionCsrf } from '../workers/auth/access.ts'
import type { D1Database } from '@cloudflare/workers-types'
import { credentialHash, randomCredential } from '../workers/auth/http.ts'
const RUNTIME_ADMIN_SESSION_MS = 60 * 60 * 1000
const LOCAL_DEVICE_REQUEST_TIMEOUT_MS = 10000
/** 실제 로컬 workerd HTTP에서 원래 진입점의 등록·발급·연결·지점·해제 경로를 검증한다. */
export async function verifyDeviceRuntime(
  config: string,
  statePath: string,
  actor: MemberActor,
  database: D1Database,
) {
  const credential = randomCredential()
  const now = new Date()
  await database
    .prepare(
      'INSERT INTO admin_sessions(id,admin_id,credential_hash,created_at,expires_at) VALUES(?,?,?,?,?)',
    )
    .bind(
      crypto.randomUUID(),
      actor.adminId,
      await credentialHash(credential),
      now.toISOString(),
      new Date(now.getTime() + RUNTIME_ADMIN_SESSION_MS).toISOString(),
    )
    .run()
  const runtimeActor = { ...actor, credential }
  const worker = await unstable_dev(
    new URL('../tests/fixtures/device-runtime-worker.ts', import.meta.url).pathname,
    {
      config,
      env: 'test',
      envFiles: [new URL('../.env.worker.example', import.meta.url).pathname],
      local: true,
      ip: '127.0.0.1',
      port: 0,
      inspectorPort: 0,
      persistTo: statePath,
      logLevel: 'error',
      experimental: { disableExperimentalWarning: true, disableDevRegistry: true, watch: false },
    },
  )
  const runtimeFetch = (path: string, init: RequestInit = {}) =>
    fetch(`http://127.0.0.1:${worker.port}${path}`, {
      ...init,
      redirect: 'error',
      signal: AbortSignal.timeout(LOCAL_DEVICE_REQUEST_TIMEOUT_MS),
    })
  try {
    const dojo = 'rouge-suwon'
    const base = `/api/admin/dojos/${dojo}/kiosk-devices`
    const adminHeaders = {
      Origin: 'http://localhost:5173',
      'Content-Type': 'application/json',
      'X-Bjj-Request': '1',
      'X-Bjj-Admin-Version': String(runtimeActor.version),
      Cookie: `bjj_admin=${runtimeActor.credential}`,
      'X-CSRF-Token': await sessionCsrf(runtimeActor.credential),
    }
    const register = await runtimeFetch(base, {
      method: 'POST',
      headers: { ...adminHeaders, 'Idempotency-Key': 'device-runtime-register-key' },
      body: JSON.stringify({ name: '런타임 태블릿' }),
    })
    assert.equal(register.status, 201)
    const receipt: unknown = await register.json()
    assert(
      receipt &&
        typeof receipt === 'object' &&
        'targetId' in receipt &&
        typeof receipt.targetId === 'string',
    )
    const token = randomCredential()
    const issue = await runtimeFetch(`${base}/${receipt.targetId}/credentials`, {
      method: 'PUT',
      headers: { ...adminHeaders, 'Idempotency-Key': 'device-runtime-credential-key' },
      body: JSON.stringify({ version: 1, credential: token }),
    })
    assert.equal(issue.status, 200)
    const connect = await runtimeFetch(`/api/kiosk/session?branchId=${dojo}`, {
      method: 'POST',
      headers: { Origin: 'http://localhost:5173', 'Content-Type': 'application/json' },
      body: JSON.stringify({ credential: token }),
    })
    assert.equal(connect.status, 200)
    assert.equal(connect.headers.get('Cache-Control'), 'no-store')
    const cookie = (connect.headers.get('Set-Cookie') ?? '').split(';')[0]
    const headers = { 'X-Bjj-Request': '1', Cookie: cookie }
    assert.equal(
      (await runtimeFetch(`/api/kiosk/session?branchId=${dojo}`, { headers })).status,
      200,
    )
    assert.equal(
      (await runtimeFetch('/api/kiosk/session?branchId=rouge-gwangju', { headers })).status,
      401,
    )
    for (const path of [
      base,
      `/api/admin/dojos/${dojo}/members`,
      `/api/admin/dojos/${dojo}/products`,
      '/api/admin/admins',
    ])
      assert.equal((await runtimeFetch(path, { headers })).status, 401)
    const revoke = await runtimeFetch(`${base}/${receipt.targetId}`, {
      method: 'DELETE',
      headers: { ...adminHeaders, 'Idempotency-Key': 'device-runtime-revoke-key' },
      body: JSON.stringify({ version: 2 }),
    })
    assert.equal(revoke.status, 200)
    assert.equal(
      (await runtimeFetch(`/api/kiosk/session?branchId=${dojo}`, { headers })).status,
      401,
    )
    console.log(
      '실제 원래 Worker 라우팅의 로컬 HTTP 기기 등록·발급·연결·지점/관리자 경계·해제 즉시 차단 검증 통과.',
    )
  } finally {
    await worker.stop()
  }
}
