import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isRecord } from './remote/measurements.ts'

const MEASUREMENT_PATH = new URL('../docs/measurements/preview-2026-10-05.json', import.meta.url)
const BUDGET_PATH = new URL('../docs/measurements/free-budget-2026-10-05.json', import.meta.url)
const MEASUREMENT_GROUPS = [
  { name: 'baseline:branch', usage: 'administration' },
  { name: 'baseline:kiosk', usage: 'kiosk' },
  { name: 'baseline:history', usage: 'administration' },
  { name: 'baseline:history-next', usage: 'administration' },
  { name: 'peak:kiosk', usage: 'kiosk' },
] as const
const DAILY_ASSUMPTIONS = {
  branches: 4,
  membersPerBranch: 100,
  visitsPerMember: 1,
  kioskRequestsPerVisit: 10,
  administrationRequests: 1_000,
  reserveRequests: 100,
  plannedAttendanceRowsWrittenPerVisit: 20,
  plannedOtherRowsWritten: 2_000,
}
const FREE_LIMITS = {
  requestsPerDay: 100_000,
  rowsReadPerDay: 5_000_000,
  rowsWrittenPerDay: 100_000,
  cpuMsPerRequest: 10,
  conservativeDatabaseBytes: 500_000_000,
}

function measurementObject(value: unknown, label: string): Record<string, unknown> {
  assert(isRecord(value), `${label}: 객체가 필요합니다.`)
  return value
}

function nonnegativeInteger(value: unknown, label: string): number {
  assert(
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0,
    `${label}: 잘못된 정수입니다.`,
  )
  return value
}

function measuredDistribution(value: unknown, label: string) {
  const summary = measurementObject(value, label)
  const count = nonnegativeInteger(summary.count, `${label}.count`)
  const min = nonnegativeInteger(summary.min, `${label}.min`)
  const median = nonnegativeInteger(summary.median, `${label}.median`)
  const p95 = nonnegativeInteger(summary.p95, `${label}.p95`)
  const max = nonnegativeInteger(summary.max, `${label}.max`)
  const total = nonnegativeInteger(summary.total, `${label}.total`)
  assert(
    count > 0 && min <= median && median <= p95 && p95 <= max,
    `${label}: 분포 순서가 잘못됐습니다.`,
  )
  assert(total >= min * count && total <= max * count, `${label}: 합계가 범위를 벗어났습니다.`)
  return { count, max, total }
}

function percentage(used: number, limit: number): number {
  return Number(((used * 100) / limit).toFixed(6))
}

/** 추적된 가상 조회 실측값과 고정된 이용 가정으로 일일 예산을 계산한다. 실제 소비 상한을 보장하지 않는다. */
export function calculateFreeBudget(measurement: unknown) {
  const report = measurementObject(measurement, 'measurement')
  assert(report.measuredAt === '2026-10-05', '측정일이 고정 입력과 다릅니다.')
  const dataset = measurementObject(report.dataset, 'dataset')
  assert(dataset.synthetic === true, '가상 자료 측정만 예산 입력으로 허용합니다.')
  assert(
    dataset.branches === DAILY_ASSUMPTIONS.branches &&
      dataset.membersPerBranch === DAILY_ASSUMPTIONS.membersPerBranch,
    '측정 자료의 지점·회원 수가 예산 가정과 다릅니다.',
  )
  const measuredRequests = nonnegativeInteger(report.requests, 'requests')
  assert(
    measuredRequests > 0 && nonnegativeInteger(report.httpFailures, 'httpFailures') === 0,
    '실패 없는 조회 측정이 필요합니다.',
  )
  const http = measurementObject(report.http, 'http')
  const cpu = measurementObject(report.cpu, 'cpu')
  const cpuSummary = measurementObject(cpu.summary, 'cpu.summary')
  assert(
    Object.keys(http).length === MEASUREMENT_GROUPS.length &&
      Object.keys(cpuSummary).length === MEASUREMENT_GROUPS.length,
    '측정 경로 집합이 다릅니다.',
  )
  assert(typeof report.version === 'string' && report.version.length > 0, '배포 버전이 필요합니다.')
  assert(
    Array.isArray(cpu.versions) && cpu.versions.length === 1 && cpu.versions[0] === report.version,
    'CPU 측정 배포 버전이 다릅니다.',
  )
  assert(
    nonnegativeInteger(cpu.expected, 'cpu.expected') === measuredRequests &&
      nonnegativeInteger(cpu.matched, 'cpu.matched') === measuredRequests,
    'CPU 요청 연계가 완전하지 않습니다.',
  )
  const groups = MEASUREMENT_GROUPS.map(({ name, usage }) => {
    const httpGroup = measurementObject(http[name], `http.${name}`)
    const requests = nonnegativeInteger(httpGroup.requests, `http.${name}.requests`)
    const rowsRead = measuredDistribution(httpGroup.rowsRead, `http.${name}.rowsRead`)
    const cpuMs = measuredDistribution(cpuSummary[name], `cpu.summary.${name}`)
    assert(rowsRead.count === requests && cpuMs.count === requests, `${name}: 표본 수가 다릅니다.`)
    assert(
      nonnegativeInteger(httpGroup.rowsWritten, `http.${name}.rowsWritten`) === 0,
      '이 계산기는 쓰기가 없는 조회 실측만 사용합니다.',
    )
    return { usage, requests, maxRowsRead: rowsRead.max, maxCpuMs: cpuMs.max }
  })
  assert(
    groups.reduce((sum, group) => sum + group.requests, 0) === measuredRequests,
    '측정 요청 합계가 다릅니다.',
  )
  const kioskRowsReadPerRequest = Math.max(
    ...groups.filter((group) => group.usage === 'kiosk').map((group) => group.maxRowsRead),
  )
  const administrationRowsReadPerRequest = Math.max(
    ...groups.filter((group) => group.usage === 'administration').map((group) => group.maxRowsRead),
  )
  const measuredMaxCpuMs = Math.max(...groups.map((group) => group.maxCpuMs))
  const aboveLimitRequests = nonnegativeInteger(report.cpuAbove10Ms, 'cpuAbove10Ms')
  const atLimitRequests = nonnegativeInteger(report.cpuAt10Ms, 'cpuAt10Ms')
  assert(
    aboveLimitRequests + atLimitRequests <= measuredRequests,
    'CPU 경계 표본 수가 잘못됐습니다.',
  )
  const hasAboveLimitRequests = aboveLimitRequests > 0
  const exceedsCpuLimit = measuredMaxCpuMs > FREE_LIMITS.cpuMsPerRequest
  assert(hasAboveLimitRequests === exceedsCpuLimit, 'CPU 최대값과 초과 표본 수가 다릅니다.')
  const allMeasuredBelowCpuLimit = measuredMaxCpuMs < FREE_LIMITS.cpuMsPerRequest
  assert(
    cpu.allWithinFreeCpu === allMeasuredBelowCpuLimit,
    'CPU 무료 한도 판정이 측정값과 다릅니다.',
  )
  const visitsPerDay =
    DAILY_ASSUMPTIONS.branches *
    DAILY_ASSUMPTIONS.membersPerBranch *
    DAILY_ASSUMPTIONS.visitsPerMember
  const kioskRequests = visitsPerDay * DAILY_ASSUMPTIONS.kioskRequestsPerVisit
  const administrationRequests =
    DAILY_ASSUMPTIONS.administrationRequests + DAILY_ASSUMPTIONS.reserveRequests
  const plannedRowsWrittenPerDay =
    visitsPerDay * DAILY_ASSUMPTIONS.plannedAttendanceRowsWrittenPerVisit +
    DAILY_ASSUMPTIONS.plannedOtherRowsWritten
  const databaseBytes = nonnegativeInteger(report.databaseBytes, 'databaseBytes')
  const seed = measurementObject(report.seedConsumption, 'seedConsumption')

  function scenario(requestMultiplier: number) {
    const requests = (kioskRequests + administrationRequests) * requestMultiplier
    const rowsRead =
      (kioskRequests * kioskRowsReadPerRequest +
        administrationRequests * administrationRowsReadPerRequest) *
      requestMultiplier
    assert(Number.isSafeInteger(rowsRead), '일일 읽기 예상량이 안전한 정수 범위를 벗어났습니다.')
    return {
      requestMultiplier,
      kioskRequests: kioskRequests * requestMultiplier,
      administrationRequests: administrationRequests * requestMultiplier,
      requests,
      rowsRead,
      requestsPercentOfFreeLimit: percentage(requests, FREE_LIMITS.requestsPerDay),
      rowsReadPercentOfFreeLimit: percentage(rowsRead, FREE_LIMITS.rowsReadPerDay),
      withinDailyReadAndRequestLimits:
        requests <= FREE_LIMITS.requestsPerDay && rowsRead <= FREE_LIMITS.rowsReadPerDay,
    }
  }

  return {
    measuredAt: report.measuredAt,
    input: 'docs/measurements/preview-2026-10-05.json',
    scope:
      '가상 조회 실측에 이용 가정을 적용한 일일 예산. 실제 소비 상한 보장이나 운영 승인 결과가 아님.',
    assumptions: { ...DAILY_ASSUMPTIONS, visitsPerDay },
    freeLimits: { ...FREE_LIMITS },
    measuredQueryCosts: {
      kioskRowsReadPerRequest,
      administrationRowsReadPerRequest,
      observedRowsWritten: 0,
    },
    scenarios: { normal: scenario(1), retryDouble: scenario(2) },
    plannedBusinessWrites: {
      implemented: false,
      rowsWrittenPerDay: plannedRowsWrittenPerDay,
      rowsWrittenPercentOfFreeLimit: percentage(
        plannedRowsWrittenPerDay,
        FREE_LIMITS.rowsWrittenPerDay,
      ),
      withinDailyWriteLimit: plannedRowsWrittenPerDay <= FREE_LIMITS.rowsWrittenPerDay,
      retryOverheadMeasured: false,
    },
    oneTimeSeedConsumption: {
      rowsRead: nonnegativeInteger(seed.rowsRead, 'seedConsumption.rowsRead'),
      rowsWritten: nonnegativeInteger(seed.rowsWritten, 'seedConsumption.rowsWritten'),
      includedInDailyScenarios: false,
    },
    storage: {
      measuredBytes: databaseBytes,
      budgetBytes: FREE_LIMITS.conservativeDatabaseBytes,
      percentOfBudget: percentage(databaseBytes, FREE_LIMITS.conservativeDatabaseBytes),
      withinBudget: databaseBytes <= FREE_LIMITS.conservativeDatabaseBytes,
    },
    cpu: {
      measuredMaxMs: measuredMaxCpuMs,
      freeLimitMs: FREE_LIMITS.cpuMsPerRequest,
      aboveLimitRequests,
      atLimitRequests,
      allMeasuredBelowLimit: allMeasuredBelowCpuLimit,
    },
    accountUsageIncluded: false,
    readyForProduction: false,
    limitations: [
      '경로별 관측 최대 읽기 행 수를 사용한 예산이며 자료·이력 증가나 오류 요청의 실제 비용 상한을 보장하지 않습니다.',
      '재시도 2배 시나리오는 조회 요청·읽기만 두 배로 계산합니다. 쓰기 재시도·인증·업무 처리의 소비는 측정하지 않았습니다.',
      '조회에서 관측한 쓰기 0행과 미구현 업무 쓰기의 설계 예산 10,000행/일은 별도입니다.',
      '계정 전체의 다른 Worker·D1 사용량, 일회성 시드·배포 검증 요청은 일일 시나리오에 합산하지 않았습니다.',
      `가상 조회 CPU 관측 최대는 ${measuredMaxCpuMs}ms이며 요청당 무료 한도는 ${FREE_LIMITS.cpuMsPerRequest}ms입니다. 인증·업무 저장은 미구현이며 운영 준비 완료로 판정하지 않습니다.`,
      'DB 용량은 현재 가상 자료의 실측값이며 장기 이력 증가량을 예측하지 않습니다.',
    ],
  }
}

/** 고정된 추적 측정 파일에서 재현 가능한 예산 JSON을 생성한다. 원격 연결과 자격 증명을 사용하지 않는다. */
async function writeFreeBudget() {
  assert(process.argv.length === 2, '사용법: node scripts/calculate-free-budget.ts')
  const measurement: unknown = JSON.parse(await readFile(MEASUREMENT_PATH, 'utf8'))
  const budget = calculateFreeBudget(measurement)
  await writeFile(BUDGET_PATH, `${JSON.stringify(budget, null, 2)}\n`, 'utf8')
  console.log('가상 조회 일일 무료 예산 생성:', fileURLToPath(BUDGET_PATH))
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await writeFreeBudget()
}
