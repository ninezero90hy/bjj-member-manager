import { parseAdminDashboard } from '../src/domain/adminDashboard.ts'
import { verifyAttendanceRangeRuntime } from './verify-attendance-range.ts'
import { todayInSeoul, addDays } from '../src/domain/membership.ts'
import {
  parseAttendanceList,
  parseAttendanceReceipt,
  parseAttendanceChanges,
  parseAttendanceRange,
} from '../src/domain/adminAttendance.ts'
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
  const today = todayInSeoul(now)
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
        addDays(today, -1),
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
        addDays(today, -1),
        addDays(today, 30),
        now.toISOString(),
        now.toISOString(),
      ),
    database
      .prepare('UPDATE members SET current_period_id=? WHERE id=?')
      .bind(runtimePeriod, runtimeMember),
  ])
  await database
    .prepare(
      `INSERT INTO membership_purchases
       (id, dojo_id, member_id, period_id, product_id, product_name_snapshot, duration_months_snapshot,
        sales_terms_snapshot_json, calculated_start_date, calculated_end_date, created_by_admin_id, purchased_at, created_at,
        membership_type, weekly_attendance_days, total_sessions, initial_remaining_sessions, initial_remaining_reason)
       SELECT ?, dojo_id, ?, ?, product_id, product_name_snapshot, duration_months_snapshot,
        sales_terms_snapshot_json, ?, ?, created_by_admin_id, ?, ?,
        membership_type, weekly_attendance_days, total_sessions, initial_remaining_sessions, initial_remaining_reason
       FROM membership_purchases WHERE id = 'fixture-suwon-active-purchase'`,
    )
    .bind(
      crypto.randomUUID(),
      runtimeMember,
      runtimePeriod,
      addDays(today, -1),
      addDays(today, 30),
      now.toISOString(),
      now.toISOString(),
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
    const membersPath = `/api/admin/dojos/${dojo}/members`
    const memberDirectory = await runtimeFetch(membersPath, {
      headers: adminHeaders,
    })
    assert.equal(memberDirectory.status, 200)
    assert.equal(memberDirectory.headers.get('Cache-Control'), 'no-store')
    const productPath = `${membersPath}?q=HTTP%20synthetic&status=active&productIds=rouge-suwon-month-1`
    const filtered = await runtimeFetch(productPath, { headers: adminHeaders })
    assert.equal(filtered.status, 200)
    const filteredBody: unknown = await filtered.json()
    assert(
      filteredBody &&
        typeof filteredBody === 'object' &&
        'members' in filteredBody &&
        Array.isArray(filteredBody.members),
    )
    assert(
      filteredBody.members.some(
        (member: unknown) =>
          member && typeof member === 'object' && 'id' in member && member.id === runtimeMember,
      ),
    )
    assert('productIds' in filteredBody)
    assert.deepEqual(filteredBody.productIds, ['rouge-suwon-month-1'])
    for (const productIds of ['bad%21', 'rouge-gwangju-month-1']) {
      const path = `${membersPath}?productIds=${productIds}`
      assert.equal((await runtimeFetch(path, { headers: adminHeaders })).status, 400)
      assert.equal(
        (await runtimeFetch(path, { headers: { ...adminHeaders, Cookie: '' } })).status,
        401,
      )
    }
    const removedExport = await runtimeFetch(`/api/admin/dojos/${dojo}/member-export`, {
      headers: adminHeaders,
    })
    assert.equal(removedExport.status, 404)
    assert.equal(removedExport.headers.get('Cache-Control'), 'no-store')
    assert.match(removedExport.headers.get('Content-Type') ?? '', /^application\/json\b/u)
    assert.deepEqual(await removedExport.json(), {
      code: 'NOT_FOUND',
      message: '경로를 찾을 수 없습니다.',
    })
    assert.equal(
      (
        await runtimeFetch(membersPath, {
          headers: { ...adminHeaders, Origin: 'https://foreign.example' },
        })
      ).status,
      403,
    )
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
    assert.equal(selectedBody.today, today)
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
    assert.equal(saved.attendanceDate, today)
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
    const attendanceBase = `/api/admin/dojos/${dojo}/members/${runtimeMember}/attendances`
    const manual = (
      key = 'runtime-admin-manual-key',
      headers: Record<string, string> = {},
      body: unknown = { reason: '태블릿 중복 확인' },
    ) =>
      runtimeFetch(attendanceBase, {
        method: 'POST',
        headers: { ...adminHeaders, 'Idempotency-Key': key, ...headers },
        body: JSON.stringify(body),
      })
    assert.equal(
      (await manual('runtime-admin-origin-key', { Origin: 'http://invalid.example' })).status,
      403,
    )
    assert.equal(
      (await manual('runtime-admin-csrf-key', { 'X-CSRF-Token': 'invalid' })).status,
      403,
    )
    assert.equal(
      (await manual('runtime-admin-cookie-key', { Cookie: kioskHeaders.Cookie })).status,
      401,
    )
    assert.equal((await manual('runtime-admin-reason-key', {}, { reason: ' ' })).status, 400)
    assert.equal(
      (
        await manual(
          'runtime-admin-date-key',
          {},
          { reason: '지정 날짜 거절', attendanceDate: today },
        )
      ).status,
      400,
    )
    assert.equal(
      (
        await manual('runtime-admin-version-key', {
          'X-Bjj-Admin-Version': String(actor.version + 1),
        })
      ).status,
      409,
    )
    const manualResponse = await manual()
    assert.equal(manualResponse.status, 200)
    const manualReceipt = parseAttendanceReceipt(await manualResponse.json(), dojo)
    assert.equal(manualReceipt.attendanceId, saved.attendanceId)
    assert.equal(manualReceipt.checkedInAt, saved.checkedInAt)
    assert.equal(manualReceipt.outcome, 'already_checked_in')
    const correction = await runtimeFetch(`${attendanceBase}/${saved.attendanceId}`, {
      method: 'PATCH',
      headers: { ...adminHeaders, 'Idempotency-Key': 'runtime-admin-correction-key' },
      body: JSON.stringify({
        version: 1,
        checkedInAt: saved.checkedInAt,
        reason: '동일 시각 확인 정정',
      }),
    })
    assert.equal(correction.status, 200)
    assert.equal(parseAttendanceReceipt(await correction.json(), dojo).version, 2)
    const memberAttendance = await runtimeFetch(`${attendanceBase}?page=1`, {
      headers: adminHeaders,
    })
    assert.equal(memberAttendance.status, 200)
    assert.equal(memberAttendance.headers.get('Cache-Control'), 'no-store')
    assert.equal(
      parseAttendanceList(await memberAttendance.json(), dojo, runtimeMember, null).entries[0]
        .version,
      2,
    )
    const dailyAttendance = await runtimeFetch(
      `/api/admin/dojos/${dojo}/attendances?date=${today}`,
      { headers: adminHeaders },
    )
    assert.equal(dailyAttendance.status, 200)
    assert(
      parseAttendanceRange(await dailyAttendance.json(), dojo, {
        startDate: today,
        endDate: today,
      }).entries.some((entry) => entry.id === saved.attendanceId),
    )
    const changesResponse = await runtimeFetch(`${attendanceBase}/changes?page=1`, {
      headers: adminHeaders,
    })
    assert.equal(changesResponse.status, 200)
    assert.equal(
      parseAttendanceChanges(await changesResponse.json(), dojo, runtimeMember).entries.length,
      2,
    )
    assert.equal(
      (await runtimeFetch(`${attendanceBase}?date=${today}`, { headers: adminHeaders })).status,
      400,
    )
    assert.equal(
      (
        await runtimeFetch(
          `/api/admin/dojos/rouge-gwangju/members/${runtimeMember}/attendances?page=1`,
          { headers: adminHeaders },
        )
      ).status,
      404,
    )
    await verifyAttendanceRangeRuntime(
      database,
      runtimeActor,
      today,
      now.toISOString(),
      runtimeFetch,
    )
    const dashboard = async () => {
      const response = await runtimeFetch(`/api/admin/dojos/${dojo}/dashboard`, {
        headers: adminHeaders,
      })
      assert.equal(response.status, 200)
      assert.equal(response.headers.get('Cache-Control'), 'no-store')
      const result = parseAdminDashboard(await response.json(), dojo)
      assert.equal(result.today, today)
      return result
    }
    const beforePause = await dashboard()
    const storedDaily = await database
      .prepare('SELECT COUNT(*) AS total FROM attendances WHERE dojo_id=? AND attendance_date=?')
      .bind(dojo, today)
      .first<{ total: number }>()
    assert.equal(beforePause.attendanceCount, storedDaily?.total)
    assert.equal(
      (
        await runtimeFetch(`/api/admin/dojos/${dojo}/dashboard?date=${today}`, {
          headers: adminHeaders,
        })
      ).status,
      400,
    )
    assert.equal(
      (
        await runtimeFetch(`/api/admin/dojos/${dojo}/dashboard`, {
          method: 'POST',
          headers: adminHeaders,
        })
      ).status,
      405,
    )
    assert.equal(
      (
        await runtimeFetch(`/api/admin/dojos/${dojo}/dashboard`, {
          headers: { ...adminHeaders, Origin: 'https://foreign.example' },
        })
      ).status,
      403,
    )
    assert.equal(
      (
        await runtimeFetch(`/api/admin/dojos/${dojo}/dashboard`, {
          headers: { ...adminHeaders, 'X-Bjj-Admin-Version': '999' },
        })
      ).status,
      409,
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
        today,
        today,
        today,
        today,
        1,
        actor.adminId,
        now.toISOString(),
      )
      .run()
    assert.equal((await dashboard()).activeCount, beforePause.activeCount - 1)
    assert.equal((await dashboard()).attendanceCount, beforePause.attendanceCount)
    assert.equal(parseKioskSelection(await (await select()).json()).status, 'paused')
    const paused = await checkIn('runtime-attendance-paused-key')
    assert.equal(paused.status, 409)
    assert.deepEqual(await paused.json(), {
      code: 'MEMBERSHIP_PAUSED',
      message: '현재 회원권으로 출석할 수 없습니다.',
    })
    assert.equal(parseKioskAttendance(await (await checkIn()).json()).replayed, true)
    assert.equal((await manual('runtime-admin-paused-key')).status, 409)
    assert.equal(parseAttendanceReceipt(await (await manual()).json(), dojo).replayed, true)
    await database
      .prepare(
        "UPDATE membership_pauses SET status='cancelled',actual_start_date=NULL,actual_end_date=NULL,resolved_by_admin_id=?,resolved_at=? WHERE id=?",
      )
      .bind(actor.adminId, now.toISOString(), pauseId)
      .run()
    assert.equal(parseKioskSelection(await (await select()).json()).status, 'active')
    assert.equal((await dashboard()).activeCount, beforePause.activeCount)
    await database
      .prepare("UPDATE membership_periods SET status='refunded',version=version+1 WHERE id=?")
      .bind(runtimePeriod)
      .run()
    assert.equal(parseKioskSelection(await (await select()).json()).status, 'refunded')
    assert.equal((await dashboard()).activeCount, beforePause.activeCount - 1)
    assert.equal((await dashboard()).attendanceCount, beforePause.attendanceCount)
    const refunded = await checkIn('runtime-attendance-refunded-key')
    assert.equal(refunded.status, 409)
    const refundedBody: unknown = await refunded.json()
    assert(refundedBody && typeof refundedBody === 'object' && 'code' in refundedBody)
    assert.equal(refundedBody.code, 'MEMBERSHIP_REFUNDED')
    assert.equal(
      parseKioskAttendance(await (await checkIn()).json()).attendanceId,
      saved.attendanceId,
    )
    assert.equal((await manual('runtime-admin-refunded-key')).status, 409)
    assert.equal(parseAttendanceReceipt(await (await manual()).json(), dojo).replayed, true)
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
      '실제 원래 Worker 라우팅의 로컬 HTTP 인증 회원 조회·제거된 내보내기 경로 JSON 404·기기 등록/발급/연결·관리자 출석 조회/수동/정정/감사·Origin/CSRF/버전·휴회/환불 새 요청/같은 키·지점 경계·해제 즉시 차단 검증 통과.',
    )
  } finally {
    await worker.stop()
  }
}
