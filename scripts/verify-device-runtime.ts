import { parseKioskLookup, parseKioskSelection } from '../src/domain/kioskLookup.ts'
import assert from 'node:assert/strict'
import { parseKioskAttendance } from '../src/domain/kioskAttendance.ts'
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
  const runtimeMember = crypto.randomUUID(),
    runtimePeriod = crypto.randomUUID()
  await database.batch([
    database
      .prepare(
        'INSERT INTO members(id,dojo_id,name,phone,phone_last4,registered_date,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)',
      )
      .bind(
        runtimeMember,
        'rouge-suwon',
        'HTTP synthetic',
        '01088883333',
        '3333',
        '2026-10-01',
        now.toISOString(),
        now.toISOString(),
      ),
    database
      .prepare(
        'INSERT INTO membership_periods(id,dojo_id,member_id,start_date,end_date,created_at,updated_at) VALUES(?,?,?,?,?,?,?)',
      )
      .bind(
        runtimePeriod,
        'rouge-suwon',
        runtimeMember,
        '2026-10-01',
        '2026-11-01',
        now.toISOString(),
        now.toISOString(),
      ),
    database
      .prepare('UPDATE members SET current_period_id=? WHERE id=?')
      .bind(runtimePeriod, runtimeMember),
  ])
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
    const kioskHeaders = {
      ...headers,
      Origin: 'http://localhost:5173',
      'Content-Type': 'application/json',
    }
    const candidateResponse = await runtimeFetch(`/api/kiosk/member-lookups?branchId=${dojo}`, {
      method: 'POST',
      headers: kioskHeaders,
      body: JSON.stringify({ lastFour: '3333' }),
    })
    assert.equal(candidateResponse.status, 200)
    const candidates = parseKioskLookup(await candidateResponse.json())
    assert.equal(candidates.candidates.length, 1)
    const selectionToken = candidates.candidates[0]!.selectionToken
    const select = () =>
      runtimeFetch(`/api/kiosk/member-selections?branchId=${dojo}`, {
        method: 'POST',
        headers: kioskHeaders,
        body: JSON.stringify({ selectionToken }),
      })
    const selected = await select()
    assert.equal(selected.status, 200)
    const selectedBody = parseKioskSelection(await selected.json())
    assert.equal(selectedBody.status, 'active')
    assert.equal(selectedBody.today, '2026-10-05')
    assert.equal(selected.headers.get('Cache-Control'), 'no-store')
    const checkIn = (
      key = 'runtime-attendance-first-key',
      extraHeaders: Record<string, string> = {},
      body: unknown = { selectionToken },
      branch = dojo,
    ) =>
      runtimeFetch(`/api/kiosk/check-ins?branchId=${branch}`, {
        method: 'POST',
        headers: { ...kioskHeaders, 'Idempotency-Key': key, ...extraHeaders },
        body: JSON.stringify(body),
      })
    assert.equal(
      (await runtimeFetch(`/api/kiosk/check-ins?branchId=${dojo}`, { headers: kioskHeaders }))
        .status,
      405,
    )
    assert.equal(
      (await checkIn('runtime-bad-origin-key', { Origin: 'http://invalid.example' })).status,
      403,
    )
    assert.equal(
      (await checkIn('runtime-unknown-body-key', {}, { selectionToken, today: '2026-10-06' }))
        .status,
      400,
    )
    assert.equal(
      (await checkIn('runtime-large-body-key', {}, { selectionToken: 'a'.repeat(5000) })).status,
      413,
    )
    assert.equal(
      (await checkIn('runtime-wrong-branch-key', {}, { selectionToken }, 'rouge-gwangju')).status,
      401,
    )
    assert.equal(
      (await checkIn('runtime-admin-cookie-key', { Cookie: adminHeaders.Cookie })).status,
      401,
    )
    const savedResponse = await checkIn()
    assert.equal(savedResponse.status, 200)
    const saved = parseKioskAttendance(await savedResponse.json())
    assert.equal(saved.attendanceDate, '2026-10-05')
    assert.equal(saved.outcome, 'created')
    assert(!JSON.stringify(saved).includes(runtimeMember))
    assert(!JSON.stringify(saved).includes(selectionToken))
    const duplicate = parseKioskAttendance(
      await (await checkIn('runtime-attendance-second-key')).json(),
    )
    assert.equal(duplicate.outcome, 'already_checked_in')
    assert.equal(duplicate.attendanceId, saved.attendanceId)
    assert.equal(duplicate.checkedInAt, saved.checkedInAt)
    assert.equal(
      (
        await runtimeFetch('/api/kiosk/member-selections?branchId=rouge-gwangju', {
          method: 'POST',
          headers: kioskHeaders,
          body: JSON.stringify({ selectionToken }),
        })
      ).status,
      401,
    )
    const pauseId = crypto.randomUUID()
    await database
      .prepare(
        'INSERT INTO membership_pauses(id,dojo_id,member_id,period_id,requested_start_date,requested_end_date,actual_start_date,actual_end_date,granted_days,created_by_admin_id,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
      )
      .bind(
        pauseId,
        dojo,
        runtimeMember,
        runtimePeriod,
        '2026-10-05',
        '2026-10-05',
        '2026-10-05',
        '2026-10-05',
        1,
        actor.adminId,
        now.toISOString(),
      )
      .run()
    assert.equal(parseKioskSelection(await (await select()).json()).status, 'paused')
    const paused = await checkIn('runtime-attendance-paused-key')
    assert.equal(paused.status, 409)
    assert.deepEqual(await paused.json(), {
      code: 'MEMBERSHIP_PAUSED',
      message: '현재 회원권으로 출석할 수 없습니다.',
    })
    assert.equal(parseKioskAttendance(await (await checkIn()).json()).replayed, true)
    await database
      .prepare(
        "UPDATE membership_pauses SET status='cancelled',actual_start_date=NULL,actual_end_date=NULL,resolved_by_admin_id=?,resolved_at=? WHERE id=?",
      )
      .bind(actor.adminId, now.toISOString(), pauseId)
      .run()
    assert.equal(parseKioskSelection(await (await select()).json()).status, 'active')
    await database
      .prepare("UPDATE membership_periods SET status='refunded',version=version+1 WHERE id=?")
      .bind(runtimePeriod)
      .run()
    assert.equal(parseKioskSelection(await (await select()).json()).status, 'refunded')
    const refunded = await checkIn('runtime-attendance-refunded-key')
    assert.equal(refunded.status, 409)
    const refundedBody: unknown = await refunded.json()
    assert(refundedBody && typeof refundedBody === 'object' && 'code' in refundedBody)
    assert.equal(refundedBody.code, 'MEMBERSHIP_REFUNDED')
    assert.equal(
      parseKioskAttendance(await (await checkIn()).json()).attendanceId,
      saved.attendanceId,
    )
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
    assert.equal((await select()).status, 401)
    assert.equal((await checkIn()).status, 401)
    console.log(
      '실제 원래 Worker 라우팅의 로컬 HTTP 기기 등록·발급·연결·지점/관리자 경계·해제 즉시 차단 검증 통과.',
    )
  } finally {
    await worker.stop()
  }
}
