import assert from 'node:assert/strict'
import type { D1Database } from '@cloudflare/workers-types'
import type { MemberActor } from '../workers/members/registration.ts'
import { credentialHash, randomCredential } from '../workers/auth/http.ts'
import { kioskLookupResponse } from '../workers/kiosk/router.ts'
const NOW = '2026-10-07T00:00:00.000Z'
const ORIGIN = 'http://localhost:5173'
/** 격리 D1에서 실제 후보·가족 번호·지점 경계·동시 호출 제한을 검사한다. */
export async function verifyKioskLookups(database: D1Database, actor: MemberActor) {
  const credential = randomCredential()
  const deviceId = crypto.randomUUID()
  await database
    .prepare(
      'INSERT INTO kiosk_devices(id,dojo_id,name,credential_hash,created_by_admin_id,created_at,credential_expires_at) VALUES(?,?,?,?,?,?,?)',
    )
    .bind(
      deviceId,
      'rouge-suwon',
      '조회 검증 기기',
      await credentialHash(credential),
      actor.adminId,
      NOW,
      '2027-01-01T00:00:00.000Z',
    )
    .run()
  const environment = {
    DB: database,
    APP_ENV: 'test',
    AUTH_ENABLED: 'true',
    GOOGLE_CLIENT_ID: 'local-test',
    AUTH_ORIGIN: ORIGIN,
  }
  const request = (body: unknown = { lastFour: '7777' }, branch = 'rouge-suwon') =>
    new Request(`${ORIGIN}/api/kiosk/member-lookups?branchId=${branch}`, {
      method: 'POST',
      headers: {
        Origin: ORIGIN,
        'Content-Type': 'application/json',
        Cookie: `bjj_kiosk=${credential}`,
      },
      body: JSON.stringify(body),
    })
  const denied = await kioskLookupResponse(
    request({ lastFour: '7777' }, 'rouge-gwangju'),
    environment,
    NOW,
  )
  assert.equal(denied.status, 401)
  for (const lastFour of ['7', '12345', 'abcd', 1234])
    assert.equal((await kioskLookupResponse(request({ lastFour }), environment, NOW)).status, 400)
  assert.equal(
    (await kioskLookupResponse(request({ lastFour: '7777', deviceId }), environment, NOW)).status,
    400,
  )
  for (const name of ['가족민수', '가족지연'])
    await database
      .prepare(
        'INSERT INTO members(id,dojo_id,name,phone,phone_last4,registered_date,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)',
      )
      .bind(crypto.randomUUID(), 'rouge-suwon', name, '01099997777', '7777', '2026-10-07', NOW, NOW)
      .run()
  const result = await kioskLookupResponse(request(), environment, NOW)
  assert.equal(result.status, 200)
  assert.equal(result.headers.get('Cache-Control'), 'no-store')
  const body: unknown = await result.json()
  assert(body && typeof body === 'object' && 'candidates' in body && Array.isArray(body.candidates))
  assert.equal(body.candidates.length, 2)
  assert(JSON.stringify(body).includes('가**수'))
  assert(JSON.stringify(body).includes('가**연'))
  const parallel = await Promise.all(
    Array.from({ length: 25 }, () => kioskLookupResponse(request(), environment, NOW)),
  )
  assert.equal(parallel.filter((response) => response.status === 200).length, 19)
  assert.equal(parallel.filter((response) => response.status === 429).length, 6)
  assert.equal(
    (
      await kioskLookupResponse(
        request({ lastFour: '0007' }),
        environment,
        '2026-10-07T00:01:00.000Z',
      )
    ).status,
    200,
  )
  await database
    .prepare('UPDATE kiosk_devices SET revoked_at=? WHERE id=?')
    .bind(NOW, deviceId)
    .run()
  assert.equal((await kioskLookupResponse(request(), environment, NOW)).status, 401)
  console.log(
    '등록 기기 후보 조회·가족 공유 번호·지점 경계·20회 동시 호출 제한·윈도 갱신·해제 차단 검증 통과.',
  )
}

/** 다른 기기·지점·만료·새 조회·교체·탈퇴로 선택 토큰을 재사용할 수 없는지 검사한다. */
export async function verifyKioskSelections(database: D1Database, actor: MemberActor) {
  const deviceId = crypto.randomUUID(),
    credential = randomCredential(),
    otherCredential = randomCredential()
  for (const [id, secret] of [
    [deviceId, credential],
    [crypto.randomUUID(), otherCredential],
  ])
    await database
      .prepare(
        'INSERT INTO kiosk_devices(id,dojo_id,name,credential_hash,created_by_admin_id,created_at,credential_expires_at) VALUES(?,?,?,?,?,?,?)',
      )
      .bind(
        id!,
        'rouge-suwon',
        '선택 검증 기기',
        await credentialHash(secret!),
        actor.adminId,
        NOW,
        '2027-01-01T00:00:00.000Z',
      )
      .run()
  const environment = {
    DB: database,
    APP_ENV: 'test',
    TEST_TODAY: '2026-10-07',
    AUTH_ENABLED: 'true',
    GOOGLE_CLIENT_ID: 'local-test',
    AUTH_ORIGIN: ORIGIN,
  }
  const memberId = crypto.randomUUID()
  await database
    .prepare(
      'INSERT INTO members(id,dojo_id,name,phone,phone_last4,registered_date,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)',
    )
    .bind(memberId, 'rouge-suwon', '선택가상', '01099996666', '6666', '2026-10-07', NOW, NOW)
    .run()
  const request = (path: string, body: unknown, secret = credential, branch = 'rouge-suwon') =>
    new Request(`${ORIGIN}/api/kiosk/${path}?branchId=${branch}`, {
      method: 'POST',
      headers: {
        Origin: ORIGIN,
        'Content-Type': 'application/json',
        Cookie: `bjj_kiosk=${secret}`,
      },
      body: JSON.stringify(body),
    })
  const lookup = async () => {
    const response = await kioskLookupResponse(
      request('member-lookups', { lastFour: '6666' }),
      environment,
      NOW,
    )
    assert.equal(response.status, 200)
    const { parseKioskLookup } = await import('../src/domain/kioskLookup.ts')
    const body = parseKioskLookup(await response.json())
    assert.equal(body.candidates.length, 1)
    return body.candidates[0]!.selectionToken
  }
  const select = (selectionToken: string, secret = credential, branch = 'rouge-suwon', now = NOW) =>
    kioskLookupResponse(
      request('member-selections', { selectionToken }, secret, branch),
      environment,
      now,
    )
  const token = await lookup()
  const selected = await select(token)
  assert.equal(selected.status, 200)
  assert.deepEqual(await selected.json(), {
    displayName: '선**상',
    today: '2026-10-07',
    status: 'none',
    productName: null,
    endDate: null,
    remainingDays: 0,
  })
  assert.equal((await select(token, otherCredential)).status, 409)
  assert.equal((await select(token, credential, 'rouge-gwangju')).status, 401)
  assert.equal(
    (await select(token, credential, 'rouge-suwon', '2026-10-07T00:00:30.000Z')).status,
    409,
  )
  const replaced = await lookup()
  assert.notEqual(replaced, token)
  assert.equal((await select(token)).status, 409)
  assert.equal((await select(replaced)).status, 200)
  const stored = await database
    .prepare('SELECT * FROM kiosk_selection_tokens WHERE device_id=?')
    .bind(deviceId)
    .all()
  assert.equal(stored.results.length, 1)
  assert(!JSON.stringify(stored.results).includes(replaced))
  await database
    .prepare('UPDATE kiosk_devices SET version=version+1 WHERE id=?')
    .bind(deviceId)
    .run()
  assert.equal((await select(replaced)).status, 409)
  const beforeWithdrawal = await lookup()
  await database.prepare('UPDATE members SET withdrawn_at=? WHERE id=?').bind(NOW, memberId).run()
  assert.equal((await select(beforeWithdrawal)).status, 409)
  await database
    .prepare('UPDATE kiosk_devices SET revoked_at=? WHERE id=?')
    .bind(NOW, deviceId)
    .run()
  assert.equal((await select(beforeWithdrawal)).status, 401)
  console.log(
    '30초 선택 토큰·기기/지점/버전·조회 교체·탈퇴·해제 차단·해시 전용 저장·최소 DTO 검증 통과.',
  )
}
