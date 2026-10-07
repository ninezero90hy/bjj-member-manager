import { rotateDeviceCredential } from '../workers/devices/credentials.ts'
import { requireDeviceIdentity } from '../workers/devices/access.ts'
import { kioskSessionResponse } from '../workers/devices/session-router.ts'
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
  const listed = await store.list(actor, DOJO, 1, NOW)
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
    () => store.list(denied, DOJO, 1, NOW),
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
