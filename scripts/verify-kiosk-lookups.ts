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
  assert(JSON.stringify(body).includes('가족민수'))
  assert(JSON.stringify(body).includes('가족지연'))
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
    displayName: '선택가상',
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

/** 후보 식별 변경·동명이인·과다 후보·SQL 실패에서 개인정보와 기존 확정 토큰을 보호한다. */
export async function verifyKioskPrivacy(database: D1Database, actor: MemberActor) {
  const { parseKioskLookup } = await import('../src/domain/kioskLookup.ts')
  const credential = randomCredential(),
    deviceId = crypto.randomUUID(),
    memberId = crypto.randomUUID()
  await database
    .prepare(
      'INSERT INTO kiosk_devices(id,dojo_id,name,credential_hash,created_by_admin_id,created_at,credential_expires_at) VALUES(?,?,?,?,?,?,?)',
    )
    .bind(
      deviceId,
      'rouge-suwon',
      '개인정보 검증 기기',
      await credentialHash(credential),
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
  const insertMember = (
    id: string,
    branch: string,
    name: string,
    lastFour: string,
    prefix = '0108888',
  ) =>
    database
      .prepare(
        'INSERT INTO members(id,dojo_id,name,phone,phone_last4,notes,registered_date,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)',
      )
      .bind(
        id,
        branch,
        name,
        `${prefix}${lastFour}`,
        lastFour,
        '태블릿에 노출되면 안 되는 개인 메모',
        '2026-10-07',
        NOW,
        NOW,
      )
      .run()
  await insertMember(memberId, 'rouge-suwon', '보호가상', '5555')
  await insertMember(crypto.randomUUID(), 'rouge-gwangju', '외부가상', '5555')
  const request = (path: string, body: unknown, origin = ORIGIN) =>
    new Request(`${ORIGIN}/api/kiosk/${path}?branchId=rouge-suwon`, {
      method: 'POST',
      headers: {
        Origin: origin,
        'Content-Type': 'application/json',
        Cookie: `bjj_kiosk=${credential}`,
      },
      body: JSON.stringify(body),
    })
  const lookup = async (lastFour = '5555') => {
    const response = await kioskLookupResponse(
      request('member-lookups', { lastFour }),
      environment,
      NOW,
    )
    assert.equal(response.status, 200)
    return parseKioskLookup(await response.json())
  }
  const select = (selectionToken: string) =>
    kioskLookupResponse(request('member-selections', { selectionToken }), environment, NOW)
  const first = await lookup()
  assert.equal(first.candidates.length, 1)
  const firstToken = first.candidates[0]!.selectionToken
  assert.equal((await select(firstToken)).status, 200)
  await database
    .prepare('UPDATE members SET name=?,version=version+1 WHERE id=?')
    .bind('수정가상', memberId)
    .run()
  assert.equal((await select(firstToken)).status, 409)
  const beforePhoneChange = (await lookup()).candidates[0]!.selectionToken
  await database
    .prepare('UPDATE members SET phone=?,phone_last4=?,version=version+1 WHERE id=?')
    .bind('01088889998', '9998', memberId)
    .run()
  assert.equal((await select(beforePhoneChange)).status, 409)
  await database
    .prepare('UPDATE members SET phone=?,phone_last4=?,version=version+1 WHERE id=?')
    .bind('01088885555', '5555', memberId)
    .run()
  const fresh = await lookup(),
    freshToken = fresh.candidates[0]!.selectionToken
  const before = await database
    .prepare('SELECT * FROM kiosk_selection_tokens WHERE device_id=?')
    .bind(deviceId)
    .all()
  await database.exec(
    "CREATE TRIGGER reject_kiosk_token BEFORE INSERT ON kiosk_selection_tokens BEGIN SELECT RAISE(ABORT,'synthetic token failure'); END",
  )
  const failed = await kioskLookupResponse(
    request('member-lookups', { lastFour: '5555' }),
    environment,
    NOW,
  )
  assert.equal(failed.status, 503)
  assert(!JSON.stringify(await failed.json()).includes('synthetic'))
  await database.exec('DROP TRIGGER reject_kiosk_token')
  assert.deepEqual(
    (
      await database
        .prepare('SELECT * FROM kiosk_selection_tokens WHERE device_id=?')
        .bind(deviceId)
        .all()
    ).results,
    before.results,
  )
  assert.equal((await select(freshToken)).status, 200)
  await insertMember(crypto.randomUUID(), 'rouge-suwon', '수정합상', '5555')
  const formerlyAmbiguous = await lookup()
  assert.deepEqual(formerlyAmbiguous.candidates.map(({ displayName }) => displayName).sort(), [
    '수정가상',
    '수정합상',
  ])
  const distinctToken = formerlyAmbiguous.candidates.find(
    (candidate) => candidate.displayName === '수정가상',
  )?.selectionToken
  assert(distinctToken)
  assert.equal((await select(distinctToken)).status, 200)
  await insertMember(crypto.randomUUID(), 'rouge-suwon', '수정가상', '5555')
  assert.equal((await select(distinctToken)).status, 409)
  assert.deepEqual(await lookup(), { outcome: 'manager_required', candidates: [] })
  assert.equal((await select(freshToken)).status, 409)
  const equivalentNames = [
    { lastFour: '7701', names: ['합성가', '합성가'.normalize('NFD')] },
    { lastFour: '7702', names: ['합성 가', '합성  가'] },
  ]
  for (const { lastFour, names } of equivalentNames) {
    for (const [index, name] of names.entries())
      await insertMember(crypto.randomUUID(), 'rouge-suwon', name, lastFour, `010888${index}`)
    assert.deepEqual(await lookup(lastFour), { outcome: 'manager_required', candidates: [] })
    const tokens = await database
      .prepare('SELECT token_hash FROM kiosk_selection_tokens WHERE device_id=?')
      .bind(deviceId)
      .all()
    assert.deepEqual(tokens.results, [])
  }
  for (let index = 0; index < 10; index++)
    await insertMember(crypto.randomUUID(), 'rouge-suwon', `후보${index}`, '4444')
  const ten = await lookup('4444')
  assert.equal(ten.outcome, 'choose')
  assert.equal(new Set(ten.candidates.map(({ displayName }) => displayName)).size, 10)
  await insertMember(crypto.randomUUID(), 'rouge-suwon', '후보10', '4444')
  assert.deepEqual(await lookup('4444'), { outcome: 'manager_required', candidates: [] })
  assert.deepEqual(await lookup('0007'), { outcome: 'not_found', candidates: [] })
  assert.equal(
    (
      await kioskLookupResponse(
        request('member-lookups', { lastFour: '5555' }, 'https://foreign.example'),
        environment,
        NOW,
      )
    ).status,
    403,
  )
  const oversized = new Request(`${ORIGIN}/api/kiosk/member-lookups?branchId=rouge-suwon`, {
    method: 'POST',
    headers: {
      Origin: ORIGIN,
      'Content-Type': 'application/json',
      Cookie: `bjj_kiosk=${credential}`,
    },
    body: ' '.repeat(4096) + JSON.stringify({ lastFour: '5555' }),
  })
  assert.equal((await kioskLookupResponse(oversized, environment, NOW)).status, 413)
  const duplicate = new Request(
    `${ORIGIN}/api/kiosk/member-lookups?branchId=rouge-suwon&branchId=rouge-suwon`,
    {
      method: 'POST',
      headers: {
        Origin: ORIGIN,
        'Content-Type': 'application/json',
        Cookie: `bjj_kiosk=${credential}`,
      },
      body: JSON.stringify({ lastFour: '5555' }),
    },
  )
  assert.equal((await kioskLookupResponse(duplicate, environment, NOW)).status, 400)
  await database.exec(
    "CREATE TRIGGER reject_kiosk_limit BEFORE UPDATE ON kiosk_request_limits BEGIN SELECT RAISE(ABORT,'synthetic limit failure'); END",
  )
  assert.equal(
    (await kioskLookupResponse(request('member-lookups', { lastFour: '5555' }), environment, NOW))
      .status,
    503,
  )
  await database.exec('DROP TRIGGER reject_kiosk_limit')
  console.log(
    '회원 식별 버전·다른 지점 비노출·구분 불가/과다 후보·SQL 토큰 롤백·DB 장애·4KiB 실제 본문·Origin/중복 지점 검증 통과.',
  )
}
