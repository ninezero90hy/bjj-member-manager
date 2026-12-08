import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { getPlatformProxy, unstable_dev } from 'wrangler'
import type { D1Database } from '@cloudflare/workers-types'
import {
  evaluateAttendanceMembership,
  type AttendanceMembershipEvaluation,
} from '../src/domain/membership.ts'
import type { CurrentMembership } from '../src/domain/types.ts'
import { FIXTURE_REFERENCE_DATE, seedDatabaseFixtures } from './database/fixtures.ts'

const ENV_FILE = '.env.worker.example'
const HEALTH_PATH = '/api/runtime/health'
const LATENCY_SAMPLES = 20
const runExecutable = promisify(execFile)

/** 원격 binding을 끄고 환경별 임시 로컬 DB를 연다. */
function localPlatform(environment: string, stateRoot: string) {
  return getPlatformProxy<{ DB: D1Database }>({
    configPath: 'wrangler.jsonc',
    environment,
    envFiles: [ENV_FILE],
    persist: { path: join(stateRoot, environment, 'v3') },
    remoteBindings: false,
  })
}

/** Worker와 같은 테스트 저장소에 버전 마이그레이션과 별도 가상 자료를 적용한다. */
async function preparePreviewDatabase(stateRoot: string) {
  await runExecutable(process.execPath, [
    'node_modules/wrangler/bin/wrangler.js',
    'd1',
    'migrations',
    'apply',
    'DB',
    '--config',
    'wrangler.jsonc',
    '--env',
    'test',
    '--env-file',
    ENV_FILE,
    '--local',
    '--persist-to',
    join(stateRoot, 'test'),
  ])
  const platform = await localPlatform('test', stateRoot)
  try {
    assert.equal(await seedDatabaseFixtures(platform.env.DB, 'test'), 'seeded')
    await platform.env.DB.prepare(
      `INSERT INTO membership_products
        (id, dojo_id, name, created_at, updated_at, membership_type, total_sessions, weekly_attendance_days)
       VALUES ('fixture-preview-session-product', 'rouge-suwon', '가상 10회권', ?, ?, 'sessions', 10, NULL)`,
    )
      .bind('2026-10-05T00:00:00.000Z', '2026-10-05T00:00:00.000Z')
      .run()
  } finally {
    await platform.dispose()
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** 취소된 휴회의 전체 회수·복원 결과와 원구매·결제·변경 이력을 실제 D1 조회로 확인한다. */
async function verifyCancelledPauseApi(worker: Awaited<ReturnType<typeof unstable_dev>>) {
  const branchPath = '/api/preview/branches/rouge-suwon'
  const memberId = 'fixture-suwon-cancelled-pause'
  const periodId = `${memberId}-period`
  const kioskResponse = await worker.fetch(`${branchPath}/kiosk`, {
    method: 'POST',
    body: JSON.stringify({ lastFour: '1011' }),
  })
  assert.equal(kioskResponse.status, 200)
  assert.equal(kioskResponse.headers.get('cache-control'), 'no-store')
  const candidates: unknown = await kioskResponse.json()
  assert(Array.isArray(candidates) && candidates.length === 1 && isRecord(candidates[0]))
  assert.equal(candidates[0].id, memberId)
  assert.equal(candidates[0].today, '2026-10-05')
  assert.deepEqual(candidates[0].membership, {
    id: periodId,
    productName: '가상 1개월권',
    startDate: '2026-10-01',
    endDate: '2026-10-31',
    status: 'active',
    pauses: [],
  })
  assert.deepEqual(Object.keys(candidates[0]).sort(), ['displayName', 'id', 'membership', 'today'])

  const historyResponse = await worker.fetch(`${branchPath}/members/${memberId}/history`)
  assert.equal(historyResponse.status, 200)
  assert.equal(historyResponse.headers.get('cache-control'), 'no-store')
  const history: unknown = await historyResponse.json()
  assert(
    isRecord(history) &&
      Array.isArray(history.purchases) &&
      Array.isArray(history.payments) &&
      Array.isArray(history.pauses) &&
      Array.isArray(history.changes),
  )
  assert.equal(history.memberId, memberId)
  assert.deepEqual(history.periods, [
    { id: periodId, startDate: '2026-10-01', endDate: '2026-10-31', status: 'active' },
  ])
  assert.equal(history.purchases.length, 1)
  const purchase = history.purchases[0]
  assert(isRecord(purchase))
  assert.equal(purchase.id, `${memberId}-purchase`)
  assert.equal(purchase.durationMonths, 1)
  assert(!Object.hasOwn(purchase, 'amount'))
  assert.equal(purchase.calculatedStartDate, '2026-10-01')
  assert.equal(purchase.calculatedEndDate, '2026-10-31')
  assert.equal(purchase.purchasedAt, '2026-10-01T00:00:00.000Z')
  assert.equal(
    purchase.salesTerms,
    '시작일 포함·달력 개월·동일 일자 전날 또는 월말. 별도 일수 보장 없음.',
  )
  assert.deepEqual(history.payments, [
    {
      id: `${memberId}-purchase-payment`,
      purchaseId: `${memberId}-purchase`,
      method: 'cash',
      paidAt: '2026-10-01T00:00:00.000Z',
    },
  ])
  assert.equal(history.pauses.length, 1)
  const pause = history.pauses[0]
  assert(isRecord(pause))
  assert.equal(pause.id, 'fixture-cancelled-pause')
  assert.equal(pause.periodId, periodId)
  assert.equal(pause.status, 'cancelled')
  assert.equal(pause.requestedStartDate, '2026-10-04')
  assert.equal(pause.requestedEndDate, '2026-10-06')
  assert.equal(pause.actualStartDate, null)
  assert.equal(pause.actualEndDate, null)
  assert.equal(pause.grantedDays, 3)
  assert.equal(pause.recoveredDays, 3)
  assert.deepEqual(
    history.changes.map((change) => {
      assert(isRecord(change))
      return {
        kind: change.kind,
        beforeEndDate: change.beforeEndDate,
        afterEndDate: change.afterEndDate,
        createdAt: change.createdAt,
      }
    }),
    [
      {
        kind: 'pause_cancel',
        beforeEndDate: '2026-11-03',
        afterEndDate: '2026-10-31',
        createdAt: '2026-10-03T00:00:00.000Z',
      },
      {
        kind: 'pause',
        beforeEndDate: '2026-10-31',
        afterEndDate: '2026-11-03',
        createdAt: '2026-10-02T00:00:00.000Z',
      },
      {
        kind: 'registration',
        beforeEndDate: null,
        afterEndDate: '2026-10-31',
        createdAt: '2026-10-01T00:00:00.000Z',
      },
    ],
  )
  assert.equal(
    (await worker.fetch(`/api/preview/branches/rouge-gwangju/members/${memberId}/history`)).status,
    404,
  )
  console.log('휴회 취소의 전체 일수 회수·종료일 복원·원구매/결제 보존·조회 이력 검증 통과.')
}

/** 조기 복귀의 실제 휴회 구간·미사용 일수 회수와 원구매/결제 보존 결과를 조회로 확인한다. */
async function verifyReturnedPauseApi(worker: Awaited<ReturnType<typeof unstable_dev>>) {
  const branchPath = '/api/preview/branches/rouge-suwon'
  const memberId = 'fixture-suwon-returned-pause'
  const periodId = `${memberId}-period`
  const kioskResponse = await worker.fetch(`${branchPath}/kiosk`, {
    method: 'POST',
    body: JSON.stringify({ lastFour: '1012' }),
  })
  assert.equal(kioskResponse.status, 200)
  assert.equal(kioskResponse.headers.get('cache-control'), 'no-store')
  const candidates: unknown = await kioskResponse.json()
  assert(Array.isArray(candidates) && candidates.length === 1 && isRecord(candidates[0]))
  assert.equal(candidates[0].id, memberId)
  assert.equal(candidates[0].today, '2026-10-05')
  assert.deepEqual(candidates[0].membership, {
    id: periodId,
    productName: '가상 1개월권',
    startDate: '2026-10-01',
    endDate: '2026-11-01',
    status: 'active',
    pauses: [{ startDate: '2026-10-04', endDate: '2026-10-04' }],
  })
  assert.deepEqual(Object.keys(candidates[0]).sort(), ['displayName', 'id', 'membership', 'today'])

  const historyResponse = await worker.fetch(`${branchPath}/members/${memberId}/history`)
  assert.equal(historyResponse.status, 200)
  assert.equal(historyResponse.headers.get('cache-control'), 'no-store')
  const history: unknown = await historyResponse.json()
  assert(
    isRecord(history) &&
      Array.isArray(history.purchases) &&
      Array.isArray(history.payments) &&
      Array.isArray(history.pauses) &&
      Array.isArray(history.changes),
  )
  assert.equal(history.memberId, memberId)
  assert.deepEqual(history.periods, [
    { id: periodId, startDate: '2026-10-01', endDate: '2026-11-01', status: 'active' },
  ])
  assert.equal(history.purchases.length, 1)
  const purchase = history.purchases[0]
  assert(isRecord(purchase))
  assert.equal(purchase.id, `${memberId}-purchase`)
  assert(!Object.hasOwn(purchase, 'amount'))
  assert.equal(purchase.durationMonths, 1)
  assert.equal(purchase.calculatedStartDate, '2026-10-01')
  assert.equal(purchase.calculatedEndDate, '2026-10-31')
  assert.equal(purchase.purchasedAt, '2026-10-01T00:00:00.000Z')
  assert.deepEqual(history.payments, [
    {
      id: `${memberId}-purchase-payment`,
      purchaseId: `${memberId}-purchase`,
      method: 'cash',
      paidAt: '2026-10-01T00:00:00.000Z',
    },
  ])
  assert.equal(history.pauses.length, 1)
  const pause = history.pauses[0]
  assert(isRecord(pause))
  assert.equal(pause.id, 'fixture-returned-pause')
  assert.equal(pause.periodId, periodId)
  assert.equal(pause.status, 'returned')
  assert.equal(pause.requestedStartDate, '2026-10-04')
  assert.equal(pause.requestedEndDate, '2026-10-06')
  assert.equal(pause.actualStartDate, '2026-10-04')
  assert.equal(pause.actualEndDate, '2026-10-04')
  assert.equal(pause.grantedDays, 3)
  assert.equal(pause.recoveredDays, 2)
  assert.deepEqual(
    history.changes.map((change) => {
      assert(isRecord(change))
      return {
        kind: change.kind,
        beforeEndDate: change.beforeEndDate,
        afterEndDate: change.afterEndDate,
        createdAt: change.createdAt,
      }
    }),
    [
      {
        kind: 'pause_return',
        beforeEndDate: '2026-11-03',
        afterEndDate: '2026-11-01',
        createdAt: '2026-10-05T00:00:00.000Z',
      },
      {
        kind: 'pause',
        beforeEndDate: '2026-10-31',
        afterEndDate: '2026-11-03',
        createdAt: '2026-10-02T00:00:00.000Z',
      },
      {
        kind: 'registration',
        beforeEndDate: null,
        afterEndDate: '2026-10-31',
        createdAt: '2026-10-01T00:00:00.000Z',
      },
    ],
  )
  assert.equal(
    (await worker.fetch(`/api/preview/branches/rouge-gwangju/members/${memberId}/history`)).status,
    404,
  )
  console.log('조기 복귀의 실제 휴회 1일·회수 2일·복귀일 이용 구간과 원구매/결제 보존 검증 통과.')
}

/** 직접 늘리거나 줄인 현재 기간과 원구매·결제·이전 기간을 구분한 조회 결과를 확인한다. */
async function verifyAdjustedPeriodApi(worker: Awaited<ReturnType<typeof unstable_dev>>) {
  const branchPath = '/api/preview/branches/rouge-suwon'
  const memberId = 'fixture-suwon-adjusted-period'
  const periodId = `${memberId}-period`
  const priorPeriodId = `${memberId}-prior`
  const kioskResponse = await worker.fetch(`${branchPath}/kiosk`, {
    method: 'POST',
    body: JSON.stringify({ lastFour: '1013' }),
  })
  assert.equal(kioskResponse.status, 200)
  assert.equal(kioskResponse.headers.get('cache-control'), 'no-store')
  const candidates: unknown = await kioskResponse.json()
  assert(Array.isArray(candidates) && candidates.length === 1 && isRecord(candidates[0]))
  assert.equal(candidates[0].id, memberId)
  assert.equal(candidates[0].today, '2026-10-05')
  assert.deepEqual(candidates[0].membership, {
    id: periodId,
    productName: '가상 1개월권',
    startDate: '2026-10-02',
    endDate: '2026-11-03',
    status: 'active',
    pauses: [],
  })
  assert.deepEqual(Object.keys(candidates[0]).sort(), ['displayName', 'id', 'membership', 'today'])

  const historyResponse = await worker.fetch(`${branchPath}/members/${memberId}/history`)
  assert.equal(historyResponse.status, 200)
  assert.equal(historyResponse.headers.get('cache-control'), 'no-store')
  const history: unknown = await historyResponse.json()
  assert(isRecord(history) && Array.isArray(history.changes))
  assert.equal(history.branchId, 'rouge-suwon')
  assert.equal(history.memberId, memberId)
  assert.deepEqual(history.periods, [
    { id: periodId, startDate: '2026-10-02', endDate: '2026-11-03', status: 'active' },
    { id: priorPeriodId, startDate: '2026-07-01', endDate: '2026-07-31', status: 'active' },
  ])
  assert.deepEqual(history.purchases, [
    {
      id: `${memberId}-purchase`,
      periodId,
      productName: '가상 1개월권',
      durationMonths: 1,
      calculatedStartDate: '2026-10-01',
      calculatedEndDate: '2026-10-31',
      salesTerms: '시작일 포함·달력 개월·동일 일자 전날 또는 월말. 별도 일수 보장 없음.',
      purchasedAt: '2026-10-01T00:00:00.000Z',
    },
    {
      id: `${memberId}-prior-purchase`,
      periodId: priorPeriodId,
      productName: '가상 기존 약정 31일',
      durationMonths: 1,
      calculatedStartDate: '2026-07-01',
      calculatedEndDate: '2026-07-31',
      salesTerms: '기존 확정 종료일 보존. 새 기간 규칙으로 재계산하지 않음.',
      purchasedAt: '2026-07-01T00:00:00.000Z',
    },
  ])
  assert.deepEqual(history.payments, [
    {
      id: `${memberId}-purchase-payment`,
      purchaseId: `${memberId}-purchase`,
      method: 'cash',
      paidAt: '2026-10-01T00:00:00.000Z',
    },
    {
      id: `${memberId}-prior-purchase-payment`,
      purchaseId: `${memberId}-prior-purchase`,
      method: 'cash',
      paidAt: '2026-07-01T00:00:00.000Z',
    },
  ])
  assert.deepEqual(history.refunds, [])
  assert.deepEqual(history.pauses, [])
  assert.equal(history.changes.length, 4)
  const adjustments = history.changes.filter(
    (change) => isRecord(change) && change.kind === 'adjustment',
  )
  assert.deepEqual(adjustments, [
    {
      id: `${memberId}-shorten-change`,
      periodId,
      kind: 'adjustment',
      beforeStartDate: '2026-10-01',
      beforeEndDate: '2026-11-05',
      afterStartDate: '2026-10-02',
      afterEndDate: '2026-11-03',
      reason: '가상 이용기간 입력 오류 정정',
      createdAt: '2026-10-03T00:00:00.000Z',
    },
    {
      id: `${memberId}-extend-change`,
      periodId,
      kind: 'adjustment',
      beforeStartDate: '2026-10-01',
      beforeEndDate: '2026-10-31',
      afterStartDate: '2026-10-01',
      afterEndDate: '2026-11-05',
      reason: '가상 시설 휴관 보상',
      createdAt: '2026-10-02T00:00:00.000Z',
    },
  ])
  assert.equal(
    (await worker.fetch(`/api/preview/branches/rouge-gwangju/members/${memberId}/history`)).status,
    404,
  )
  console.log('관리자 기간 연장·단축 이력과 현재 기간·이전 기간·원구매/결제 보존 조회 검증 통과.')
}

/** 가상 HTTP 응답의 현재 기간과 실제 휴회 필드를 검증해 순수 회원권 판정에 전달한다. */
function membershipFromPreview(value: unknown): CurrentMembership | undefined {
  if (value === undefined) return undefined
  assert(isRecord(value))
  assert(typeof value.id === 'string')
  assert(value.productName === null || typeof value.productName === 'string')
  assert(typeof value.startDate === 'string' && typeof value.endDate === 'string')
  assert(value.status === 'active' || value.status === 'refunded')
  assert(Array.isArray(value.pauses))
  const pauses = value.pauses.map((pause: unknown) => {
    assert(isRecord(pause))
    assert(typeof pause.startDate === 'string' && typeof pause.endDate === 'string')
    return { startDate: pause.startDate, endDate: pause.endDate }
  })
  return {
    id: value.id,
    productName: value.productName,
    startDate: value.startDate,
    endDate: value.endDate,
    status: value.status,
    pauses,
  }
}

/** 같은 서버 날짜의 관리자·키오스크 조회를 출석 회원권 조건과 거절 코드에 연결한다. */
async function verifyAttendanceMembershipApi(
  worker: Awaited<ReturnType<typeof unstable_dev>>,
  members: unknown[],
  today: string,
) {
  assert.equal(today, FIXTURE_REFERENCE_DATE)
  const scenarios: {
    memberId: string
    lastFour: string
    expected: AttendanceMembershipEvaluation
  }[] = [
    {
      memberId: 'fixture-suwon-active',
      lastFour: '1001',
      expected: { allowed: true, status: 'active' },
    },
    {
      memberId: 'fixture-suwon-paused',
      lastFour: '1004',
      expected: { allowed: false, status: 'paused', code: 'MEMBERSHIP_PAUSED' },
    },
    {
      memberId: 'fixture-suwon-expired',
      lastFour: '1003',
      expected: { allowed: false, status: 'expired', code: 'MEMBERSHIP_EXPIRED' },
    },
    {
      memberId: 'fixture-suwon-refunded',
      lastFour: '1007',
      expected: { allowed: false, status: 'refunded', code: 'MEMBERSHIP_REFUNDED' },
    },
    {
      memberId: 'fixture-suwon-upcoming',
      lastFour: '1005',
      expected: { allowed: false, status: 'upcoming', code: 'MEMBERSHIP_NOT_STARTED' },
    },
    {
      memberId: 'fixture-suwon-none',
      lastFour: '1006',
      expected: { allowed: false, status: 'none', code: 'INVALID_INPUT' },
    },
  ]
  for (const scenario of scenarios) {
    const member = members.find((entry) => isRecord(entry) && entry.id === scenario.memberId)
    assert(isRecord(member), `관리자 조회에 ${scenario.memberId} 회원이 없습니다.`)
    const membership = membershipFromPreview(member.membership)
    assert.deepEqual(evaluateAttendanceMembership(membership, today), scenario.expected)

    const response = await worker.fetch('/api/preview/branches/rouge-suwon/kiosk', {
      method: 'POST',
      body: JSON.stringify({ lastFour: scenario.lastFour }),
    })
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    const candidates: unknown = await response.json()
    assert(Array.isArray(candidates))
    const candidate: unknown = candidates.find(
      (entry: unknown) => isRecord(entry) && entry.id === scenario.memberId,
    )
    assert(isRecord(candidate), `키오스크 조회에 ${scenario.memberId} 회원이 없습니다.`)
    assert.equal(candidate.today, today)
    assert.deepEqual(
      Object.keys(candidate).sort(),
      ['displayName', 'id', 'membership', 'today'].filter(
        (key) => key !== 'membership' || membership !== undefined,
      ),
    )
    const kioskMembership = membershipFromPreview(candidate.membership)
    assert.deepEqual(kioskMembership, membership)
    assert.deepEqual(evaluateAttendanceMembership(kioskMembership, today), scenario.expected)
  }
  for (const path of ['/api/kiosk/check-ins', '/api/admin/dojos/rouge-suwon/attendances']) {
    const response = await worker.fetch(path, {
      method: 'POST',
      body: JSON.stringify({ memberId: 'fixture-suwon-active' }),
    })
    assert.equal(response.status, 404)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    const error: unknown = await response.json()
    assert(isRecord(error) && error.code === 'NOT_FOUND')
  }
  console.log(
    'D1 관리자·키오스크 가상 조회의 6개 회원권 상태/거절 코드와 인증 비활성 환경의 출석 경로 차단 검증 통과.',
  )
}

/** 실제 Workers 런타임에서 D1 조회·지점 경계·민감 정보 제한과 최신 DB 반영을 확인한다. */
async function verifyPreviewApi(
  worker: Awaited<ReturnType<typeof unstable_dev>>,
  stateRoot: string,
) {
  const path = '/api/preview/branches/rouge-suwon'
  const snapshotResponse = await worker.fetch(path)
  assert.equal(snapshotResponse.status, 200)
  assert.equal(snapshotResponse.headers.get('cache-control'), 'no-store')
  const snapshot: unknown = await snapshotResponse.json()
  assert(isRecord(snapshot) && Array.isArray(snapshot.members) && Array.isArray(snapshot.products))
  assert(isRecord(snapshot.metadata) && snapshot.metadata.source === 'd1')
  assert.equal(snapshot.metadata.today, '2026-10-05')
  assert(typeof snapshot.metadata.today === 'string')
  await verifyAttendanceMembershipApi(worker, snapshot.members, snapshot.metadata.today)
  assert(snapshot.products.length > 0)
  assert(
    snapshot.products.every(
      (product) =>
        isRecord(product) &&
        typeof product.durationMonths === 'number' &&
        product.durationMonths > 0,
    ),
  )
  const refunded = snapshot.members.find(
    (member) => isRecord(member) && member.id === 'fixture-suwon-refunded',
  )
  assert(
    isRecord(refunded) &&
      isRecord(refunded.membership) &&
      refunded.membership.status === 'refunded',
  )
  assert(snapshot.members.every((member) => isRecord(member) && member.branchId === 'rouge-suwon'))

  const kiosk = await worker.fetch('/api/preview/branches/rouge-gwangju/kiosk', {
    method: 'POST',
    body: JSON.stringify({ lastFour: '1001' }),
  })
  assert.equal(kiosk.status, 200)
  const candidates: unknown = await kiosk.json()
  assert(Array.isArray(candidates) && candidates.length === 1 && isRecord(candidates[0]))
  assert.equal(candidates[0].id, 'fixture-gwangju-active')
  assert.deepEqual(Object.keys(candidates[0]).sort(), ['displayName', 'id', 'membership', 'today'])
  assert(!JSON.stringify(candidates).includes('01000001001'))
  const history = await worker.fetch(`${path}/members/fixture-suwon-active/history`)
  assert.equal(history.status, 200)
  const historyBody: unknown = await history.json()
  assert(
    isRecord(historyBody) &&
      Array.isArray(historyBody.periods) &&
      Array.isArray(historyBody.purchases),
  )
  assert(
    historyBody.periods.some(
      (period) =>
        isRecord(period) &&
        period.id === 'fixture-suwon-active-prior' &&
        period.endDate === '2026-07-31',
    ),
  )
  assert.equal(
    (await worker.fetch('/api/preview/branches/rouge-gwangju/members/fixture-suwon-active/history'))
      .status,
    404,
  )
  assert.equal(
    (await worker.fetch(`${path}/members/fixture-suwon-active/history?page=0`)).status,
    400,
  )
  assert.equal(
    (await worker.fetch(`${path}/kiosk`, { method: 'POST', body: '{invalid' })).status,
    400,
  )
  assert.equal(
    (await worker.fetch(`${path}/kiosk`, { method: 'POST', body: ' '.repeat(4097) })).status,
    413,
  )

  await verifyCancelledPauseApi(worker)
  await verifyReturnedPauseApi(worker)
  await verifyAdjustedPeriodApi(worker)

  const platform = await localPlatform('test', stateRoot)
  try {
    await platform.env.DB.prepare('UPDATE members SET notes = ? WHERE id = ?')
      .bind('로컬 검증에서 갱신한 메모', 'fixture-suwon-active')
      .run()
  } finally {
    await platform.dispose()
  }
  const refreshed: unknown = await (await worker.fetch(path)).json()
  assert(isRecord(refreshed) && Array.isArray(refreshed.members))
  assert(
    refreshed.members.some(
      (member) =>
        isRecord(member) &&
        member.id === 'fixture-suwon-active' &&
        member.note === '로컬 검증에서 갱신한 메모',
    ),
  )
  console.log(
    '실제 로컬 Worker의 D1 회원·상품·이력 조회, 지점·키오스크 경계와 재조회 반영 검증 통과.',
  )
}

/** 개발 DB와 테스트 DB를 분리하고 임시 테이블의 실제 읽기·쓰기 메타데이터를 확인한다. */
async function verifyLocalDatabase(stateRoot: string) {
  const development = await localPlatform('development', stateRoot)
  try {
    await development.env.DB.exec(
      "CREATE TABLE runtime_probe (value TEXT NOT NULL); INSERT INTO runtime_probe VALUES ('development');",
    )
  } finally {
    await development.dispose()
  }
  const test = await localPlatform('test', stateRoot)
  try {
    const existing = await test.env.DB.prepare(
      "SELECT count(*) AS existing FROM sqlite_master WHERE name = 'runtime_probe'",
    ).first<{ existing: number }>()
    assert.deepEqual(existing, { existing: 0 }, '개발 DB가 테스트 DB에 섞였습니다.')
    await test.env.DB.exec('CREATE TABLE runtime_probe (value TEXT NOT NULL)')
    const results = await test.env.DB.batch<{ value: string }>([
      test.env.DB.prepare("INSERT INTO runtime_probe VALUES ('test')"),
      test.env.DB.prepare('SELECT value FROM runtime_probe'),
    ])
    assert(
      results.every((result) => result.success),
      '로컬 SQL 실행 실패',
    )
    assert.deepEqual(results[1].results, [{ value: 'test' }])
    const rowsRead = results.reduce((sum, result) => sum + result.meta.rows_read, 0)
    const rowsWritten = results.reduce((sum, result) => sum + result.meta.rows_written, 0)
    assert(rowsRead > 0 && rowsWritten > 0, '실제 SQL 행 소비를 확인하지 못했습니다.')
    await test.env.DB.exec('DROP TABLE runtime_probe')
    console.log('로컬 D1 임시 SQL·환경 분리 검증:', { rowsRead, rowsWritten })
  } finally {
    await test.dispose()
  }
}

/** 빌드된 SPA와 실제 workerd/D1의 API 응답을 함께 검증한다. */
async function verifyRuntime(environment: string, stateRoot: string) {
  const worker = await unstable_dev('workers/index.ts', {
    config: 'wrangler.jsonc',
    env: environment,
    envFiles: [ENV_FILE],
    local: true,
    ip: '127.0.0.1',
    port: 0,
    inspectorPort: 0,
    persistTo: join(stateRoot, environment),
    logLevel: 'error',
    experimental: { disableExperimentalWarning: true, disableDevRegistry: true, watch: false },
  })
  try {
    const health = await worker.fetch(HEALTH_PATH)
    assert.equal(health.headers.get('cache-control'), 'no-store')
    if (environment === 'production') {
      assert.equal(health.status, 503, '미설정 운영 환경이 DB 연결 성공으로 표시됐습니다.')
      assert.equal((await worker.fetch('/api/preview/branches/rouge-suwon')).status, 503)
      return
    }
    assert.equal(health.status, 200)
    const body: unknown = await health.json()
    assert(body && typeof body === 'object')
    assert('environment' in body && body.environment === environment)
    assert('database' in body && body.database && typeof body.database === 'object')
    assert('connected' in body.database && body.database.connected === true)
    assert('rowsWritten' in body.database && body.database.rowsWritten === 0)
    for (const path of ['/api', '/api/missing', '/api/preview/missing']) {
      const response = await worker.fetch(path, {
        headers: { Accept: 'text/html', 'Sec-Fetch-Mode': 'navigate' },
      })
      assert.equal(response.status, 404)
      assert.match(response.headers.get('content-type') ?? '', /application\/json/)
    }
    const unsupportedMethod = await worker.fetch(HEALTH_PATH, { method: 'POST' })
    assert.equal(unsupportedMethod.status, 405)
    assert.equal(unsupportedMethod.headers.get('allow'), 'GET')
    const spa = await worker.fetch('/kiosk/suwon')
    assert.equal(spa.status, 200)
    assert.match(spa.headers.get('content-type') ?? '', /text\/html/)
    await verifyPreviewApi(worker, stateRoot)

    const latencies: number[] = []
    for (const sample of Array.from({ length: LATENCY_SAMPLES }, (_, index) => index)) {
      const started = performance.now()
      const response = await worker.fetch(HEALTH_PATH)
      assert.equal(response.status, 200, `로컬 요청 ${sample + 1} 실패`)
      await response.arrayBuffer()
      latencies.push(performance.now() - started)
    }
    latencies.sort((left, right) => left - right)
    console.log('로컬 health 왕복 시간(CPU·Free 한도 합격 판정 아님):', {
      samples: LATENCY_SAMPLES,
      medianMs: Number(latencies[Math.floor(latencies.length / 2)].toFixed(2)),
      p95Ms: Number(latencies[Math.ceil(latencies.length * 0.95) - 1].toFixed(2)),
    })
  } finally {
    await worker.stop()
  }
}

const stateRoot = await mkdtemp(join(tmpdir(), 'bjj-worker-check-'))
try {
  await verifyLocalDatabase(stateRoot)
  await preparePreviewDatabase(stateRoot)
  await verifyRuntime('test', stateRoot)
  await verifyRuntime('production', stateRoot)
  console.log(
    'Workers·D1 로컬 환경 검증 통과. 이 검증은 계정 플랜·원격 CPU·운영 부하를 측정하지 않습니다.',
  )
} finally {
  await rm(stateRoot, { recursive: true, force: true })
}
