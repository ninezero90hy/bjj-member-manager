import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { getPlatformProxy, unstable_splitSqlQuery } from 'wrangler'
import type { D1Database } from '@cloudflare/workers-types'
import { adminAttendanceResponse } from '../../workers/attendance/admin-router.ts'
import { sessionCsrf } from '../../workers/auth/access.ts'
import { isRecord } from '../../workers/auth/http.ts'
import { adminAuthResponse } from '../../workers/auth/router.ts'
import { createAdminSessionStore } from '../../workers/auth/sessions.ts'
import { memberManagementResponse } from '../../workers/members/router.ts'
import { createMemberQueryStore } from '../../workers/members/queries.ts'
import { createProductStore } from '../../workers/products/store.ts'
import { productManagementResponse } from '../../workers/products/router.ts'

export const REFUND_TEST_BRANCH = 'attendance-test'
export const REFUND_TEST_ORIGIN = 'http://localhost:5173'
export const REFUND_TEST_RANGE = { startDate: '2027-02-01', endDate: '2027-02-05' }
const INITIAL_DAY = REFUND_TEST_RANGE.startDate
const atNoon = (day: string) => day + 'T03:00:00.000Z'
const CREATED = atNoon(INITIAL_DAY)

export async function expectAttendanceResponse(response: Response, status = 200) {
  const body: unknown = await response.json()
  assert.equal(response.status, status, JSON.stringify(body))
  assert(isRecord(body))
  return body
}

async function seed(database: D1Database) {
  const adminId = 'attendance-test-admin'
  await database.batch([
    database
      .prepare('INSERT INTO dojos(id,slug,name,created_at,updated_at) VALUES (?,?,?,?,?)')
      .bind(REFUND_TEST_BRANCH, REFUND_TEST_BRANCH, '가상 검증점', CREATED, CREATED),
    database
      .prepare(
        `INSERT INTO admins(id,google_sub,display_name,email,role,created_at,updated_at)
       VALUES (?,?,?,?,'branch_admin',?,?)`,
      )
      .bind(adminId, adminId, '가상 관리자', 'attendance@example.test', CREATED, CREATED),
    database
      .prepare('INSERT INTO admin_dojo_permissions(admin_id,dojo_id,created_at) VALUES (?,?,?)')
      .bind(adminId, REFUND_TEST_BRANCH, CREATED),
  ])
  const { credential } = await createAdminSessionStore(database).issue(adminId, CREATED)
  await database
    .prepare('UPDATE admin_sessions SET expires_at=? WHERE admin_id=?')
    .bind('2028-01-01T00:00:00.000Z', adminId)
    .run()
  return { adminId, credential, version: 1 }
}

async function attendanceFixture(database: D1Database) {
  const actor = await seed(database)
  const csrf = await sessionCsrf(actor.credential)
  const base = '/api/admin/dojos/' + REFUND_TEST_BRANCH
  let memberNumber = 3000

  function dispatch(request: Request, day: string, db = database) {
    const environment = {
      DB: db,
      AUTH_ENABLED: 'true',
      APP_ENV: 'test',
      AUTH_ORIGIN: new URL(request.url).origin,
      GOOGLE_CLIENT_ID: 'local-attendance-fixture',
      TEST_TODAY: day,
    }
    const clock = { now: () => new Date(atNoon(day)) }
    const path = new URL(request.url).pathname
    if (!path.startsWith('/api/admin/dojos/')) return adminAuthResponse(request, environment, clock)
    if (path.includes('/attendances')) return adminAttendanceResponse(request, environment, clock)
    if (path.endsWith('/products')) return productManagementResponse(request, environment, clock)
    return memberManagementResponse(request, environment, clock)
  }

  function request(
    path: string,
    day: string,
    method = 'GET',
    payload?: object,
    options: { key?: string; db?: D1Database } = {},
  ) {
    return dispatch(
      new Request(REFUND_TEST_ORIGIN + base + path, {
        method,
        headers: {
          Origin: REFUND_TEST_ORIGIN,
          Cookie: 'bjj_admin=' + actor.credential,
          'X-Bjj-Request': '1',
          'X-Bjj-Admin-Version': '1',
          'X-CSRF-Token': csrf,
          'Content-Type': 'application/json',
          'Idempotency-Key': options.key ?? crypto.randomUUID(),
          'X-Bjj-Product-Terms': '1',
        },
        ...(payload ? { body: JSON.stringify(payload) } : {}),
      }),
      day,
      options.db,
    )
  }

  async function addMember(name: string) {
    memberNumber += 1
    const id = 'synthetic-' + memberNumber
    await database
      .prepare(
        `INSERT INTO members(id,dojo_id,name,phone,phone_last4,registered_date,created_at,updated_at)
          VALUES(?,?,?,?,?,?,?,?)`,
      )
      .bind(
        id,
        REFUND_TEST_BRANCH,
        name,
        '0100000' + memberNumber,
        String(memberNumber),
        INITIAL_DAY,
        CREATED,
        CREATED,
      )
      .run()
    return id
  }

  async function product(name: string, type: 'months' | 'sessions' = 'months') {
    const terms =
      type === 'months'
        ? { type, durationMonths: 1, weeklyAttendanceDays: 7 }
        : { type, totalSessions: 10 }
    const { targetId } = await createProductStore(database).create(
      actor,
      REFUND_TEST_BRANCH,
      { name, isActive: true, salesTerms: '', ...terms },
      crypto.randomUUID(),
      CREATED,
    )
    return targetId
  }

  async function profile(memberId: string, day: string) {
    const result = await createMemberQueryStore(database).find(
      actor,
      REFUND_TEST_BRANCH,
      memberId,
      day,
      atNoon(day),
    )
    assert(result)
    return result
  }

  async function buy(memberId: string, productId: string, day: string, endDate?: string) {
    const current = await profile(memberId, day)
    await expectAttendanceResponse(
      await request(`/members/${memberId}/purchases`, day, 'POST', {
        productId,
        productVersion: 1,
        memberVersion: current.version,
        periodId: current.membership?.id ?? null,
        periodVersion: current.currentPeriodVersion ?? null,
        method: 'cash',
        note: '',
        expectedToday: day,
        actualPaidDate: day,
        termsConfirmed: true,
        ...(endDate ? { sessionPurchase: { startDate: day, endDate } } : { startDate: day }),
      }),
    )
    const next = await profile(memberId, day)
    assert(next.membership && next.membership.id !== current.membership?.id)
    return next.membership.id
  }

  async function refund(memberId: string, day: string) {
    const current = await profile(memberId, day)
    assert(current.membership)
    await expectAttendanceResponse(
      await request(`/members/${memberId}/refunds`, day, 'POST', {
        memberVersion: current.version,
        periodId: current.membership.id,
        periodVersion: current.currentPeriodVersion,
        refundDate: day,
        reason: '격리 검증 환불',
      }),
    )
  }

  async function attend(memberId: string, day: string) {
    const receipt = await expectAttendanceResponse(
      await request(`/members/${memberId}/attendances`, day, 'POST', {
        reason: '격리 검증 출석',
      }),
    )
    assert.equal(receipt.outcome, 'created')
    assert(typeof receipt.attendanceId === 'string')
    return receipt.attendanceId
  }

  async function rows(memberId: string) {
    return (
      await database
        .prepare(
          'SELECT * FROM attendances WHERE dojo_id=? AND member_id=? ORDER BY attendance_date',
        )
        .bind(REFUND_TEST_BRANCH, memberId)
        .all()
    ).results
  }

  return { actor, database, dispatch, request, product, addMember, buy, refund, attend, rows }
}

export type RefundAttendanceFixture = Awaited<ReturnType<typeof attendanceFixture>>

/** 작업마다 메모리 D1에 최신 마이그레이션을 적용한다. */
export async function withRefundAttendanceFixture(
  run: (fixture: RefundAttendanceFixture) => Promise<void>,
) {
  const platform = await getPlatformProxy<{ DB: D1Database }>({
    configPath: 'wrangler.jsonc',
    environment: 'test',
    envFiles: ['.env.worker.example'],
    persist: false,
    remoteBindings: false,
  })
  try {
    const database = platform.env.DB
    const migrations = new URL('../../migrations/', import.meta.url)
    const files = (await readdir(migrations)).filter((file) => file.endsWith('.sql')).sort()
    for (const file of files) {
      const sql = await readFile(new URL(file, migrations), 'utf8')
      await database.batch(
        unstable_splitSqlQuery(sql).map((statement) => database.prepare(statement)),
      )
    }
    await run(await attendanceFixture(database))
  } finally {
    await platform.dispose()
  }
}
