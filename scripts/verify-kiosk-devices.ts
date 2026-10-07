import assert from 'node:assert/strict'
import type { D1Database } from '@cloudflare/workers-types'
import type { MemberActor } from '../workers/members/registration.ts'
import { createDeviceStore } from '../workers/devices/store.ts'
import { deviceManagementResponse } from '../workers/devices/router.ts'
import { AuthError } from '../workers/auth/http.ts'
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
