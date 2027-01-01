import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { getPlatformProxy, unstable_splitSqlQuery } from 'wrangler'
import type { D1Database } from '@cloudflare/workers-types'
import { sessionCsrf } from '../../workers/auth/access.ts'
import { credentialHash, isRecord, randomCredential } from '../../workers/auth/http.ts'
import { createAdminSessionStore } from '../../workers/auth/sessions.ts'
import { memberManagementResponse } from '../../workers/members/router.ts'
import { createMemberRegistrationStore } from '../../workers/members/registration.ts'
import { createMemberQueryStore } from '../../workers/members/queries.ts'
import { createProductStore } from '../../workers/products/store.ts'
import { kioskLookupResponse } from '../../workers/kiosk/router.ts'
import { kioskAttendanceResponse } from '../../workers/attendance/router.ts'
import { adminAttendanceResponse } from '../../workers/attendance/admin-router.ts'
import { seoulDateAt } from '../../src/domain/membership.ts'
import { parseKioskLookup, parseKioskSelection } from '../../src/domain/kioskLookup.ts'
import {
  KIOSK_ATTENDANCE_DAY_HEADER,
  KIOSK_ATTENDANCE_RETRY_HEADER,
  KIOSK_RECEIPT_TERMS_HEADER,
  KIOSK_RECEIPT_WEEKLY_HEADER,
  parseKioskAttendance,
} from '../../src/domain/kioskAttendance.ts'
import { parseAttendanceReceipt } from '../../src/domain/adminAttendance.ts'

export const PREPAID_DOJO = 'rouge-suwon'
export const OTHER_DOJO = 'prepaid-other-dojo'
export const INITIAL_DAY = '2027-02-01'
const ORIGIN = 'http://localhost:5173'
export const atNoon = (day: string) => day + 'T03:00:00.000Z'
const CREATED_AT = atNoon(INITIAL_DAY)
export const FIRST_EXPIRY = '2027-02-28'
export const NEXT_START = '2027-03-01'

export async function responseBody(response: Response, status = 200, code?: string) {
  const body: unknown = await response.json()
  assert.equal(response.status, status, JSON.stringify(body))
  assert(isRecord(body))
  if (code) assert.equal(body.code, code, JSON.stringify(body))
  return body
}

export type Customer = { id: string; lastFour: string }
export type Product = { id: string; version: number }

export async function prepaidFixture(database: D1Database) {
  const environment = {
    DB: database,
    AUTH_ENABLED: 'true',
    APP_ENV: 'test',
    AUTH_ORIGIN: ORIGIN,
    GOOGLE_CLIENT_ID: 'isolated-prepaid-fixture',
  }
  const branch = PREPAID_DOJO
  await database.batch(
    [branch, OTHER_DOJO].map((id) =>
      database
        .prepare('INSERT INTO dojos(id,slug,name,created_at,updated_at) VALUES (?,?,?,?,?)')
        .bind(id, id, id, CREATED_AT, CREATED_AT),
    ),
  )
  const accounts = await Promise.all(
    [branch, OTHER_DOJO].map(async (id) => {
      const adminId = 'admin-' + id
      await database.batch([
        database
          .prepare(
            `INSERT INTO admins(id,google_sub,role,created_at,updated_at)
        VALUES (?,?,'branch_admin',?,?)`,
          )
          .bind(adminId, adminId, CREATED_AT, CREATED_AT),
        database
          .prepare('INSERT INTO admin_dojo_permissions(admin_id,dojo_id,created_at) VALUES (?,?,?)')
          .bind(adminId, id, CREATED_AT),
      ])
      const { credential } = await createAdminSessionStore(database).issue(adminId, CREATED_AT)
      await database
        .prepare('UPDATE admin_sessions SET expires_at=? WHERE admin_id=?')
        .bind('2027-12-01T00:00:00.000Z', adminId)
        .run()
      return { adminId, credential, version: 1, csrf: await sessionCsrf(credential) }
    }),
  )
  const [actor, unauthorized] = accounts
  const query = createMemberQueryStore(database)
  const products = createProductStore(database)
  let sequence = 3000

  function send(
    customer: Customer,
    endpoint: string,
    day: string,
    body?: object,
    options: {
      key?: string
      now?: string
      unauthorized?: boolean
      method?: string
      branch?: string
      db?: D1Database
    } = {},
  ) {
    const account = options.unauthorized ? unauthorized : actor
    const selectedBranch = options.branch ?? branch
    const request = new Request(
      `${ORIGIN}/api/admin/dojos/${selectedBranch}/members/${customer.id}${endpoint}`,
      {
        method: options.method ?? (body ? 'POST' : 'GET'),
        headers: {
          Origin: ORIGIN,
          Cookie: 'bjj_admin=' + account.credential,
          'X-Bjj-Request': '1',
          'X-Bjj-Admin-Version': '1',
          'X-CSRF-Token': account.csrf,
          'Content-Type': 'application/json',
          'Idempotency-Key': options.key ?? crypto.randomUUID(),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      },
    )
    return memberManagementResponse(
      request,
      { ...environment, DB: options.db ?? database, TEST_TODAY: day },
      { now: () => new Date(options.now ?? atNoon(day)) },
    )
  }

  async function addMember(): Promise<Customer> {
    sequence += 1
    const lastFour = String(sequence)
    const member = await createMemberRegistrationStore(database).register(
      actor,
      branch,
      {
        name: '합성 예약 검증 ' + lastFour,
        phone: '0102299' + lastFour,
        registeredDate: INITIAL_DAY,
        note: '',
      },
      crypto.randomUUID(),
      CREATED_AT,
    )
    return { id: member.id, lastFour }
  }

  async function product(days: number, durationMonths = 1): Promise<Product> {
    const result = await products.create(
      actor,
      branch,
      {
        type: 'months',
        name: `${durationMonths}개월 주 ${days}일`,
        weeklyAttendanceDays: days,
        durationMonths,
        salesTerms: '합성 상품',
        isActive: true,
      },
      crypto.randomUUID(),
      CREATED_AT,
    )
    return { id: result.targetId, version: result.version }
  }

  async function sessionMember(remaining = 1) {
    const member = await addMember()
    const created = await products.create(
      actor,
      branch,
      {
        name: '합성 휴회 3회권 ' + member.lastFour,
        type: 'sessions',
        totalSessions: 3,
        isActive: true,
        salesTerms: '',
      },
      crypto.randomUUID(),
      CREATED_AT,
    )
    await buy(member, { id: created.targetId, version: created.version }, INITIAL_DAY, {
      sessionPurchase: {
        startDate: INITIAL_DAY,
        endDate: FIRST_EXPIRY,
        initialRemainingSessions: remaining,
        initialRemainingReason: '휴회 검증',
      },
    })
    return member
  }

  async function profile(customer: Customer, today: string) {
    const member = await query.find(actor, branch, customer.id, today, atNoon(today))
    assert(member)
    return member
  }

  async function versions(customer: Customer, today: string, reserved = false) {
    const member = await profile(customer, today)
    const target = member.reservation?.type === 'membership' ? member.reservation : undefined
    if (reserved) assert(target)
    return {
      memberVersion: member.version,
      periodId: (reserved ? target?.periodId : member.membership?.id) ?? null,
      periodVersion: (reserved ? target?.periodVersion : member.currentPeriodVersion) ?? null,
    }
  }

  async function purchaseBody(
    customer: Customer,
    item: Product,
    day: string,
    changes: object = {},
  ) {
    return {
      ...(await versions(customer, day)),
      productId: item.id,
      productVersion: item.version,
      method: 'card',
      note: '합성 구매',
      termsConfirmed: true,
      expectedToday: day,
      actualPaidDate: day,
      ...changes,
    }
  }

  async function buy(customer: Customer, item: Product, day: string, changes: object = {}) {
    return responseBody(
      await send(customer, '/purchases', day, await purchaseBody(customer, item, day, changes)),
    )
  }

  async function refundBody(customer: Customer, day: string) {
    return {
      ...(await versions(customer, day, true)),
      refundDate: day,
      reason: '지급 완료',
      uncollected: false,
    }
  }

  async function device() {
    const id = crypto.randomUUID()
    const credential = randomCredential()
    await database
      .prepare(
        `INSERT INTO kiosk_devices(id,dojo_id,name,credential_hash,created_by_admin_id,created_at,credential_expires_at)
      VALUES(?,?,?,?,?,?,?)`,
      )
      .bind(
        id,
        branch,
        '격리 등록 기기',
        await credentialHash(credential),
        actor.adminId,
        CREATED_AT,
        '2027-12-01T00:00:00.000Z',
      )
      .run()
    return { id, credential }
  }

  async function select(
    customer: Customer,
    terminal: Awaited<ReturnType<typeof device>>,
    now: string,
  ) {
    const day = seoulDateAt(new Date(now))
    const key = crypto.randomUUID()
    const request = (route: string, body: object, retry: boolean, requireIntent = true) =>
      new Request(`${ORIGIN}/api/kiosk/${route}?branchId=${branch}`, {
        method: 'POST',
        headers: {
          Origin: ORIGIN,
          Cookie: 'bjj_kiosk=' + terminal.credential,
          'Content-Type': 'application/json',
          'Idempotency-Key': key,
          ...(requireIntent ? { [KIOSK_ATTENDANCE_DAY_HEADER]: day } : {}),
          [KIOSK_RECEIPT_TERMS_HEADER]: '1',
          [KIOSK_RECEIPT_WEEKLY_HEADER]: '1',
          ...(retry ? { [KIOSK_ATTENDANCE_RETRY_HEADER]: '1' } : {}),
        },
        body: JSON.stringify(body),
      })
    const lookup = await kioskLookupResponse(
      request('member-lookups', { lastFour: customer.lastFour }, false),
      environment,
      now,
    )
    const candidate = parseKioskLookup(await responseBody(lookup))
    assert.equal(candidate.candidates.length, 1)
    const token = { selectionToken: candidate.candidates[0].selectionToken }
    const selected = parseKioskSelection(
      await responseBody(
        await kioskLookupResponse(request('member-selections', token, false), environment, now),
      ),
    )
    return {
      selected,
      checkIn: (at = now, retry = false) =>
        kioskAttendanceResponse(
          request('check-ins', token, retry, selected.status === 'active'),
          environment,
          at,
        ),
    }
  }

  async function manual(
    customer: Customer,
    now: string,
    status = 200,
    code?: string,
    options: { key?: string; unauthorized?: boolean } = {},
  ) {
    const account = options.unauthorized ? unauthorized : actor
    const day = seoulDateAt(new Date(now))
    const request = new Request(
      `${ORIGIN}/api/admin/dojos/${branch}/members/${customer.id}/attendances`,
      {
        method: 'POST',
        headers: {
          Origin: ORIGIN,
          Cookie: 'bjj_admin=' + account.credential,
          'Content-Type': 'application/json',
          'X-Bjj-Request': '1',
          'X-Bjj-Admin-Version': '1',
          'X-CSRF-Token': account.csrf,
          'Idempotency-Key': options.key ?? crypto.randomUUID(),
        },
        body: JSON.stringify({ reason: '합성 관리자 출석' }),
      },
    )
    const response = await adminAttendanceResponse(
      request,
      { ...environment, TEST_TODAY: day },
      { now: () => new Date(now) },
    )
    const body = await responseBody(response, status, code)
    if (status === 200) return parseAttendanceReceipt(body, branch).attendanceId
  }

  async function purchaseRows(customer: Customer) {
    const rows = await database
      .prepare(
        `SELECT p.id, p.period_id AS periodId,
      p.product_id AS productId, p.product_name_snapshot AS productName, p.calculated_start_date AS startDate,
      p.calculated_end_date AS endDate, p.weekly_attendance_days AS weekly, p.created_at AS purchasedAt,
      h.actual_paid_date AS paidDate, h.created_at AS recordedAt
      FROM membership_purchases p JOIN payments h ON h.purchase_id=p.id
      WHERE p.dojo_id=? AND p.member_id=? ORDER BY p.rowid`,
      )
      .bind(branch, customer.id)
      .all<{
        id: string
        periodId: string
        productId: string
        productName: string
        startDate: string
        endDate: string
        weekly: number
        purchasedAt: string
        paidDate: string
        recordedAt: string
      }>()
    return rows.results
  }

  async function assertAttendance(
    customer: Customer,
    attendanceId: string,
    date: string,
    purchase: Awaited<ReturnType<typeof purchaseRows>>[number],
    total: number,
    deviceId?: string,
  ) {
    const rows = await database
      .prepare(
        `SELECT a.id, a.dojo_id AS branch, a.member_id AS memberId,
      a.attendance_date AS date, a.source, a.kiosk_device_id AS deviceId, a.contract_period_id AS periodId,
      a.contract_product_id AS productId, a.contract_receipt_json AS receipt,
      a.weekly_attendance_days AS weekly, a.attended_week_days AS total, s.purchase_id AS purchaseId
      FROM attendances a LEFT JOIN membership_schedules s
        ON s.dojo_id=a.dojo_id AND s.member_id=a.member_id AND s.period_id=a.contract_period_id
        AND a.attendance_date BETWEEN s.start_date AND s.end_date
      WHERE a.dojo_id=? AND a.member_id=? AND a.attendance_date=?`,
      )
      .bind(branch, customer.id, date)
      .all<{ receipt: string }>()
    assert.equal(rows.results.length, 1)
    const [{ receipt, ...row }] = rows.results
    assert.deepEqual(row, {
      id: attendanceId,
      branch,
      memberId: customer.id,
      date,
      source: deviceId ? 'kiosk' : 'admin',
      deviceId: deviceId ?? null,
      periodId: purchase.periodId,
      productId: purchase.productId,
      weekly: purchase.weekly,
      total,
      purchaseId: purchase.id,
    })
    const decoded: unknown = JSON.parse(receipt)
    assert(isRecord(decoded))
    assert.deepEqual(
      [decoded.productName, decoded.startDate, decoded.endDate],
      [purchase.productName, purchase.startDate, purchase.endDate],
    )
  }

  async function kiosk(
    customer: Customer,
    terminal: Awaited<ReturnType<typeof device>>,
    now: string,
    status = 200,
    code?: string,
  ) {
    const intent = await select(customer, terminal, now)
    const body = await responseBody(await intent.checkIn(), status, code)
    return { ...intent, receipt: status === 200 ? parseKioskAttendance(body) : undefined }
  }

  return {
    actor,
    unauthorized,
    branch,
    database,
    query,
    products,
    send,
    addMember,
    sessionMember,
    product,
    profile,
    versions,
    purchaseBody,
    buy,
    refundBody,
    device,
    select,
    manual,
    purchaseRows,
    kiosk,
    assertAttendance,
  }
}

export type PrepaidFixture = Awaited<ReturnType<typeof prepaidFixture>>

const migrations = new URL('../../migrations/', import.meta.url)
const reservationMigration = '0023_prepaid_monthly_membership.sql'

async function applyMigration(database: D1Database, name: string) {
  const sql = await readFile(new URL(name, migrations), 'utf8')
  await database.batch(unstable_splitSqlQuery(sql).map((statement) => database.prepare(statement)))
}

/** 합성 기존 계약을 준비한 0022 테스트 DB에 예약 스키마만 적용한다. */
export function applyReservationMigration(database: D1Database) {
  return applyMigration(database, reservationMigration)
}

/** 이관 검증만 예약 도입 직전에서 멈추고, 일반 회귀 검사는 최신 스키마를 사용한다. */
export async function openIsolatedPrepaidFixture(schema: 'latest' | '0022' = 'latest') {
  const platform = await getPlatformProxy<{ DB: D1Database }>({
    configPath: 'wrangler.jsonc',
    environment: 'test',
    envFiles: ['.env.worker.example'],
    persist: false,
    remoteBindings: false,
  })
  try {
    const database = platform.env.DB
    const files = (await readdir(migrations)).filter((file) => file.endsWith('.sql')).sort()
    assert(files.includes(reservationMigration))
    for (const name of files) {
      if (schema === '0022' && name === reservationMigration) break
      await applyMigration(database, name)
    }
    return { fixture: await prepaidFixture(database), dispose: platform.dispose }
  } catch (error) {
    await platform.dispose()
    throw error
  }
}
