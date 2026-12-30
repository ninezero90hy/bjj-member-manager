import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { getPlatformProxy } from 'wrangler'
import type { D1Database } from '@cloudflare/workers-types'
import {
  evaluateAttendanceMembership,
  evaluatePauseRequest,
  type AttendanceMembershipEvaluation,
  type PauseRequestEvaluation,
} from '../src/domain/membership.ts'
import type { CurrentMembership, MembershipPauseInterval } from '../src/domain/types.ts'
import {
  BUSINESS_TABLES,
  FIXTURE_REFERENCE_DATE,
  seedDatabaseFixtures,
} from './database/fixtures.ts'

const PROJECT_ROOT = fileURLToPath(new URL('../', import.meta.url))
const WRANGLER_ENTRY = join(PROJECT_ROOT, 'node_modules/wrangler/bin/wrangler.js')
const WRANGLER_CONFIG = join(PROJECT_ROOT, 'wrangler.jsonc')
const ENV_FILE = join(PROJECT_ROOT, '.env.worker.example')
const FIXTURE_INSTANT = `${FIXTURE_REFERENCE_DATE}T00:00:00.000Z`
const runExecutable = promisify(execFile)
type FixtureEnvironment = 'development' | 'test'

/** 실제 Wrangler 적용 경로로 격리된 로컬 DB의 마이그레이션 이력을 관리한다. */
async function applyMigrations(environment: FixtureEnvironment, stateRoot: string) {
  await runExecutable(
    process.execPath,
    [
      WRANGLER_ENTRY,
      'd1',
      'migrations',
      'apply',
      `bjj-member-manager-${environment}`,
      '--config',
      WRANGLER_CONFIG,
      '--env',
      environment,
      '--env-file',
      ENV_FILE,
      '--local',
      '--persist-to',
      join(stateRoot, environment),
    ],
    { cwd: PROJECT_ROOT, timeout: 60_000 },
  )
}

/** CLI가 생성한 v3 저장소를 열며 원격 binding은 사용하지 않는다. */
function localPlatform(environment: FixtureEnvironment, stateRoot: string) {
  return getPlatformProxy<{ DB: D1Database }>({
    configPath: WRANGLER_CONFIG,
    environment,
    envFiles: [ENV_FILE],
    persist: { path: join(stateRoot, environment, 'v3') },
    remoteBindings: false,
  })
}

/** 같은 마이그레이션을 두 번 적용해도 업무 테이블과 적용 이력이 하나씩 유지되는지 확인한다. */
async function verifySchema(database: D1Database) {
  const history = await database
    .prepare('SELECT name FROM d1_migrations ORDER BY id')
    .all<{ name: string }>()
  assert.deepEqual(history.results, [
    { name: '0001_initial_schema.sql' },
    { name: '0002_admin_auth.sql' },
    { name: '0003_product_management.sql' },
    { name: '0004_membership_pause_purchase_marker.sql' },
    { name: '0005_kiosk_device_credentials.sql' },
    { name: '0006_kiosk_request_limits.sql' },
    { name: '0007_kiosk_selection_tokens.sql' },
    { name: '0008_kiosk_selection_member_version.sql' },
    { name: '0009_attendance_version.sql' },
    { name: '0010_remove_financial_records.sql' },
    { name: '0011_kiosk_persistent_credentials.sql' },
    { name: '0012_membership_product_types.sql' },
    { name: '0013_membership_contract_terms.sql' },
    { name: '0014_attendance_contract_snapshot.sql' },
    { name: '0015_allow_zero_initial_sessions.sql' },
    { name: '0016_import_purchase_date.sql' },
    { name: '0017_membership_session_ends.sql' },
    { name: '0018_membership_compensation_corrections.sql' },
    { name: '0019_membership_schedules.sql' },
    { name: '0020_membership_purchase_dates.sql' },
    { name: '0021_production_maintenance.sql' },
    { name: '0022_dashboard_expiry_days.sql' },
    { name: '0023_prepaid_monthly_membership.sql' },
    { name: '0024_session_membership_reservations.sql' },
  ])
  const tablesToVerify = [
    ...BUSINESS_TABLES,
    'membership_session_ends',
    'membership_compensation_origins',
    'membership_compensation_corrections',
    'membership_schedules',
    'membership_schedule_changes',
    'payment_date_corrections',
    'production_maintenance',
    'production_maintenance_requests',
    'production_maintenance_worker_versions',
  ]
  const tables = await database
    .prepare(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (${tablesToVerify.map(() => '?').join(', ')}) ORDER BY name`,
    )
    .bind(...tablesToVerify)
    .all<{ name: string }>()
  assert.deepEqual(
    tables.results.map((table) => table.name),
    tablesToVerify.sort(),
    '업무 스키마의 일부 테이블이 적용되지 않았습니다.',
  )
}

/** 현재 기간의 소유 관계와 기존 계약·월말·윤년 구매의 확정 날짜를 읽는다. 날짜 계산 구현 검증은 아니다. */
async function verifyFixtureSnapshots(database: D1Database) {
  const foreignKeys = await database.prepare('PRAGMA foreign_key_check').all()
  assert.deepEqual(foreignKeys.results, [], '시드에 잘못된 참조가 있습니다.')
  const ownership = await database
    .prepare(
      `SELECT count(*) AS invalid FROM members AS member
       JOIN membership_periods AS period ON period.id = member.current_period_id
       WHERE member.dojo_id <> period.dojo_id OR member.id <> period.member_id`,
    )
    .first<{ invalid: number }>()
  assert.deepEqual(ownership, { invalid: 0 })
  const unregistered = await database
    .prepare('SELECT current_period_id FROM members WHERE id = ?')
    .bind('fixture-suwon-none')
    .first<{ current_period_id: string | null }>()
  assert.deepEqual(unregistered, { current_period_id: null })
  const confirmedDates = await database
    .prepare(
      `SELECT id, calculated_start_date, calculated_end_date FROM membership_purchases
       WHERE id IN (?, ?, ?) ORDER BY id`,
    )
    .bind(
      'fixture-suwon-active-prior-purchase',
      'fixture-suwon-month-end-purchase',
      'fixture-suwon-leap-purchase',
    )
    .all<{ id: string; calculated_start_date: string; calculated_end_date: string }>()
  assert.deepEqual(confirmedDates.results, [
    {
      id: 'fixture-suwon-active-prior-purchase',
      calculated_start_date: '2026-07-01',
      calculated_end_date: '2026-07-31',
    },
    {
      id: 'fixture-suwon-leap-purchase',
      calculated_start_date: '2028-01-31',
      calculated_end_date: '2028-02-29',
    },
    {
      id: 'fixture-suwon-month-end-purchase',
      calculated_start_date: '2027-01-31',
      calculated_end_date: '2027-02-28',
    },
  ])
  const previousPeriod = await database
    .prepare('SELECT start_date, end_date FROM membership_periods WHERE id = ?')
    .bind('fixture-suwon-active-prior')
    .first<{ start_date: string; end_date: string }>()
  assert.deepEqual(previousPeriod, { start_date: '2026-07-01', end_date: '2026-07-31' })
  const duplicatePhones = await database
    .prepare(
      `SELECT count(*) AS members FROM members
       WHERE dojo_id = 'rouge-suwon' AND phone = '01000001001' AND phone_last4 = '1001'`,
    )
    .first<{ members: number }>()
  assert.deepEqual(
    duplicatePhones,
    { members: 2 },
    '같은 전화번호를 사용하는 별도 회원을 보존해야 합니다.',
  )
  await verifyCancelledPauseFixture(database)
  await verifyReturnedPauseFixture(database)
  await verifyAdjustedPeriodFixture(database)
}

type PauseFixturePeriod = {
  member_id: string
  period_id: string | null
  start_date: string | null
  end_date: string | null
  status: CurrentMembership['status'] | null
}

type PauseFixtureInterval = {
  member_id: string
  period_id: string
  start_date: string
  end_date: string
}

type PauseFixtureScenario = {
  name: string
  memberId: string
  requestedPause: MembershipPauseInterval
  today?: string
  expected: PauseRequestEvaluation
}

/** 현재 포인터에 연결된 기간과 취소·복귀를 반영한 실제 휴회만 읽어 신청 판정에 전달한다. */
async function readPauseRequestMemberships(database: D1Database) {
  const [periods, pauses] = await Promise.all([
    database
      .prepare(
        `SELECT member.id AS member_id, period.id AS period_id,
           period.start_date, period.end_date, period.status
         FROM members AS member
         LEFT JOIN membership_periods AS period
           ON period.id = member.current_period_id AND period.dojo_id = member.dojo_id
           AND period.member_id = member.id
         WHERE member.dojo_id = ? ORDER BY member.id`,
      )
      .bind('rouge-suwon')
      .all<PauseFixturePeriod>(),
    database
      .prepare(
        `SELECT member.id AS member_id, pause.period_id,
           pause.actual_start_date AS start_date, pause.actual_end_date AS end_date
         FROM members AS member
         JOIN membership_pauses AS pause
           ON pause.period_id = member.current_period_id AND pause.dojo_id = member.dojo_id
           AND pause.member_id = member.id
         WHERE member.dojo_id = ? AND pause.actual_start_date IS NOT NULL
           AND pause.actual_end_date IS NOT NULL
         ORDER BY member.id, pause.actual_start_date, pause.id`,
      )
      .bind('rouge-suwon')
      .all<PauseFixtureInterval>(),
  ])
  const memberships = new Map<string, CurrentMembership | undefined>()
  for (const period of periods.results) {
    if (period.period_id === null) {
      memberships.set(period.member_id, undefined)
      continue
    }
    assert.ok(period.start_date !== null && period.end_date !== null)
    assert.ok(period.status === 'active' || period.status === 'refunded')
    memberships.set(period.member_id, {
      id: period.period_id,
      productName: null,
      startDate: period.start_date,
      endDate: period.end_date,
      status: period.status,
      pauses: pauses.results
        .filter(
          (pause) => pause.member_id === period.member_id && pause.period_id === period.period_id,
        )
        .map((pause) => ({ startDate: pause.start_date, endDate: pause.end_date })),
    })
  }
  return memberships
}

/** 허용·거절 판정 전후에 기간·구매·결제·휴회·이력을 포함한 모든 업무 행을 비교한다. */
async function readBusinessRows(database: D1Database) {
  const tables = await database.batch(
    BUSINESS_TABLES.map((table) => database.prepare(`SELECT * FROM ${table} ORDER BY rowid`)),
  )
  return tables.map((table) => table.results)
}

/** 가상 D1의 현재 기간으로 신청 자격·전체 보상 계획을 검증한다. 허용 결과는 권한 승인이나 저장 완료가 아니다. */
async function verifyPauseRequestEligibility(database: D1Database) {
  const rowsBefore = await readBusinessRows(database)
  const memberships = await readPauseRequestMemberships(database)
  const scenarios: PauseFixtureScenario[] = [
    {
      name: '현재 기간이 없는 회원은 신청할 수 없다',
      memberId: 'fixture-suwon-none',
      requestedPause: { startDate: '2026-10-10', endDate: '2026-10-12' },
      expected: { allowed: false, reason: 'no_membership' },
    },
    {
      name: '시작 전 회원은 미래 휴회를 신청할 수 없다',
      memberId: 'fixture-suwon-upcoming',
      requestedPause: { startDate: '2026-10-10', endDate: '2026-10-12' },
      expected: { allowed: false, reason: 'not_started' },
    },
    {
      name: '만료 회원은 신청할 수 없다',
      memberId: 'fixture-suwon-expired',
      requestedPause: { startDate: '2026-09-28', endDate: '2026-09-30' },
      expected: { allowed: false, reason: 'expired' },
    },
    {
      name: '날짜가 유효해도 환불 회원은 신청할 수 없다',
      memberId: 'fixture-suwon-refunded',
      requestedPause: { startDate: '2026-10-10', endDate: '2026-10-12' },
      expected: { allowed: false, reason: 'refunded' },
    },
    {
      name: '현재 기간보다 앞선 시작일은 거절한다',
      memberId: 'fixture-suwon-active',
      requestedPause: { startDate: '2026-10-01', endDate: '2026-10-03' },
      expected: { allowed: false, reason: 'past_start' },
    },
    {
      name: '현재 기간보다 뒤의 시작일은 거절한다',
      memberId: 'fixture-suwon-active',
      requestedPause: { startDate: '2026-11-02', endDate: '2026-11-03' },
      expected: { allowed: false, reason: 'outside_period' },
    },
    {
      name: '기존 휴회의 시작일을 포함하는 중복은 거절한다',
      memberId: 'fixture-suwon-paused',
      requestedPause: { startDate: '2026-10-03', endDate: '2026-10-04' },
      expected: { allowed: false, reason: 'past_start' },
    },
    {
      name: '기존 휴회의 종료일을 포함하는 중복은 거절한다',
      memberId: 'fixture-suwon-paused',
      requestedPause: { startDate: '2026-10-06', endDate: '2026-10-07' },
      expected: { allowed: false, reason: 'overlapping_pause' },
    },
    {
      name: '오늘 이용 중이어도 미래 휴회와의 중복은 거절한다',
      memberId: 'fixture-suwon-cross-pause',
      requestedPause: { startDate: '2026-10-28', endDate: '2026-10-28' },
      expected: { allowed: false, reason: 'overlapping_pause' },
    },
    {
      name: '조기 복귀 후에도 실제 휴회했던 날짜의 중복은 거절한다',
      memberId: 'fixture-suwon-returned-pause',
      requestedPause: { startDate: '2026-10-04', endDate: '2026-10-05' },
      expected: { allowed: false, reason: 'past_start' },
    },
    {
      name: '정상 회원의 시작일과 종료일을 포함해 3일을 보상한다',
      memberId: 'fixture-suwon-active',
      requestedPause: { startDate: '2026-10-10', endDate: '2026-10-12' },
      expected: {
        allowed: true,
        periodId: 'fixture-suwon-active-period',
        beforeEndDate: '2026-11-01',
        afterEndDate: '2026-11-04',
        grantedDays: 3,
      },
    },
    {
      name: '마지막 이용일을 넘는 휴회를 거절한다',
      memberId: 'fixture-suwon-active',
      requestedPause: { startDate: '2026-11-01', endDate: '2026-11-03' },
      expected: { allowed: false, reason: 'outside_period' },
    },
    {
      name: '회원권 첫날이어도 과거 휴회는 거절한다',
      memberId: 'fixture-suwon-active',
      requestedPause: { startDate: '2026-10-02', endDate: '2026-10-02' },
      expected: { allowed: false, reason: 'past_start' },
    },
    {
      name: '신청 시작일은 현재 기간의 마지막 날을 포함한다',
      memberId: 'fixture-suwon-active',
      requestedPause: { startDate: '2026-11-01', endDate: '2026-11-01' },
      expected: {
        allowed: true,
        periodId: 'fixture-suwon-active-period',
        beforeEndDate: '2026-11-01',
        afterEndDate: '2026-11-02',
        grantedDays: 1,
      },
    },
    {
      name: '현재 휴회 중이어도 겹치지 않는 다음 휴회는 신청할 수 있다',
      memberId: 'fixture-suwon-paused',
      requestedPause: { startDate: '2026-10-07', endDate: '2026-10-08' },
      expected: {
        allowed: true,
        periodId: 'fixture-suwon-paused-period',
        beforeEndDate: '2026-11-03',
        afterEndDate: '2026-11-05',
        grantedDays: 2,
      },
    },
    {
      name: '취소한 원신청 날짜는 실제 휴회 중복으로 판단하지 않는다',
      memberId: 'fixture-suwon-cancelled-pause',
      requestedPause: { startDate: '2026-10-05', endDate: '2026-10-06' },
      expected: {
        allowed: true,
        periodId: 'fixture-suwon-cancelled-pause-period',
        beforeEndDate: '2026-10-31',
        afterEndDate: '2026-11-02',
        grantedDays: 2,
      },
    },
    {
      name: '조기 복귀일부터 원신청 종료일까지는 실제 휴회 중복이 아니다',
      memberId: 'fixture-suwon-returned-pause',
      requestedPause: { startDate: '2026-10-05', endDate: '2026-10-06' },
      expected: {
        allowed: true,
        periodId: 'fixture-suwon-returned-pause-period',
        beforeEndDate: '2026-11-01',
        afterEndDate: '2026-11-03',
        grantedDays: 2,
      },
    },
    {
      name: '오늘이 첫 이용일이면 신청할 수 있다',
      memberId: 'fixture-suwon-active',
      requestedPause: { startDate: '2026-10-02', endDate: '2026-10-02' },
      today: '2026-10-02',
      expected: {
        allowed: true,
        periodId: 'fixture-suwon-active-period',
        beforeEndDate: '2026-11-01',
        afterEndDate: '2026-11-02',
        grantedDays: 1,
      },
    },
    {
      name: '오늘이 마지막 이용일이면 신청할 수 있다',
      memberId: 'fixture-suwon-active',
      requestedPause: { startDate: '2026-11-01', endDate: '2026-11-01' },
      today: '2026-11-01',
      expected: {
        allowed: true,
        periodId: 'fixture-suwon-active-period',
        beforeEndDate: '2026-11-01',
        afterEndDate: '2026-11-02',
        grantedDays: 1,
      },
    },
    {
      name: '첫 이용일 전날에는 신청할 수 없다',
      memberId: 'fixture-suwon-active',
      requestedPause: { startDate: '2026-10-10', endDate: '2026-10-12' },
      today: '2026-10-01',
      expected: { allowed: false, reason: 'not_started' },
    },
    {
      name: '마지막 이용일 다음 날에는 신청할 수 없다',
      memberId: 'fixture-suwon-active',
      requestedPause: { startDate: '2026-11-01', endDate: '2026-11-01' },
      today: '2026-11-02',
      expected: { allowed: false, reason: 'expired' },
    },
    {
      name: '미래 휴회 종료 다음 날의 별도 휴회는 신청할 수 있다',
      memberId: 'fixture-suwon-cross-pause',
      requestedPause: { startDate: '2026-11-04', endDate: '2026-11-05' },
      expected: {
        allowed: true,
        periodId: 'fixture-suwon-cross-pause-period',
        beforeEndDate: '2026-12-07',
        afterEndDate: '2026-12-09',
        grantedDays: 2,
      },
    },
  ]
  for (const scenario of scenarios) {
    assert.ok(memberships.has(scenario.memberId), `${scenario.name}: 가상 회원이 없습니다.`)
    const membership = memberships.get(scenario.memberId)
    const inputsBefore = structuredClone({ membership, requestedPause: scenario.requestedPause })
    const evaluation = evaluatePauseRequest(
      membership,
      scenario.requestedPause,
      scenario.today ?? FIXTURE_REFERENCE_DATE,
    )
    assert.deepEqual(evaluation, scenario.expected, scenario.name)
    assert.deepEqual(
      { membership, requestedPause: scenario.requestedPause },
      inputsBefore,
      `${scenario.name}: 신청 판정이 입력을 변경했습니다.`,
    )
  }
  assert.deepEqual(
    await readBusinessRows(database),
    rowsBefore,
    '휴회 신청 판정은 허용·거절 모두 기간·구매·결제·휴회·이력을 변경하지 않아야 합니다.',
  )
  console.log(
    `휴회 신청 자격·전체 일수 연장안 ${scenarios.length}개와 업무 행 보존 검증 통과. 이 검사는 순수 판정·보존 범위이며 실제 등록 API는 test:members에서 별도로 검증합니다.`,
  )
}

/** 기존 가상 기간의 상태와 출석 거절 코드를 연결한다. 이용 가능 판정은 권한 승인·출석 저장이 아니다. */
async function verifyAttendanceMemberships(database: D1Database) {
  const rowsBefore = await readBusinessRows(database)
  const memberships = await readPauseRequestMemberships(database)
  const scenarios: { memberId: string; expected: AttendanceMembershipEvaluation }[] = [
    {
      memberId: 'fixture-suwon-active',
      expected: { allowed: true, status: 'active' },
    },
    {
      memberId: 'fixture-suwon-paused',
      expected: { allowed: false, status: 'paused', code: 'MEMBERSHIP_PAUSED' },
    },
    {
      memberId: 'fixture-suwon-expired',
      expected: { allowed: false, status: 'expired', code: 'MEMBERSHIP_EXPIRED' },
    },
    {
      memberId: 'fixture-suwon-refunded',
      expected: { allowed: false, status: 'refunded', code: 'MEMBERSHIP_REFUNDED' },
    },
    {
      memberId: 'fixture-suwon-upcoming',
      expected: { allowed: false, status: 'upcoming', code: 'MEMBERSHIP_NOT_STARTED' },
    },
    {
      memberId: 'fixture-suwon-none',
      expected: { allowed: false, status: 'none', code: 'INVALID_INPUT' },
    },
  ]
  const refundedMembership = memberships.get('fixture-suwon-refunded')
  assert.ok(refundedMembership)
  assert.ok(
    refundedMembership.startDate <= FIXTURE_REFERENCE_DATE &&
      FIXTURE_REFERENCE_DATE < refundedMembership.endDate,
    '환불 사례는 날짜가 남아 있어도 이용 중지 상태여야 합니다.',
  )
  for (const scenario of scenarios) {
    assert.ok(memberships.has(scenario.memberId), `${scenario.memberId}: 가상 회원이 없습니다.`)
    const membership = memberships.get(scenario.memberId)
    const membershipBefore = structuredClone(membership)
    assert.deepEqual(
      evaluateAttendanceMembership(membership, FIXTURE_REFERENCE_DATE),
      scenario.expected,
      `${scenario.memberId}: 현재 회원권 상태와 출석 거절 코드가 일치하지 않습니다.`,
    )
    assert.deepEqual(
      membership,
      membershipBefore,
      `${scenario.memberId}: 출석 회원권 판정이 현재 기간이나 실제 휴회를 변경했습니다.`,
    )
  }
  assert.deepEqual(
    await readBusinessRows(database),
    rowsBefore,
    '출석 회원권 판정은 기간·결제·휴회·출석·이력을 변경하지 않아야 합니다.',
  )
  console.log(
    `회원권 상태·출석 거절 코드 ${scenarios.length}개와 업무 행 보존 검증 통과. 등록 기기 출석 API·권한 검사는 test:members에서 별도로 검증합니다.`,
  )
}

/** 취소된 휴회의 원신청·전체 일수 회수·원구매/결제와 세 번의 기간 변경을 저장된 값으로 확인한다. */
async function verifyCancelledPauseFixture(database: D1Database) {
  const memberId = 'fixture-suwon-cancelled-pause'
  const currentPeriod = await database
    .prepare(
      `SELECT member.phone_last4, period.id, period.start_date, period.end_date, period.status
       FROM members AS member
       JOIN membership_periods AS period
         ON period.id = member.current_period_id AND period.dojo_id = member.dojo_id
         AND period.member_id = member.id
       WHERE member.id = ?`,
    )
    .bind(memberId)
    .first()
  assert.deepEqual(currentPeriod, {
    phone_last4: '1011',
    id: 'fixture-suwon-cancelled-pause-period',
    start_date: '2026-10-01',
    end_date: '2026-10-31',
    status: 'active',
  })
  const purchases = await database
    .prepare(
      `SELECT id, period_id, product_id, product_name_snapshot, duration_months_snapshot,
         sales_terms_snapshot_json, calculated_start_date, calculated_end_date,
         created_by_admin_id, purchased_at, created_at
       FROM membership_purchases WHERE member_id = ? ORDER BY purchased_at, id`,
    )
    .bind(memberId)
    .all()
  assert.deepEqual(purchases.results, [
    {
      id: 'fixture-suwon-cancelled-pause-purchase',
      period_id: 'fixture-suwon-cancelled-pause-period',
      product_id: 'rouge-suwon-month-1',
      product_name_snapshot: '가상 1개월권',
      duration_months_snapshot: 1,
      sales_terms_snapshot_json:
        '{"version":"calendar-months-v1","startDayIncluded":true,"weekendHolidayAutoExtension":false,"minimumDaysGuaranteed":false,"description":"시작일 포함·달력 개월·동일 일자 전날 또는 월말. 별도 일수 보장 없음."}',
      calculated_start_date: '2026-10-01',
      calculated_end_date: '2026-10-31',
      created_by_admin_id: 'fixture-admin',
      purchased_at: '2026-10-01T00:00:00.000Z',
      created_at: '2026-10-01T00:00:00.000Z',
    },
  ])
  const payments = await database
    .prepare(
      `SELECT id, period_id, purchase_id, method, paid_at, created_by_admin_id, created_at
       FROM payments WHERE member_id = ? ORDER BY paid_at, id`,
    )
    .bind(memberId)
    .all()
  assert.deepEqual(payments.results, [
    {
      id: 'fixture-suwon-cancelled-pause-purchase-payment',
      period_id: 'fixture-suwon-cancelled-pause-period',
      purchase_id: 'fixture-suwon-cancelled-pause-purchase',
      method: 'cash',
      paid_at: '2026-10-01T00:00:00.000Z',
      created_by_admin_id: 'fixture-admin',
      created_at: '2026-10-01T00:00:00.000Z',
    },
  ])
  const pauses = await database
    .prepare(
      `SELECT id, period_id, requested_start_date, requested_end_date, actual_start_date,
         actual_end_date, granted_days, recovered_days, reason, status, created_by_admin_id,
         created_at, resolved_by_admin_id, resolved_at
       FROM membership_pauses WHERE member_id = ? ORDER BY created_at, id`,
    )
    .bind(memberId)
    .all()
  assert.deepEqual(pauses.results, [
    {
      id: 'fixture-cancelled-pause',
      period_id: 'fixture-suwon-cancelled-pause-period',
      requested_start_date: '2026-10-04',
      requested_end_date: '2026-10-06',
      actual_start_date: null,
      actual_end_date: null,
      granted_days: 3,
      recovered_days: 3,
      reason: '가상 미래 휴회 신청',
      status: 'cancelled',
      created_by_admin_id: 'fixture-admin',
      created_at: '2026-10-02T00:00:00.000Z',
      resolved_by_admin_id: 'fixture-admin',
      resolved_at: '2026-10-03T00:00:00.000Z',
    },
  ])
  const changes = await database
    .prepare(
      `SELECT kind, purchase_id, pause_id, before_start_date, before_end_date, after_start_date,
         after_end_date, before_status, after_status, duration_months, days_delta, reason,
         created_by_admin_id, created_at
       FROM membership_period_changes WHERE member_id = ? ORDER BY created_at, id`,
    )
    .bind(memberId)
    .all()
  assert.deepEqual(changes.results, [
    {
      kind: 'registration',
      purchase_id: 'fixture-suwon-cancelled-pause-purchase',
      pause_id: null,
      before_start_date: null,
      before_end_date: null,
      after_start_date: '2026-10-01',
      after_end_date: '2026-10-31',
      before_status: null,
      after_status: 'active',
      duration_months: 1,
      days_delta: null,
      reason: '가상 등록',
      created_by_admin_id: 'fixture-admin',
      created_at: '2026-10-01T00:00:00.000Z',
    },
    {
      kind: 'pause',
      purchase_id: null,
      pause_id: 'fixture-cancelled-pause',
      before_start_date: '2026-10-01',
      before_end_date: '2026-10-31',
      after_start_date: '2026-10-01',
      after_end_date: '2026-11-03',
      before_status: 'active',
      after_status: 'active',
      duration_months: null,
      days_delta: 3,
      reason: '가상 휴회 일수 보상',
      created_by_admin_id: 'fixture-admin',
      created_at: '2026-10-02T00:00:00.000Z',
    },
    {
      kind: 'pause_cancel',
      purchase_id: null,
      pause_id: 'fixture-cancelled-pause',
      before_start_date: '2026-10-01',
      before_end_date: '2026-11-03',
      after_start_date: '2026-10-01',
      after_end_date: '2026-10-31',
      before_status: 'active',
      after_status: 'active',
      duration_months: null,
      days_delta: -3,
      reason: '가상 시작 전 휴회 취소',
      created_by_admin_id: 'fixture-admin',
      created_at: '2026-10-03T00:00:00.000Z',
    },
  ])
}

/** 조기 복귀의 실제 휴회 하루·미사용 이틀 회수와 원계약 및 변경 이력을 확인한다. */
async function verifyReturnedPauseFixture(database: D1Database) {
  const memberId = 'fixture-suwon-returned-pause'
  const contract = await database
    .prepare(
      `SELECT member.name, member.phone_last4, period.id AS period_id,
         period.start_date, period.end_date, period.status, purchase.id AS purchase_id,
         purchase.product_id, purchase.product_name_snapshot,
         (SELECT count(*) FROM membership_purchases WHERE member_id = member.id) AS purchase_count,
         purchase.duration_months_snapshot,
         purchase.calculated_start_date, purchase.calculated_end_date, purchase.purchased_at,
         json_extract(purchase.sales_terms_snapshot_json, '$.version') AS sales_terms_version,
         json_extract(purchase.sales_terms_snapshot_json, '$.startDayIncluded') AS start_day_included,
         json_extract(purchase.sales_terms_snapshot_json, '$.weekendHolidayAutoExtension') AS holiday_extension,
         json_extract(purchase.sales_terms_snapshot_json, '$.minimumDaysGuaranteed') AS minimum_days,
         payment.id AS payment_id, payment.method, payment.paid_at
       FROM members AS member
       JOIN membership_periods AS period
         ON period.id = member.current_period_id AND period.dojo_id = member.dojo_id
         AND period.member_id = member.id
       JOIN membership_purchases AS purchase
         ON purchase.period_id = period.id AND purchase.dojo_id = member.dojo_id
         AND purchase.member_id = member.id
       JOIN payments AS payment
         ON payment.purchase_id = purchase.id AND payment.dojo_id = member.dojo_id
         AND payment.member_id = member.id
       WHERE member.id = ? ORDER BY purchase.purchased_at, purchase.id, payment.id`,
    )
    .bind(memberId)
    .all()
  assert.deepEqual(contract.results, [
    {
      name: '가상 조기복귀',
      phone_last4: '1012',
      period_id: 'fixture-suwon-returned-pause-period',
      start_date: '2026-10-01',
      end_date: '2026-11-01',
      status: 'active',
      purchase_id: 'fixture-suwon-returned-pause-purchase',
      product_id: 'rouge-suwon-month-1',
      product_name_snapshot: '가상 1개월권',
      purchase_count: 1,
      duration_months_snapshot: 1,
      calculated_start_date: '2026-10-01',
      calculated_end_date: '2026-10-31',
      purchased_at: '2026-10-01T00:00:00.000Z',
      sales_terms_version: 'calendar-months-v1',
      start_day_included: 1,
      holiday_extension: 0,
      minimum_days: 0,
      payment_id: 'fixture-suwon-returned-pause-purchase-payment',
      method: 'cash',
      paid_at: '2026-10-01T00:00:00.000Z',
    },
  ])
  const pauses = await database
    .prepare(
      `SELECT id, requested_start_date, requested_end_date, actual_start_date, actual_end_date,
         CAST(julianday(actual_end_date) - julianday(actual_start_date) + 1 AS INTEGER) AS actual_days,
         granted_days, recovered_days, status, created_by_admin_id, created_at,
         resolved_by_admin_id, resolved_at
       FROM membership_pauses WHERE member_id = ? ORDER BY created_at, id`,
    )
    .bind(memberId)
    .all()
  assert.deepEqual(pauses.results, [
    {
      id: 'fixture-returned-pause',
      requested_start_date: '2026-10-04',
      requested_end_date: '2026-10-06',
      actual_start_date: '2026-10-04',
      actual_end_date: '2026-10-04',
      actual_days: 1,
      granted_days: 3,
      recovered_days: 2,
      status: 'returned',
      created_by_admin_id: 'fixture-admin',
      created_at: '2026-10-02T00:00:00.000Z',
      resolved_by_admin_id: 'fixture-admin',
      resolved_at: '2026-10-05T00:00:00.000Z',
    },
  ])
  const changes = await database
    .prepare(
      `SELECT kind, purchase_id, pause_id, before_start_date, before_end_date,
         after_start_date, after_end_date, days_delta, created_by_admin_id, created_at
       FROM membership_period_changes WHERE member_id = ? ORDER BY created_at, id`,
    )
    .bind(memberId)
    .all()
  assert.deepEqual(changes.results, [
    {
      kind: 'registration',
      purchase_id: 'fixture-suwon-returned-pause-purchase',
      pause_id: null,
      before_start_date: null,
      before_end_date: null,
      after_start_date: '2026-10-01',
      after_end_date: '2026-10-31',
      days_delta: null,
      created_by_admin_id: 'fixture-admin',
      created_at: '2026-10-01T00:00:00.000Z',
    },
    {
      kind: 'pause',
      purchase_id: null,
      pause_id: 'fixture-returned-pause',
      before_start_date: '2026-10-01',
      before_end_date: '2026-10-31',
      after_start_date: '2026-10-01',
      after_end_date: '2026-11-03',
      days_delta: 3,
      created_by_admin_id: 'fixture-admin',
      created_at: '2026-10-02T00:00:00.000Z',
    },
    {
      kind: 'pause_return',
      purchase_id: null,
      pause_id: 'fixture-returned-pause',
      before_start_date: '2026-10-01',
      before_end_date: '2026-11-03',
      after_start_date: '2026-10-01',
      after_end_date: '2026-11-01',
      days_delta: -2,
      created_by_admin_id: 'fixture-admin',
      created_at: '2026-10-05T00:00:00.000Z',
    },
  ])
}

/** 수동 연장·단축 결과와 필수 사유를 확인하며 원구매·결제·이전 기간 보존과 구분한다. */
async function verifyAdjustedPeriodFixture(database: D1Database) {
  const memberId = 'fixture-suwon-adjusted-period'
  const currentPeriod = await database
    .prepare(
      `SELECT member.name, member.phone_last4, member.current_period_id,
         member.version AS member_version, period.start_date, period.end_date,
         period.status, period.version AS period_version
       FROM members AS member
       JOIN membership_periods AS period
         ON period.id = member.current_period_id AND period.dojo_id = member.dojo_id
         AND period.member_id = member.id
       WHERE member.id = ?`,
    )
    .bind(memberId)
    .first()
  assert.deepEqual(currentPeriod, {
    name: '가상 기간조정',
    phone_last4: '1013',
    current_period_id: 'fixture-suwon-adjusted-period-period',
    member_version: 3,
    start_date: '2026-10-02',
    end_date: '2026-11-03',
    status: 'active',
    period_version: 3,
  })
  const contracts = await database
    .prepare(
      `SELECT period.id AS period_id, period.start_date, period.end_date,
         purchase.id AS purchase_id, purchase.product_name_snapshot,
         purchase.duration_months_snapshot,
         purchase.calculated_start_date, purchase.calculated_end_date, purchase.purchased_at,
         json_extract(purchase.sales_terms_snapshot_json, '$.version') AS sales_terms_version,
         json_extract(purchase.sales_terms_snapshot_json, '$.confirmedDatesPreserved') AS confirmed_dates_preserved,
         json_extract(purchase.sales_terms_snapshot_json, '$.startDayIncluded') AS start_day_included,
         json_extract(purchase.sales_terms_snapshot_json, '$.weekendHolidayAutoExtension') AS holiday_extension,
         json_extract(purchase.sales_terms_snapshot_json, '$.minimumDaysGuaranteed') AS minimum_days,
         payment.id AS payment_id, payment.method, payment.paid_at
       FROM membership_periods AS period
       JOIN membership_purchases AS purchase
         ON purchase.period_id = period.id AND purchase.dojo_id = period.dojo_id
         AND purchase.member_id = period.member_id
       JOIN payments AS payment
         ON payment.purchase_id = purchase.id AND payment.dojo_id = period.dojo_id
         AND payment.member_id = period.member_id
       WHERE period.member_id = ? ORDER BY purchase.purchased_at, purchase.id, payment.id`,
    )
    .bind(memberId)
    .all()
  assert.deepEqual(contracts.results, [
    {
      period_id: 'fixture-suwon-adjusted-period-prior',
      start_date: '2026-07-01',
      end_date: '2026-07-31',
      purchase_id: 'fixture-suwon-adjusted-period-prior-purchase',
      product_name_snapshot: '가상 기존 약정 31일',
      duration_months_snapshot: 1,
      calculated_start_date: '2026-07-01',
      calculated_end_date: '2026-07-31',
      purchased_at: '2026-07-01T00:00:00.000Z',
      sales_terms_version: 'legacy-fixed-contract',
      confirmed_dates_preserved: 1,
      start_day_included: null,
      holiday_extension: null,
      minimum_days: null,
      payment_id: 'fixture-suwon-adjusted-period-prior-purchase-payment',
      method: 'cash',
      paid_at: '2026-07-01T00:00:00.000Z',
    },
    {
      period_id: 'fixture-suwon-adjusted-period-period',
      start_date: '2026-10-02',
      end_date: '2026-11-03',
      purchase_id: 'fixture-suwon-adjusted-period-purchase',
      product_name_snapshot: '가상 1개월권',
      duration_months_snapshot: 1,
      calculated_start_date: '2026-10-01',
      calculated_end_date: '2026-10-31',
      purchased_at: '2026-10-01T00:00:00.000Z',
      sales_terms_version: 'calendar-months-v1',
      confirmed_dates_preserved: null,
      start_day_included: 1,
      holiday_extension: 0,
      minimum_days: 0,
      payment_id: 'fixture-suwon-adjusted-period-purchase-payment',
      method: 'cash',
      paid_at: '2026-10-01T00:00:00.000Z',
    },
  ])
  const readAdjustments = () =>
    database
      .prepare(
        `SELECT id, period_id, purchase_id, pause_id, refund_id,
           before_start_date, before_end_date, after_start_date, after_end_date,
           duration_months, days_delta,
           CAST((julianday(after_end_date) - julianday(after_start_date) + 1)
             - (julianday(before_end_date) - julianday(before_start_date) + 1) AS INTEGER) AS period_length_delta,
           reason, created_by_admin_id, created_at
         FROM membership_period_changes
         WHERE member_id = ? AND kind = 'adjustment' ORDER BY created_at, id`,
      )
      .bind(memberId)
      .all()
  const adjustments = await readAdjustments()
  assert.deepEqual(adjustments.results, [
    {
      id: 'fixture-suwon-adjusted-period-extend-change',
      period_id: 'fixture-suwon-adjusted-period-period',
      purchase_id: null,
      pause_id: null,
      refund_id: null,
      before_start_date: '2026-10-01',
      before_end_date: '2026-10-31',
      after_start_date: '2026-10-01',
      after_end_date: '2026-11-05',
      duration_months: null,
      days_delta: 5,
      period_length_delta: 5,
      reason: '가상 시설 휴관 보상',
      created_by_admin_id: 'fixture-admin',
      created_at: '2026-10-02T00:00:00.000Z',
    },
    {
      id: 'fixture-suwon-adjusted-period-shorten-change',
      period_id: 'fixture-suwon-adjusted-period-period',
      purchase_id: null,
      pause_id: null,
      refund_id: null,
      before_start_date: '2026-10-01',
      before_end_date: '2026-11-05',
      after_start_date: '2026-10-02',
      after_end_date: '2026-11-03',
      duration_months: null,
      days_delta: -3,
      period_length_delta: -3,
      reason: '가상 이용기간 입력 오류 정정',
      created_by_admin_id: 'fixture-admin',
      created_at: '2026-10-03T00:00:00.000Z',
    },
  ])
  for (const reason of ['', '   ']) {
    await assert.rejects(
      () =>
        database
          .prepare('UPDATE membership_period_changes SET reason = ? WHERE id = ?')
          .bind(reason, 'fixture-suwon-adjusted-period-shorten-change')
          .run(),
      /CHECK constraint failed/,
    )
  }
  assert.deepEqual(
    (await readAdjustments()).results,
    adjustments.results,
    '필수 사유가 없는 기간 변경은 거절하고 기존 이력을 보존해야 합니다.',
  )
}

/** 새 빈 DB의 fixture 개수를 확인하며 기존 개발 DB를 새 자료로 갱신하지 않는다. */
async function verifyFixtureCounts(database: D1Database) {
  const counts = await database
    .prepare(
      `SELECT (SELECT count(*) FROM members) AS members,
         (SELECT count(*) FROM members WHERE dojo_id = 'rouge-suwon') AS suwon_members,
         (SELECT count(*) FROM membership_periods) AS periods,
         (SELECT count(*) FROM membership_purchases) AS purchases,
         (SELECT count(*) FROM payments) AS payments,
         (SELECT count(*) FROM membership_pauses) AS pauses,
         (SELECT count(*) FROM membership_period_changes) AS changes`,
    )
    .first()
  assert.deepEqual(counts, {
    members: 15,
    suwon_members: 13,
    periods: 16,
    purchases: 17,
    payments: 17,
    pauses: 4,
    changes: 26,
  })
}

/** 현재 기간과 구매가 같은 지점의 다른 회원 또는 다른 지점의 자료를 참조하지 못하게 한다. */
async function verifyOwnershipConstraints(database: D1Database) {
  for (const periodId of ['fixture-suwon-duplicate-period', 'fixture-gwangju-active-period']) {
    await assert.rejects(
      () =>
        database
          .prepare('UPDATE members SET current_period_id = ? WHERE id = ?')
          .bind(periodId, 'fixture-suwon-active')
          .run(),
      /FOREIGN KEY constraint failed/,
    )
  }
  await database
    .prepare('UPDATE members SET current_period_id = ? WHERE id = ?')
    .bind('fixture-suwon-active-prior', 'fixture-suwon-active')
    .run()
  const ownPeriod = await database
    .prepare('SELECT current_period_id FROM members WHERE id = ?')
    .bind('fixture-suwon-active')
    .first<{ current_period_id: string }>()
  assert.deepEqual(ownPeriod, { current_period_id: 'fixture-suwon-active-prior' })
  await database
    .prepare('UPDATE members SET current_period_id = ? WHERE id = ?')
    .bind('fixture-suwon-active-period', 'fixture-suwon-active')
    .run()
  await assert.rejects(
    () =>
      database
        .prepare('UPDATE membership_purchases SET period_id = ? WHERE id = ?')
        .bind('fixture-suwon-duplicate-period', 'fixture-suwon-active-purchase')
        .run(),
    /FOREIGN KEY constraint failed/,
  )
  await assert.rejects(
    () =>
      database
        .prepare('UPDATE membership_purchases SET product_id = ? WHERE id = ?')
        .bind('rouge-gwangju-month-1', 'fixture-suwon-active-purchase')
        .run(),
    /FOREIGN KEY constraint failed/,
  )
}

/** 하루 한 건의 출석 제약과 다른 지점 회원의 같은 날 기록을 확인한다. 출석 승인 API 검증은 아니다. */
async function verifyAttendanceConstraints(database: D1Database) {
  const initialAttendance = database
    .prepare(
      `SELECT * FROM attendances
       WHERE dojo_id = ? AND member_id = ? AND attendance_date = ? ORDER BY id`,
    )
    .bind('rouge-suwon', 'fixture-suwon-active', FIXTURE_REFERENCE_DATE)
  const initialRecords = await initialAttendance.all()
  assert.deepEqual(initialRecords.results, [
    {
      id: 'fixture-attendance',
      dojo_id: 'rouge-suwon',
      member_id: 'fixture-suwon-active',
      attendance_date: FIXTURE_REFERENCE_DATE,
      checked_in_at: FIXTURE_INSTANT,
      source: 'admin',
      kiosk_device_id: null,
      created_by_admin_id: 'fixture-admin',
      reason: '가상 출석 이력. 실제 체크인 아님.',
      created_at: FIXTURE_INSTANT,
      version: 1,
      contract_period_id: null,
      contract_product_id: null,
      contract_type: null,
      weekly_attendance_days: null,
      attended_week_days: null,
      remaining_sessions_after: null,
      contract_receipt_json: null,
    },
  ])
  const duplicateAttendanceInstant = `${FIXTURE_REFERENCE_DATE}T01:00:00.000Z`
  const attendance = database.prepare(
    `INSERT INTO attendances
     (id, dojo_id, member_id, attendance_date, checked_in_at, source, created_by_admin_id, reason, created_at)
     VALUES (?, ?, ?, ?, ?, 'admin', 'fixture-admin', '로컬 가상 제약 검증', ?)`,
  )
  await assert.rejects(
    () =>
      attendance
        .bind(
          'verify-duplicate-attendance',
          'rouge-suwon',
          'fixture-suwon-active',
          FIXTURE_REFERENCE_DATE,
          duplicateAttendanceInstant,
          duplicateAttendanceInstant,
        )
        .run(),
    /UNIQUE constraint failed/,
  )
  const preservedRecords = await initialAttendance.all()
  assert.equal(preservedRecords.results.length, 1, '같은 날의 출석은 최초 한 건만 유지합니다.')
  assert.deepEqual(
    preservedRecords.results,
    initialRecords.results,
    '중복 출석이 거절된 뒤 최초 출석 ID·시각·처리자 등 원문이 변경되었습니다.',
  )
  await attendance
    .bind(
      'verify-gwangju-attendance',
      'rouge-gwangju',
      'fixture-gwangju-active',
      FIXTURE_REFERENCE_DATE,
      FIXTURE_INSTANT,
      FIXTURE_INSTANT,
    )
    .run()
  const records = await database
    .prepare(
      'SELECT dojo_id, member_id FROM attendances WHERE attendance_date = ? ORDER BY dojo_id',
    )
    .bind(FIXTURE_REFERENCE_DATE)
    .all<{ dojo_id: string; member_id: string }>()
  assert.deepEqual(records.results, [
    { dojo_id: 'rouge-gwangju', member_id: 'fixture-gwangju-active' },
    { dojo_id: 'rouge-suwon', member_id: 'fixture-suwon-active' },
  ])
}

/** 중복 환불·잘못된 날짜·정수가 아닌 상품 기간을 실제 SQL 제약으로 거절한다. */
async function verifyValueConstraints(database: D1Database) {
  await assert.rejects(
    () =>
      database
        .prepare(
          `INSERT INTO membership_refunds
           (id, dojo_id, member_id, period_id, refund_date, reason, created_by_admin_id, created_at)
           SELECT 'verify-duplicate-refund', dojo_id, member_id, period_id,
             refund_date, reason, created_by_admin_id, created_at
           FROM membership_refunds WHERE id = 'fixture-refund'`,
        )
        .run(),
    /UNIQUE constraint failed/,
  )
  for (const months of [0, 1.5]) {
    await assert.rejects(() =>
      database
        .prepare('UPDATE membership_products SET duration_months = ? WHERE id = ?')
        .bind(months, 'rouge-suwon-month-1')
        .run(),
    )
  }
  for (const endDate of ['2027-02-29', '2027-01-01']) {
    await assert.rejects(
      () =>
        database
          .prepare('UPDATE membership_periods SET end_date = ? WHERE id = ?')
          .bind(endDate, 'fixture-suwon-month-end-period')
          .run(),
      /CHECK constraint failed/,
    )
  }
}

/** 요청자별 멱등 키는 지점 변경으로 중복 생성할 수 없으며 관리자와 기기는 별도 범위를 사용한다. */
async function verifyIdempotencyConstraints(database: D1Database) {
  const request = database.prepare(
    `INSERT INTO idempotency_requests
     (id, dojo_id, requester_admin_id, requester_kiosk_device_id, idempotency_key,
      request_hash, response_status, response_json, created_at, expires_at)
     VALUES (?, ?, ?, ?, 'verify-shared-key', 'fixture-request-hash', 200, '{"synthetic":true}', ?, ?)`,
  )
  await request
    .bind(
      'verify-admin-request',
      'rouge-suwon',
      'fixture-admin',
      null,
      FIXTURE_INSTANT,
      FIXTURE_INSTANT,
    )
    .run()
  await assert.rejects(
    () =>
      request
        .bind(
          'verify-admin-request-other-dojo',
          'rouge-gwangju',
          'fixture-admin',
          null,
          FIXTURE_INSTANT,
          FIXTURE_INSTANT,
        )
        .run(),
    /UNIQUE constraint failed/,
  )
  await request
    .bind(
      'verify-kiosk-request',
      'rouge-suwon',
      null,
      'fixture-revoked-kiosk',
      FIXTURE_INSTANT,
      FIXTURE_INSTANT,
    )
    .run()
}

/** 두 번째 참조 위반으로 batch 전체가 취소되어 앞선 정상 갱신도 남지 않는지 확인한다. */
async function verifyBatchRollback(database: D1Database) {
  const before = await database
    .prepare('SELECT notes, current_period_id FROM members WHERE id = ?')
    .bind('fixture-suwon-active')
    .first<{ notes: string; current_period_id: string }>()
  await assert.rejects(
    () =>
      database.batch([
        database
          .prepare('UPDATE members SET notes = ? WHERE id = ?')
          .bind('롤백되어야 할 변경', 'fixture-suwon-active'),
        database
          .prepare('UPDATE members SET current_period_id = ? WHERE id = ?')
          .bind('fixture-suwon-duplicate-period', 'fixture-suwon-active'),
      ]),
    /FOREIGN KEY constraint failed/,
  )
  const after = await database
    .prepare('SELECT notes, current_period_id FROM members WHERE id = ?')
    .bind('fixture-suwon-active')
    .first<{ notes: string; current_period_id: string }>()
  assert.deepEqual(after, before, '실패한 batch의 앞선 정상 갱신이 남아 있습니다.')
}

/** 시드 재실행이 수정한 현재 기간·회원 메모와 새로 추가한 지점을 덮어쓰지 않는지 확인한다. */
async function verifyReseedingPreservesChanges(database: D1Database) {
  await database.batch([
    database
      .prepare('UPDATE members SET notes = ? WHERE id = ?')
      .bind('재실행 뒤에도 보존할 메모', 'fixture-suwon-active'),
    database
      .prepare('UPDATE membership_periods SET end_date = ? WHERE id = ?')
      .bind('2026-12-15', 'fixture-suwon-active-period'),
    database
      .prepare(
        `INSERT INTO dojos (id, slug, name, timezone, created_at, updated_at)
         VALUES ('verify-custom-dojo', 'verify-custom', '추가한 가상 지점', 'Asia/Seoul', ?, ?)`,
      )
      .bind(FIXTURE_INSTANT, FIXTURE_INSTANT),
  ])
  assert.equal(await seedDatabaseFixtures(database, 'test'), 'already-seeded')
  const changedMember = await database
    .prepare(
      `SELECT member.notes, period.end_date FROM members AS member
       JOIN membership_periods AS period ON period.id = member.current_period_id
       WHERE member.id = 'fixture-suwon-active'`,
    )
    .first<{ notes: string; end_date: string }>()
  assert.deepEqual(changedMember, {
    notes: '재실행 뒤에도 보존할 메모',
    end_date: '2026-12-15',
  })
  const customDojo = await database
    .prepare("SELECT name FROM dojos WHERE id = 'verify-custom-dojo'")
    .first<{ name: string }>()
  assert.deepEqual(customDojo, { name: '추가한 가상 지점' })
  await verifyFixtureSnapshots(database)
}

/** 운영 환경과 환경 누락은 DB 속성에 접근하기 전에 거절되어야 한다. */
async function verifyEnvironmentGuard(database: D1Database) {
  const inaccessibleDatabase = new Proxy(database, {
    get() {
      throw new Error('거절해야 할 환경에서 DB에 접근했습니다.')
    },
  })
  for (const environment of ['production', undefined]) {
    await assert.rejects(
      () => seedDatabaseFixtures(inaccessibleDatabase, environment),
      /development 또는 test를 명시한 로컬 DB/,
    )
  }
}

/** 표식 없는 기존 지점이 있으면 별도 임시 DB에서도 시드를 거절하고 원래 자료를 보존한다. */
async function verifyOccupiedDatabaseGuard(stateRoot: string) {
  const occupiedRoot = join(stateRoot, 'occupied')
  await applyMigrations('test', occupiedRoot)
  const platform = await localPlatform('test', occupiedRoot)
  try {
    await platform.env.DB.prepare(
      `INSERT INTO dojos (id, slug, name, timezone, created_at, updated_at)
       VALUES ('existing-dojo', 'existing', '기존 지점', 'Asia/Seoul', ?, ?)`,
    )
      .bind(FIXTURE_INSTANT, FIXTURE_INSTANT)
      .run()
    await assert.rejects(
      () => seedDatabaseFixtures(platform.env.DB, 'test'),
      /기존 업무 데이터가 있어 가상 seed를 거절/,
    )
    const dojos = await platform.env.DB.prepare('SELECT id FROM dojos').all<{ id: string }>()
    assert.deepEqual(dojos.results, [{ id: 'existing-dojo' }])
    const members = await platform.env.DB.prepare('SELECT count(*) AS count FROM members').first()
    assert.deepEqual(members, { count: 0 })
  } finally {
    await platform.dispose()
  }
}

/** 같은 임시 루트의 개발 DB에는 테스트 마이그레이션과 시드 자료가 섞이지 않는다. */
async function verifyEnvironmentIsolation(stateRoot: string) {
  const emptyDevelopment = await localPlatform('development', stateRoot)
  try {
    const existing = await emptyDevelopment.env.DB.prepare(
      "SELECT count(*) AS count FROM sqlite_master WHERE type = 'table' AND name = 'dojos'",
    ).first()
    assert.deepEqual(existing, { count: 0 }, '테스트 스키마가 개발 DB에 섞였습니다.')
  } finally {
    await emptyDevelopment.dispose()
  }
  await applyMigrations('development', stateRoot)
  const development = await localPlatform('development', stateRoot)
  try {
    await verifySchema(development.env.DB)
    const members = await development.env.DB.prepare(
      'SELECT count(*) AS count FROM members',
    ).first()
    assert.deepEqual(members, { count: 0 }, '테스트 회원이 개발 DB에 섞였습니다.')
  } finally {
    await development.dispose()
  }
}

const stateRoot = await mkdtemp(join(tmpdir(), 'bjj-database-check-'))
try {
  await applyMigrations('test', stateRoot)
  await applyMigrations('test', stateRoot)
  const test = await localPlatform('test', stateRoot)
  try {
    await verifySchema(test.env.DB)
    await verifyEnvironmentGuard(test.env.DB)
    assert.equal(await seedDatabaseFixtures(test.env.DB, 'test'), 'seeded')
    await verifyFixtureCounts(test.env.DB)
    await verifyFixtureSnapshots(test.env.DB)
    await verifyPauseRequestEligibility(test.env.DB)
    await verifyAttendanceMemberships(test.env.DB)
    await verifyOwnershipConstraints(test.env.DB)
    await verifyAttendanceConstraints(test.env.DB)
    await verifyValueConstraints(test.env.DB)
    await verifyIdempotencyConstraints(test.env.DB)
    await verifyBatchRollback(test.env.DB)
    await verifyReseedingPreservesChanges(test.env.DB)
  } finally {
    await test.dispose()
  }
  await verifyEnvironmentIsolation(stateRoot)
  await verifyOccupiedDatabaseGuard(stateRoot)
  console.log(
    'D1 로컬 마이그레이션·참조/중복 제약·가상 시드 보존·휴회 신청 자격/보상 계획·회원권 상태/출석 거절 코드·최초 출석 원문 보존·환경 분리·롤백 검증 통과. 순수 판정의 허용은 권한 승인·저장 완료가 아니며 인증·업무 API·원격 Free 성능 검증은 포함하지 않습니다.',
  )
} finally {
  await rm(stateRoot, { recursive: true, force: true })
}
