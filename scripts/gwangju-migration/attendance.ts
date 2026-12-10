import assert from 'node:assert/strict'
import type { D1Database } from '@cloudflare/workers-types'
import { credentialHash, randomCredential } from '../../workers/auth/http.ts'
import { sessionCsrf } from '../../workers/auth/access.ts'
import { createAdminSessionStore } from '../../workers/auth/sessions.ts'
import { kioskLookupResponse } from '../../workers/kiosk/router.ts'
import { kioskAttendanceResponse } from '../../workers/attendance/router.ts'
import { adminAttendanceResponse } from '../../workers/attendance/admin-router.ts'
import { parseKioskLookup } from '../../src/domain/kioskLookup.ts'
import { KIOSK_RECEIPT_TERMS_HEADER } from '../../src/domain/kioskAttendance.ts'

const ORIGIN = 'http://localhost:5173'
const DOJO = 'rouge-gwangju'
const NOW = '2026-10-07T00:00:00.000Z'

/** 같은 이관 D1에서 인증 관리자와 등록 기기의 출석·중복 차감을 대조한다. */
export async function verifyImportedAttendance(database: D1Database, adminCredential: string) {
  const deviceCredential = randomCredential()
  await database
    .prepare(
      `INSERT INTO kiosk_devices
    (id,dojo_id,name,credential_hash,created_by_admin_id,created_at,credential_expires_at)
    VALUES ('synthetic-gwangju-device',?,'가상 기기',?,'synthetic-admin',?,'2027-01-01T00:00:00.000Z')`,
    )
    .bind(DOJO, await credentialHash(deviceCredential), NOW)
    .run()
  const environment = {
    DB: database,
    APP_ENV: 'test',
    TEST_TODAY: '2026-10-07',
    AUTH_ENABLED: 'true',
    GOOGLE_CLIENT_ID: 'synthetic',
    AUTH_ORIGIN: ORIGIN,
  }
  const adminHeaders = {
    Cookie: `bjj_admin=${adminCredential}`,
    'X-CSRF-Token': await sessionCsrf(adminCredential),
  }
  const kioskHeaders = {
    Cookie: `bjj_kiosk=${deviceCredential}`,
    [KIOSK_RECEIPT_TERMS_HEADER]: '1',
  }
  const post = (url: string, headers: Record<string, string>, key: string, body: unknown) =>
    new Request(url, {
      method: 'POST',
      headers: {
        ...headers,
        Origin: ORIGIN,
        'Content-Type': 'application/json',
        'Idempotency-Key': key,
      },
      body: JSON.stringify(body),
    })
  const member = async (sourceId: string) => {
    const row = await database
      .prepare(
        `SELECT l.member_id AS memberId,l.period_id AS periodId,l.product_id AS productId
      FROM gwangju_import_contracts l WHERE l.source_id=?`,
      )
      .bind(sourceId)
      .first<{ memberId: string; periodId: string; productId: string }>()
    assert(row)
    return row
  }
  const remaining = async (periodId: string) =>
    (
      await database
        .prepare('SELECT remaining_sessions AS remaining FROM membership_periods WHERE id=?')
        .bind(periodId)
        .first<{ remaining: number }>()
    )?.remaining
  const memberState = async (target: { memberId: string; periodId: string }) =>
    (
      await database.batch([
        database.prepare('SELECT * FROM membership_periods WHERE id=?').bind(target.periodId),
        database
          .prepare('SELECT * FROM attendances WHERE dojo_id=? AND member_id=? ORDER BY id')
          .bind(DOJO, target.memberId),
        database
          .prepare('SELECT * FROM audit_logs WHERE dojo_id=? AND member_id=? ORDER BY id')
          .bind(DOJO, target.memberId),
        database
          .prepare('SELECT * FROM idempotency_requests WHERE dojo_id=? ORDER BY id')
          .bind(DOJO),
      ])
    ).map((result) => result.results)
  // 이관된 유효 0회와 잔여가 있는 만료를 서로 다른 계약으로 구분한다.
  for (const [sourceId, lastFour, expectedCode, expectedRemaining] of [
    ['contract-16', '0016', 'MEMBERSHIP_SESSIONS_EXHAUSTED', 0],
    ['contract-17', '0017', 'MEMBERSHIP_EXPIRED', 10],
  ] as const) {
    const target = await member(sourceId)
    const lookup = await kioskLookupResponse(
      post(
        `${ORIGIN}/api/kiosk/member-lookups?branchId=${DOJO}`,
        kioskHeaders,
        `lookup-${sourceId}`,
        { lastFour },
      ),
      environment,
      NOW,
    )
    assert.equal(lookup.status, 200)
    const candidates = parseKioskLookup(await lookup.json())
    assert.equal(candidates.candidates.length, 1)
    const selectionToken = candidates.candidates[0].selectionToken
    const before = await memberState(target)
    assert.equal(await remaining(target.periodId), expectedRemaining)
    const admin = await adminAttendanceResponse(
      post(
        `${ORIGIN}/api/admin/dojos/${DOJO}/members/${target.memberId}/attendances`,
        adminHeaders,
        `deny-admin-${sourceId}`,
        { reason: '가상 거절 출석' },
      ),
      environment,
      { now: () => new Date(NOW) },
    )
    assert.equal(admin.status, 409)
    assert.equal(((await admin.json()) as { code: string }).code, expectedCode)
    const kiosk = await kioskAttendanceResponse(
      post(
        `${ORIGIN}/api/kiosk/check-ins?branchId=${DOJO}`,
        kioskHeaders,
        `deny-kiosk-${sourceId}`,
        { selectionToken },
      ),
      environment,
      NOW,
    )
    assert.equal(kiosk.status, 409)
    assert.equal(((await kiosk.json()) as { code: string }).code, expectedCode)
    assert.deepEqual(await memberState(target), before, '거절은 기간·출석·감사를 변경하지 않는다')
  }
  // 현재 권한을 갖지 않거나 비활성인 세션의 조회·쓰기 거절을 같은 D1에서 검사한다.
  const sessionStore = createAdminSessionStore(database)
  const none = await sessionStore.issue('synthetic-no-access', NOW)
  const other = await sessionStore.issue('synthetic-other-admin', NOW)
  await database.prepare("UPDATE admins SET disabled_at=NULL WHERE id='synthetic-disabled'").run()
  const disabled = await sessionStore.issue('synthetic-disabled', NOW)
  await database
    .prepare("UPDATE admins SET disabled_at=? WHERE id='synthetic-disabled'")
    .bind(NOW)
    .run()
  const authorizedTarget = await member('contract-18')
  const beforeDenied = await memberState(authorizedTarget)
  for (const [credential, status, code] of [
    [none.credential, 403, 'FORBIDDEN'],
    [other.credential, 403, 'FORBIDDEN'],
    [disabled.credential, 401, 'SESSION_EXPIRED'],
  ] as const) {
    const headers = {
      Cookie: `bjj_admin=${credential}`,
      'X-CSRF-Token': await sessionCsrf(credential),
      Origin: ORIGIN,
      'X-Bjj-Request': '1',
    }
    const url = `${ORIGIN}/api/admin/dojos/${DOJO}/members/${authorizedTarget.memberId}/attendances`
    const read = await adminAttendanceResponse(new Request(url, { headers }), environment, {
      now: () => new Date(NOW),
    })
    assert.equal(read.status, status)
    assert.equal(((await read.json()) as { code: string }).code, code)
    const write = await adminAttendanceResponse(
      post(url, headers, `denied-${code}-${credential.slice(0, 4)}`, { reason: '가상 권한 거절' }),
      environment,
      { now: () => new Date(NOW) },
    )
    assert.equal(write.status, status)
    assert.equal(((await write.json()) as { code: string }).code, code)
  }
  assert.deepEqual(await memberState(authorizedTarget), beforeDenied)
  const otherDevice = randomCredential()
  await database
    .prepare(
      `INSERT INTO kiosk_devices(id,dojo_id,name,credential_hash,created_by_admin_id,created_at,credential_expires_at)
    VALUES ('synthetic-other-device','rouge-suwon','가상 타지점 기기',?,'synthetic-admin',?,'2027-01-01T00:00:00.000Z')`,
    )
    .bind(await credentialHash(otherDevice), NOW)
    .run()
  const wrongHeaders = { Cookie: `bjj_kiosk=${otherDevice}`, [KIOSK_RECEIPT_TERMS_HEADER]: '1' }
  const wrongLookup = await kioskLookupResponse(
    post(
      `${ORIGIN}/api/kiosk/member-lookups?branchId=${DOJO}`,
      wrongHeaders,
      'other-branch-lookup',
      { lastFour: '0018' },
    ),
    environment,
    NOW,
  )
  assert.equal(wrongLookup.status, 401)
  assert.equal(((await wrongLookup.json()) as { code: string }).code, 'DEVICE_UNAUTHORIZED')
  const wrongWrite = await kioskAttendanceResponse(
    post(`${ORIGIN}/api/kiosk/check-ins?branchId=${DOJO}`, wrongHeaders, 'other-branch-write', {
      selectionToken: 'A'.repeat(43),
    }),
    environment,
    NOW,
  )
  assert.equal(wrongWrite.status, 401)
  assert.equal(((await wrongWrite.json()) as { code: string }).code, 'DEVICE_UNAUTHORIZED')
  assert.deepEqual(await memberState(authorizedTarget), beforeDenied)
  const first = await member('contract-12')
  const lookup = await kioskLookupResponse(
    post(
      `${ORIGIN}/api/kiosk/member-lookups?branchId=${DOJO}`,
      kioskHeaders,
      'synthetic-lookup-12',
      { lastFour: '0012' },
    ),
    environment,
    NOW,
  )
  assert.equal(lookup.status, 200)
  const candidates = parseKioskLookup(await lookup.json())
  assert.equal(candidates.candidates.length, 1)
  const token = candidates.candidates[0].selectionToken
  const kiosk = () =>
    kioskAttendanceResponse(
      post(`${ORIGIN}/api/kiosk/check-ins?branchId=${DOJO}`, kioskHeaders, 'synthetic-kiosk-12', {
        selectionToken: token,
      }),
      environment,
      NOW,
    )
  assert.equal(await remaining(first.periodId), 6)
  assert.equal((await kiosk()).status, 200)
  assert.equal((await kiosk()).status, 200)
  assert.equal(await remaining(first.periodId), 5)
  const kioskStored = await database
    .prepare(
      'SELECT contract_product_id AS productId FROM attendances WHERE dojo_id=? AND member_id=?',
    )
    .bind(DOJO, first.memberId)
    .all<{ productId: string }>()
  assert.deepEqual(kioskStored.results, [{ productId: first.productId }])
  for (const [sourceId, before] of [['contract-13', 26]] as const) {
    const target = await member(sourceId)
    const checkIn = () =>
      adminAttendanceResponse(
        post(
          `${ORIGIN}/api/admin/dojos/${DOJO}/members/${target.memberId}/attendances`,
          adminHeaders,
          `synthetic-admin-${sourceId}`,
          { reason: '가상 수동 출석' },
        ),
        environment,
        { now: () => new Date(NOW) },
      )
    assert.equal(await remaining(target.periodId), before)
    assert.equal((await checkIn()).status, 200)
    assert.equal((await checkIn()).status, 200)
    assert.equal(await remaining(target.periodId), before - 1)
    const stored = await database
      .prepare(
        'SELECT contract_product_id AS productId FROM attendances WHERE dojo_id=? AND member_id=?',
      )
      .bind(DOJO, target.memberId)
      .all<{ productId: string }>()
    assert.deepEqual(stored.results, [{ productId: target.productId }])
  }
  // 마지막 1회를 같은 날 관리자와 기기가 동시에 사용해도 한 번만 차감한다.
  const last = await member('contract-14')
  const lastLookup = await kioskLookupResponse(
    post(
      `${ORIGIN}/api/kiosk/member-lookups?branchId=${DOJO}`,
      kioskHeaders,
      'synthetic-lookup-14',
      { lastFour: '0014' },
    ),
    environment,
    NOW,
  )
  assert.equal(lastLookup.status, 200)
  const lastToken = parseKioskLookup(await lastLookup.json()).candidates[0].selectionToken
  const [adminRace, kioskRace] = await Promise.all([
    adminAttendanceResponse(
      post(
        `${ORIGIN}/api/admin/dojos/${DOJO}/members/${last.memberId}/attendances`,
        adminHeaders,
        'synthetic-admin-race',
        { reason: '가상 동시 출석' },
      ),
      environment,
      { now: () => new Date(NOW) },
    ),
    kioskAttendanceResponse(
      post(`${ORIGIN}/api/kiosk/check-ins?branchId=${DOJO}`, kioskHeaders, 'synthetic-kiosk-race', {
        selectionToken: lastToken,
      }),
      environment,
      NOW,
    ),
  ])
  assert([adminRace.status, kioskRace.status].includes(200))
  assert([adminRace.status, kioskRace.status].every((status) => status === 200 || status === 409))
  assert.equal(await remaining(last.periodId), 0)
  const lastRows = await database
    .prepare(
      'SELECT contract_product_id AS productId FROM attendances WHERE dojo_id=? AND member_id=?',
    )
    .bind(DOJO, last.memberId)
    .all<{ productId: string }>()
  assert.deepEqual(lastRows.results, [{ productId: last.productId }])
  // 이미 출석한 회원을 다른 경로와 다른 키로 다시 요청한다.
  const crossPath = await adminAttendanceResponse(
    post(
      `${ORIGIN}/api/admin/dojos/${DOJO}/members/${first.memberId}/attendances`,
      adminHeaders,
      'synthetic-cross-path',
      { reason: '가상 교차 출석' },
    ),
    environment,
    { now: () => new Date(NOW) },
  )
  assert.equal(crossPath.status, 200)
  assert.equal(((await crossPath.json()) as { outcome: string }).outcome, 'already_checked_in')
  assert.equal(await remaining(first.periodId), 5)
  // 유효한 선택 토큰 발급 후 휴회가 생겨도 두 경로 모두 차단한다.
  const paused = await member('contract-15')
  const pauseLookup = await kioskLookupResponse(
    post(
      `${ORIGIN}/api/kiosk/member-lookups?branchId=${DOJO}`,
      kioskHeaders,
      'synthetic-lookup-15',
      { lastFour: '0015' },
    ),
    environment,
    NOW,
  )
  assert.equal(pauseLookup.status, 200)
  const pauseToken = parseKioskLookup(await pauseLookup.json()).candidates[0].selectionToken
  await database
    .prepare(
      `INSERT INTO membership_pauses(id,dojo_id,member_id,period_id,requested_start_date,requested_end_date,actual_start_date,actual_end_date,granted_days,created_by_admin_id,created_at)
    VALUES('synthetic-pause',?,?,?,'2026-10-07','2026-10-07','2026-10-07','2026-10-07',1,'synthetic-admin',?)`,
    )
    .bind(DOJO, paused.memberId, paused.periodId, NOW)
    .run()
  const pausedAdmin = await adminAttendanceResponse(
    post(
      `${ORIGIN}/api/admin/dojos/${DOJO}/members/${paused.memberId}/attendances`,
      adminHeaders,
      'synthetic-paused-admin',
      { reason: '가상 휴회' },
    ),
    environment,
    { now: () => new Date(NOW) },
  )
  const pausedKiosk = await kioskAttendanceResponse(
    post(`${ORIGIN}/api/kiosk/check-ins?branchId=${DOJO}`, kioskHeaders, 'synthetic-paused-kiosk', {
      selectionToken: pauseToken,
    }),
    environment,
    NOW,
  )
  assert.equal(pausedAdmin.status, 409)
  assert.equal(pausedKiosk.status, 409)
  assert.equal(await remaining(paused.periodId), 10)
  const pausedCount = await database
    .prepare('SELECT count(*) AS count FROM attendances WHERE dojo_id=? AND member_id=?')
    .bind(DOJO, paused.memberId)
    .first<{ count: number }>()
  assert.equal(pausedCount?.count, 0)
  const expired = await member('contract-0')
  const denied = await adminAttendanceResponse(
    post(
      `${ORIGIN}/api/admin/dojos/${DOJO}/members/${expired.memberId}/attendances`,
      adminHeaders,
      'synthetic-expired',
      { reason: '가상 만료 출석' },
    ),
    environment,
    { now: () => new Date(NOW) },
  )
  assert.equal(denied.status, 409)
  assert.equal(await remaining(expired.periodId), 0)
}
