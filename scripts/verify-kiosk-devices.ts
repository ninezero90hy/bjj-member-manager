import { memberManagementResponse } from '../workers/members/router.ts'
import { productManagementResponse } from '../workers/products/router.ts'
import { adminManagementResponse } from '../workers/auth/management-router.ts'
import { previewResponse, createD1PreviewReader } from '../workers/preview.ts'
import { createAdminSessionStore } from '../workers/auth/sessions.ts'
import { rotateDeviceCredential } from '../workers/devices/credentials.ts'
import { requireDeviceIdentity } from '../workers/devices/access.ts'
import { kioskSessionResponse } from '../workers/devices/session-router.ts'
import { kioskLookupResponse } from '../workers/kiosk/router.ts'
import { DEVICE_CREDENTIAL_LIFETIME_SECONDS } from '../src/domain/kioskDevice.ts'
import assert from 'node:assert/strict'
import type { D1Database } from '@cloudflare/workers-types'
import type { MemberActor } from '../workers/members/registration.ts'
import { createDeviceStore } from '../workers/devices/store.ts'
import { deviceManagementResponse } from '../workers/devices/router.ts'
import { AuthError, randomCredential, credentialHash } from '../workers/auth/http.ts'
import { sessionCsrf } from '../workers/auth/access.ts'
const DOJO = 'rouge-suwon'
const NOW = '2026-10-07T00:00:00.000Z'
const ORIGIN = 'http://localhost:5173'
const conflict = (error: unknown) => error instanceof AuthError && error.status === 409

/** 활성화 전 자격과 기존 쿠키를 보존하고 전환·교체·해제 경계를 격리 D1에서 확인한다. */
export async function verifyPersistentDevice(database: D1Database, actor: MemberActor) {
  const store = createDeviceStore(database)
  const registered = await store.register(
    actor,
    DOJO,
    { name: '지속 연결 검증' },
    'persistent-device-register',
    NOW,
  )
  const token = randomCredential()
  const nextToken = randomCredential()
  await rotateDeviceCredential(
    database,
    actor,
    DOJO,
    registered.targetId,
    { credential: token, version: 1 },
    'persistent-device-issue',
    NOW,
  )
  const before = await store.list(actor, DOJO, NOW)
  assert.equal(before.persistenceEnabled, false)
  assert.equal(
    before.deviceStates.find((state) => state.id === registered.targetId)?.status,
    'pending',
  )
  const environment = {
    DB: database,
    APP_ENV: 'test',
    AUTH_ENABLED: 'true',
    AUTH_ORIGIN: ORIGIN,
    GOOGLE_CLIENT_ID: 'synthetic-client',
  }
  const connect = await kioskSessionResponse(
    new Request(`${ORIGIN}/api/kiosk/session?branchId=${DOJO}`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ credential: token }),
    }),
    environment,
    NOW,
  )
  assert.equal(connect.status, 200)
  const cookie = connect.headers.get('Set-Cookie') ?? ''
  assert(cookie.includes('Max-Age=31536000'))
  assert.equal(
    (await store.list(actor, DOJO, NOW)).deviceStates.find(
      (state) => state.id === registered.targetId,
    )?.status,
    'connected',
  )
  const legacyExpiry = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString()
  await database
    .prepare('UPDATE kiosk_devices SET credential_expires_at=? WHERE id=?')
    .bind(legacyExpiry, registered.targetId)
    .run()
  await database.prepare('INSERT INTO kiosk_credential_activation(id) VALUES (1)').run()
  assert.equal((await store.list(actor, DOJO, NOW)).persistenceEnabled, true)
  const afterExpiry = new Date(Date.parse(legacyExpiry) + 1000).toISOString()
  const get = (branch: string, now: string) =>
    kioskSessionResponse(
      new Request(`${ORIGIN}/api/kiosk/session?branchId=${branch}`, {
        headers: { 'X-Bjj-Request': '1', Cookie: cookie.split(';')[0] },
      }),
      environment,
      now,
    )
  for (const instant of [
    new Date(Date.parse(legacyExpiry) - 1).toISOString(),
    legacyExpiry,
    afterExpiry,
  ]) {
    const response = await get(DOJO, instant)
    assert.equal(response.status, 200)
    assert(response.headers.get('Set-Cookie')?.includes('Max-Age=31536000'))
  }
  const renewed = await get(DOJO, afterExpiry)
  assert.equal(renewed.status, 200)
  assert(renewed.headers.get('Set-Cookie')?.includes('Max-Age=31536000'))
  const wrongBranch = await get('rouge-gwangju', afterExpiry)
  assert.equal(wrongBranch.status, 401)
  assert.equal(wrongBranch.headers.get('Set-Cookie'), null)
  const lookup = await kioskLookupResponse(
    new Request(`${ORIGIN}/api/kiosk/member-lookups?branchId=${DOJO}`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: cookie.split(';')[0] },
      body: JSON.stringify({ lastFour: '7777' }),
    }),
    environment,
    afterExpiry,
  )
  assert.equal(lookup.status, 200)
  assert(lookup.headers.get('Set-Cookie')?.includes('Max-Age=31536000'))
  const [rotation, oldAuthentication] = await Promise.allSettled([
    rotateDeviceCredential(
      database,
      actor,
      DOJO,
      registered.targetId,
      { credential: nextToken, version: 2 },
      'persistent-device-rotate',
      NOW,
    ),
    requireDeviceIdentity(database, token, afterExpiry, DOJO),
  ])
  assert.equal(rotation.status, 'fulfilled')
  if (oldAuthentication.status === 'rejected')
    assert(oldAuthentication.reason instanceof AuthError && oldAuthentication.reason.status === 401)
  assert.equal(
    (await store.list(actor, DOJO, NOW)).deviceStates.find(
      (state) => state.id === registered.targetId,
    )?.status,
    'pending',
  )
  assert.equal((await get(DOJO, afterExpiry)).status, 401)
  assert.equal((await requireDeviceIdentity(database, nextToken, afterExpiry, DOJO)).version, 3)
  await store.revoke(
    actor,
    DOJO,
    registered.targetId,
    { version: 3 },
    'persistent-device-revoke',
    NOW,
  )
  await assert.rejects(
    () => requireDeviceIdentity(database, nextToken, afterExpiry, DOJO),
    (error: unknown) => error instanceof AuthError && error.status === 401,
  )
  console.log('지속 기기 활성화·기존 쿠키 갱신·지점·교체·해제 검증 통과.')
}
/** 실제 격리 D1에서 기기 메타데이터·동시 변경·멱등·쓰기 롤백·관리자 HTTP 경계를 확인한다. */
export async function verifyKioskDevices(database: D1Database, actor: MemberActor) {
  const store = createDeviceStore(database)
  const before = await database
    .prepare('SELECT count(*) AS total FROM kiosk_devices')
    .first<{ total: number }>()
  const registered = await store.register(
    actor,
    DOJO,
    { name: '가상 출석 태블릿' },
    'device-registration-key',
    NOW,
  )
  assert.equal(registered.version, 1)
  const repeated = await Promise.all(
    Array.from({ length: 5 }, () =>
      store.register(actor, DOJO, { name: '가상 출석 태블릿' }, 'device-registration-key', NOW),
    ),
  )
  assert(repeated.every((receipt) => receipt.targetId === registered.targetId))
  assert.equal(
    (
      await database
        .prepare('SELECT count(*) AS total FROM kiosk_devices')
        .first<{ total: number }>()
    )?.total,
    (before?.total ?? 0) + 1,
  )
  await assert.rejects(
    () => store.register(actor, DOJO, { name: '다른 이름' }, 'device-registration-key', NOW),
    conflict,
  )
  const listed = await store.list(actor, DOJO, NOW)
  assert(
    listed.devices.some(
      (device) =>
        device.id === registered.targetId &&
        device.name === '가상 출석 태블릿' &&
        device.credentialExpiresAt === null,
    ),
  )
  assert(!JSON.stringify(listed).includes('credential_hash'))
  const denied = { ...actor, version: actor.version + 1 }
  await assert.rejects(
    () => store.list(denied, DOJO, NOW),
    (error: unknown) => error instanceof AuthError && error.status === 403,
  )
  await assert.rejects(
    () =>
      store.revoke(
        actor,
        'rouge-gwangju',
        registered.targetId,
        { version: 1 },
        'device-foreign-revoke-key',
        NOW,
      ),
    conflict,
  )
  const outcomes = await Promise.allSettled(
    ['a', 'b'].map((suffix) =>
      store.revoke(
        actor,
        DOJO,
        registered.targetId,
        { version: 1 },
        `device-revoke-race-${suffix}`,
        NOW,
      ),
    ),
  )
  assert.equal(outcomes.filter((outcome) => outcome.status === 'fulfilled').length, 1)
  assert(outcomes.some((outcome) => outcome.status === 'rejected' && conflict(outcome.reason)))
  const preserved = await database
    .prepare('SELECT name,revoked_at AS revokedAt,version FROM kiosk_devices WHERE id=?')
    .bind(registered.targetId)
    .first<{ name: string; revokedAt: string; version: number }>()
  assert.equal(preserved?.version, 2)
  assert.equal(preserved?.revokedAt, NOW)
  for (const table of ['kiosk_devices', 'audit_logs']) {
    await database.exec(
      `CREATE TRIGGER fail_device BEFORE INSERT ON ${table} BEGIN SELECT RAISE(ABORT,'synthetic device failure'); END`,
    )
    const key = `device-rollback-${table}`
    await assert.rejects(() => store.register(actor, DOJO, { name: '실패 가상 기기' }, key, NOW))
    assert.equal(
      (
        await database
          .prepare('SELECT count(*) AS total FROM idempotency_requests WHERE idempotency_key=?')
          .bind(key)
          .first<{ total: number }>()
      )?.total,
      0,
    )
    await database.exec('DROP TRIGGER fail_device')
  }
  const environment = {
    DB: database,
    APP_ENV: 'test',
    AUTH_ENABLED: 'true',
    AUTH_ORIGIN: ORIGIN,
    GOOGLE_CLIENT_ID: 'synthetic-client',
  }
  const headers = {
    Origin: ORIGIN,
    'Content-Type': 'application/json',
    'X-Bjj-Request': '1',
    'X-Bjj-Admin-Version': String(actor.version),
    Cookie: `bjj_admin=${actor.credential}`,
    'X-CSRF-Token': await sessionCsrf(actor.credential),
    'Idempotency-Key': 'device-http-registration-key',
  }
  const request = (extra: Record<string, string> = {}) =>
    new Request(`${ORIGIN}/api/admin/dojos/${DOJO}/kiosk-devices`, {
      method: 'POST',
      headers: { ...headers, ...extra },
      body: JSON.stringify({ name: 'HTTP 가상 기기' }),
    })
  assert.equal(
    (
      await deviceManagementResponse(request({ Origin: 'https://foreign.invalid' }), environment, {
        now: () => new Date(NOW),
      })
    ).status,
    403,
  )
  assert.equal(
    (
      await deviceManagementResponse(request({ 'X-CSRF-Token': 'wrong' }), environment, {
        now: () => new Date(NOW),
      })
    ).status,
    403,
  )
  const http = await deviceManagementResponse(request(), environment, { now: () => new Date(NOW) })
  assert.equal(http.status, 201)
  assert.equal(http.headers.get('Cache-Control'), 'no-store')
  console.log('기기 등록·해제·지점 권한·멱등/동시 버전·SQL 전체 롤백·HTTP Origin/CSRF 검증 통과.')
}

/** 발급·교체의 재시도와 SQL 원자성, 해시 전용 저장, 쿠키·만료·이전 코드 거절을 확인한다. */
export async function verifyDeviceCredentials(database: D1Database, actor: MemberActor) {
  const store = createDeviceStore(database)
  const target = await store.register(
    actor,
    DOJO,
    { name: '인증 가상 태블릿' },
    'device-credential-target-key',
    NOW,
  )
  const token = randomCredential()
  const nextToken = randomCredential()
  const rotate = (credential: string, version: number, key: string) =>
    rotateDeviceCredential(
      database,
      actor,
      DOJO,
      target.targetId,
      { credential, version },
      key,
      NOW,
    )
  await assert.rejects(
    () => requireDeviceIdentity(database, token, NOW),
    (error: unknown) => error instanceof AuthError && error.status === 401,
  )
  const receipt = await rotate(token, 1, 'device-credential-first-key')
  assert.equal(receipt.version, 2)
  assert.deepEqual(await rotate(token, 1, 'device-credential-first-key'), receipt)
  const identity = await requireDeviceIdentity(database, token, NOW, DOJO)
  assert.equal(identity.id, target.targetId)
  assert.equal(
    identity.expiresAt,
    new Date(Date.parse(NOW) + DEVICE_CREDENTIAL_LIFETIME_SECONDS * 1000).toISOString(),
  )
  const saved = await database
    .prepare('SELECT * FROM kiosk_devices WHERE id=?')
    .bind(target.targetId)
    .first<Record<string, unknown>>()
  assert.equal(saved?.credential_hash, await credentialHash(token))
  assert(!JSON.stringify(saved).includes(token))
  for (const table of ['audit_logs', 'idempotency_requests']) {
    const rows = await database.prepare(`SELECT * FROM ${table}`).all<Record<string, unknown>>()
    assert(!JSON.stringify(rows.results).includes(token))
  }
  await rotate(nextToken, 2, 'device-credential-second-key')
  await assert.rejects(
    () => requireDeviceIdentity(database, token, NOW),
    (error: unknown) => error instanceof AuthError && error.status === 401,
  )
  assert.deepEqual(await rotate(token, 1, 'device-credential-first-key'), receipt)
  await assert.rejects(
    () => requireDeviceIdentity(database, token, NOW),
    (error: unknown) => error instanceof AuthError && error.status === 401,
  )
  const current = await requireDeviceIdentity(database, nextToken, NOW)
  assert.equal(current.version, 3)
  await assert.rejects(
    () => requireDeviceIdentity(database, nextToken, current.expiresAt),
    (error: unknown) => error instanceof AuthError && error.status === 401,
  )
  const before = await database
    .prepare('SELECT credential_hash,version FROM kiosk_devices WHERE id=?')
    .bind(target.targetId)
    .first()
  for (const table of ['kiosk_devices', 'audit_logs']) {
    const action = table === 'kiosk_devices' ? 'UPDATE' : 'INSERT'
    await database.exec(
      `CREATE TRIGGER fail_credential BEFORE ${action} ON ${table} BEGIN SELECT RAISE(ABORT,'synthetic failure'); END`,
    )
    await assert.rejects(() => rotate(randomCredential(), 3, `device-credential-rollback-${table}`))
    assert.deepEqual(
      await database
        .prepare('SELECT credential_hash,version FROM kiosk_devices WHERE id=?')
        .bind(target.targetId)
        .first(),
      before,
    )
    await database.exec('DROP TRIGGER fail_credential')
  }
  const environment = {
    DB: database,
    APP_ENV: 'test',
    AUTH_ENABLED: 'true',
    AUTH_ORIGIN: ORIGIN,
    GOOGLE_CLIENT_ID: 'synthetic-client',
  }
  const connect = new Request(`${ORIGIN}/api/kiosk/session?branchId=${DOJO}`, {
    method: 'POST',
    headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
    body: JSON.stringify({ credential: nextToken }),
  })
  const response = await kioskSessionResponse(connect, environment, NOW)
  assert.equal(response.status, 200)
  const cookie = response.headers.get('Set-Cookie') ?? ''
  assert(cookie.includes('bjj_kiosk='))
  assert(cookie.includes('HttpOnly'))
  assert(cookie.includes('SameSite=Lax'))
  assert(!JSON.stringify(await response.json()).includes(nextToken))
  const check = await kioskSessionResponse(
    new Request(`${ORIGIN}/api/kiosk/session?branchId=${DOJO}`, {
      headers: { 'X-Bjj-Request': '1', Cookie: cookie.split(';')[0] },
    }),
    environment,
    NOW,
  )
  assert.equal(check.status, 200)
  await store.revoke(
    actor,
    DOJO,
    target.targetId,
    { version: 3 },
    'device-credential-revoke-key',
    NOW,
  )
  await assert.rejects(
    () => requireDeviceIdentity(database, nextToken, NOW),
    (error: unknown) => error instanceof AuthError && error.status === 401,
  )
  await assert.rejects(
    () => rotate(randomCredential(), 4, 'device-credential-revoked-key'),
    conflict,
  )
  assert.equal(
    (
      await kioskSessionResponse(
        new Request(`${ORIGIN}/api/kiosk/session`, {
          headers: { 'X-Bjj-Request': '1', Cookie: cookie.split(';')[0] },
        }),
        environment,
        NOW,
      )
    ).status,
    401,
  )
  console.log(
    '기기 자격 증명 발급/교체·최초 키 재확인·해시 전용 저장·절대 만료·HttpOnly 쿠키·해제 즉시 거절 검증 통과.',
  )
}

/** 현재 기기/지점 권한과 관리자 권한을 분리하고 해제·교체 완료 뒤 오래된 요청을 승인하지 않는다. */
export async function verifyDeviceBoundaries(database: D1Database, actor: MemberActor) {
  const store = createDeviceStore(database)
  const target = await store.register(
    actor,
    DOJO,
    { name: '경계 가상 태블릿' },
    'device-boundary-target-key',
    NOW,
  )
  const token = randomCredential()
  await rotateDeviceCredential(
    database,
    actor,
    DOJO,
    target.targetId,
    { version: 1, credential: token },
    'device-boundary-issue-key',
    NOW,
  )
  const environment = {
    DB: database,
    APP_ENV: 'test',
    AUTH_ENABLED: 'true',
    AUTH_ORIGIN: ORIGIN,
    GOOGLE_CLIENT_ID: 'synthetic-client',
    PREVIEW_ENABLED: 'true',
  }
  const cookie = `bjj_kiosk=${token}`
  const request = (path: string, extra: Record<string, string> = {}) =>
    new Request(`${ORIGIN}${path}`, { headers: { 'X-Bjj-Request': '1', Cookie: cookie, ...extra } })
  assert.equal(
    (
      await kioskSessionResponse(
        request('/api/kiosk/session?branchId=rouge-gwangju'),
        environment,
        NOW,
      )
    ).status,
    401,
  )
  const before = await database
    .prepare('SELECT last_used_at FROM kiosk_devices WHERE id=?')
    .bind(target.targetId)
    .first()
  assert.deepEqual(before, { last_used_at: null })
  assert.equal(
    (await kioskSessionResponse(request(`/api/kiosk/session?branchId=${DOJO}`), environment, NOW))
      .status,
    200,
  )
  for (const suffix of ['?deviceId=other', '?branchId=rouge-suwon&branchId=rouge-gwangju'])
    assert.equal(
      (await kioskSessionResponse(request(`/api/kiosk/session${suffix}`), environment, NOW)).status,
      400,
    )
  assert.equal(
    (
      await kioskSessionResponse(
        request('/api/kiosk/session', { Cookie: `${cookie}; ${cookie}` }),
        environment,
        NOW,
      )
    ).status,
    401,
  )
  assert.equal(
    (
      await kioskSessionResponse(
        request('/api/kiosk/session', { Cookie: `bjj_admin=${actor.credential}` }),
        environment,
        NOW,
      )
    ).status,
    401,
  )
  const adminRoutes = [
    [`/api/admin/dojos/${DOJO}/members`, memberManagementResponse],
    [`/api/admin/dojos/${DOJO}/products`, productManagementResponse],
    [`/api/admin/dojos/${DOJO}/kiosk-devices`, deviceManagementResponse],
    ['/api/admin/admins', adminManagementResponse],
  ] as const
  for (const [path, response] of adminRoutes)
    assert.equal((await response(request(path), environment)).status, 401)
  assert.equal(
    (
      await previewResponse(
        new Request(`${ORIGIN}/api/preview/branches/${DOJO}/kiosk`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ lastFour: '1001' }),
        }),
        environment,
        createD1PreviewReader(database),
      )
    ).status,
    404,
  )
  const secureEnvironment = { ...environment, AUTH_ORIGIN: 'https://dojo.example.test' }
  const connect = (body: unknown, origin = ORIGIN) =>
    new Request(`${origin}/api/kiosk/session?branchId=${DOJO}`, {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  const secure = await kioskSessionResponse(
    connect({ credential: token }, secureEnvironment.AUTH_ORIGIN),
    secureEnvironment,
    NOW,
  )
  assert.equal(secure.status, 200)
  assert((secure.headers.get('Set-Cookie') ?? '').includes('__Host-bjj_kiosk='))
  assert((secure.headers.get('Set-Cookie') ?? '').includes('; Secure'))
  assert.equal(
    (
      await kioskSessionResponse(
        connect({ credential: token }, 'https://foreign.invalid'),
        environment,
        NOW,
      )
    ).status,
    403,
  )
  for (const body of [
    { credential: token, dojoId: DOJO },
    { credential: token, deviceId: target.targetId },
  ])
    assert.equal((await kioskSessionResponse(connect(body), environment, NOW)).status, 400)
  await database.exec(
    "CREATE TRIGGER fail_device_use BEFORE UPDATE OF last_used_at ON kiosk_devices BEGIN SELECT RAISE(ABORT,'synthetic use failure'); END",
  )
  assert.equal(
    (await kioskSessionResponse(request(`/api/kiosk/session?branchId=${DOJO}`), environment, NOW))
      .status,
    503,
  )
  await database.exec('DROP TRIGGER fail_device_use')
  const outcomes = await Promise.allSettled([
    rotateDeviceCredential(
      database,
      actor,
      DOJO,
      target.targetId,
      { version: 2, credential: randomCredential() },
      'device-boundary-rotate-race',
      NOW,
    ),
    store.revoke(actor, DOJO, target.targetId, { version: 2 }, 'device-boundary-revoke-race', NOW),
  ])
  assert.equal(outcomes.filter((outcome) => outcome.status === 'fulfilled').length, 1)
  assert(outcomes.some((outcome) => outcome.status === 'rejected' && conflict(outcome.reason)))
  assert.equal(
    (await kioskSessionResponse(request('/api/kiosk/session'), environment, NOW)).status,
    401,
  )
  const current = await database
    .prepare('SELECT version,revoked_at AS revokedAt FROM kiosk_devices WHERE id=?')
    .bind(target.targetId)
    .first<{ version: number; revokedAt: string | null }>()
  assert(current)
  if (current.revokedAt === null)
    await store.revoke(
      actor,
      DOJO,
      target.targetId,
      { version: current.version },
      'device-boundary-final-revoke',
      NOW,
    )
  const afterRevoke = await Promise.all(
    Array.from({ length: 5 }, () =>
      kioskSessionResponse(request('/api/kiosk/session'), environment, NOW),
    ),
  )
  assert(afterRevoke.every((response) => response.status === 401))
  const adminId = 'synthetic-device-branch-admin'
  await database
    .prepare(
      "INSERT INTO admins(id,google_sub,role,created_at,updated_at) VALUES (?,?,'branch_admin',?,?)",
    )
    .bind(adminId, adminId, NOW, NOW)
    .run()
  await database
    .prepare('INSERT INTO admin_dojo_permissions(admin_id,dojo_id,created_at) VALUES(?,?,?)')
    .bind(adminId, DOJO, NOW)
    .run()
  const session = await createAdminSessionStore(database).issue(adminId, NOW)
  const limited = { adminId, credential: session.credential, version: 1 }
  await assert.rejects(
    () =>
      store.register(
        limited,
        'rouge-gwangju',
        { name: '차단' },
        'device-boundary-foreign-admin',
        NOW,
      ),
    (error: unknown) => error instanceof AuthError && error.status === 403,
  )
  const allowed = await store.register(
    limited,
    DOJO,
    { name: '권한 가상 태블릿' },
    'device-boundary-allowed-key',
    NOW,
  )
  await database.prepare('DELETE FROM admin_dojo_permissions WHERE admin_id=?').bind(adminId).run()
  await assert.rejects(
    () =>
      store.register(
        limited,
        DOJO,
        { name: '권한 가상 태블릿' },
        'device-boundary-allowed-key',
        NOW,
      ),
    (error: unknown) => error instanceof AuthError && error.status === 403,
  )
  assert(allowed.targetId)
  console.log(
    '기기 지점 위조·중복 쿠키·관리자 API 분리·인증 환경 가상 키오스크 차단·HTTPS/Origin·DB 실패·교체/해제 경합·해제 후 동시 요청·관리자 지점 즉시 해제 검증 통과.',
  )
}
