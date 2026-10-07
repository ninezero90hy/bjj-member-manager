import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isRecord } from './remote/measurements.ts'

const MEASUREMENT_PATH = new URL(
  '../docs/measurements/google-auth-2026-10-06.json',
  import.meta.url,
)
const BASELINE_PATH = new URL('../docs/measurements/free-budget-2026-10-05.json', import.meta.url)
const OUTPUT_PATH = new URL(
  '../docs/measurements/google-auth-free-budget-2026-10-06.json',
  import.meta.url,
)
const PROJECT_ROOT = fileURLToPath(new URL('../', import.meta.url))
const DEFAULT_SOURCES = {
  measurement: 'docs/measurements/google-auth-2026-10-06.json',
  baseline: 'docs/measurements/free-budget-2026-10-05.json',
}
const EXTERNAL_SOURCES = {
  measurement: 'external-measurement.json',
  baseline: 'external-baseline.json',
}
const PUBLIC_SOURCE_PATTERN = /^docs\/measurements\/[A-Za-z0-9][A-Za-z0-9._-]*\.json$/
const DAILY_ASSUMPTIONS = { loginFlows: 20, additionalSessionRequests: 1_000 }
const FLOW_KINDS = ['health', 'config', 'challenge', 'google-login', 'session', 'logout'] as const
const PHASES = ['functional', 'cold', 'warm', 'refresh']
const KIND_PATHS = new Map([
  ['health', '/api/runtime/health'],
  ['config', '/api/admin/auth/config'],
  ['challenge', '/api/admin/auth/challenge'],
  ['google-login', '/api/admin/auth/google'],
  ['session', '/api/admin/me'],
  ['logout', '/api/admin/auth/logout'],
])
const FREE_LIMITS = {
  requestsPerDay: 100_000,
  rowsReadPerDay: 5_000_000,
  rowsWrittenPerDay: 100_000,
  cpuMsPerRequest: 10,
}

function record(value: unknown, label: string): Record<string, unknown> {
  assert(isRecord(value), `${label}: 객체가 필요합니다.`)
  return value
}

function integer(value: unknown, label: string): number {
  assert(
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0,
    `${label}: 안전한 정수가 필요합니다.`,
  )
  return value
}

function sum(values: number[]): number {
  return integer(
    values.reduce((total, value) => total + value, 0),
    '예산 합계',
  )
}

function multiply(left: number, right: number): number {
  return integer(left * right, '예산 곱셈')
}

function distribution(value: unknown, expectedCount: number) {
  const input = record(value, '측정 분포')
  const count = integer(input.count, 'count')
  const min = integer(input.min, 'min')
  const median = integer(input.median, 'median')
  const p95 = integer(input.p95, 'p95')
  const max = integer(input.max, 'max')
  const total = integer(input.total, 'total')
  assert(count === expectedCount && count > 0, '분포와 HTTP 표본 수가 다릅니다.')
  assert(min <= median && median <= p95 && p95 <= max, '분포 순서가 잘못됐습니다.')
  assert(
    total >= multiply(min, count) && total <= multiply(max, count),
    '분포 합계가 범위를 벗어났습니다.',
  )
  return { count, max }
}

function missingCpuRequest(value: unknown) {
  const input = record(value, '미확인 CPU 요청')
  assert(
    typeof input.rayId === 'string' && /^[a-f0-9]{16}$/.test(input.rayId),
    '미확인 CF-Ray가 잘못됐습니다.',
  )
  assert(
    typeof input.phase === 'string' && PHASES.includes(input.phase),
    '미확인 단계가 잘못됐습니다.',
  )
  const kind = FLOW_KINDS.find((candidate) => candidate === input.kind)
  assert(kind && input.path === KIND_PATHS.get(kind), '미확인 경로가 잘못됐습니다.')
  const method = kind === 'google-login' || kind === 'logout' ? 'POST' : 'GET'
  assert(input.method === method, '미확인 메서드가 잘못됐습니다.')
  const status = integer(input.status, '미확인 상태')
  assert(status >= 100 && status <= 599, '미확인 상태 범위가 잘못됐습니다.')
  return {
    rayId: input.rayId,
    method,
    path: KIND_PATHS.get(kind),
    status,
    phase: input.phase,
    kind,
  }
}

function percentage(used: number, limit: number): number {
  return Number(((used * 100) / limit).toFixed(6))
}

function measurementDate(value: unknown): string {
  assert(
    typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number(value.slice(0, 4)) > 0,
    '측정일 형식이 잘못됐습니다.',
  )
  const parsed = new Date(`${value}T00:00:00.000Z`)
  assert(
    Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value,
    '측정일에 실제 달력 날짜가 필요합니다.',
  )
  return value
}

function sourceLabel(value: unknown, kind: keyof typeof DEFAULT_SOURCES): string {
  assert(
    typeof value === 'string' &&
      (PUBLIC_SOURCE_PATTERN.test(value) || value === EXTERNAL_SOURCES[kind]),
    '공개 측정 출처 표시가 잘못됐습니다.',
  )
  return value
}

/** 공개 문서 경로만 출처로 기록하고 다른 로컬 입력은 이름·절대 경로 없이 표시한다. */
function inputSourceLabel(path: string | URL, kind: keyof typeof DEFAULT_SOURCES): string {
  const absolutePath = path instanceof URL ? fileURLToPath(path) : resolve(path)
  const projectPath = relative(PROJECT_ROOT, absolutePath).split(sep).join('/')
  if (PUBLIC_SOURCE_PATTERN.test(projectPath)) return projectPath
  return EXTERNAL_SOURCES[kind]
}

/** 인증의 관측 최대 비용을 일일 가정에 적용한다. 상한 보장이나 운영 승인으로 쓰지 않는다. */
export function calculateGoogleAuthBudget(
  measurement: unknown,
  baseline: unknown,
  sourceLabels: unknown = DEFAULT_SOURCES,
) {
  const report = record(measurement, 'Google 인증 측정')
  const previous = record(baseline, '가상 조회 예산')
  const measuredAt = measurementDate(report.measuredAt)
  assert(previous.measuredAt === '2026-10-05', '기존 조회 예산의 측정일이 다릅니다.')
  const sources = record(sourceLabels, '예산 입력 출처')
  const inputs = [
    sourceLabel(sources.measurement, 'measurement'),
    sourceLabel(sources.baseline, 'baseline'),
  ]
  const requests = integer(report.requests, '측정 요청 수')
  assert(
    requests > 0 && integer(report.successfulLogins, '성공 로그인 수') > 0,
    '실제 로그인 표본이 필요합니다.',
  )
  const cpu = record(report.cpu, 'CPU')
  const cpuMatched = integer(cpu.matched, 'CPU.matched')
  assert(
    integer(cpu.expected, 'CPU.expected') === requests && cpuMatched <= requests,
    'CPU 대조 표본 수가 잘못됐습니다.',
  )
  const completeCpuCoverage = cpuMatched === requests
  if (cpu.completeCoverage !== undefined)
    assert(cpu.completeCoverage === completeCpuCoverage, 'CPU 전체 대조 상태가 다릅니다.')
  const missingInput = cpu.missing ?? []
  assert(Array.isArray(missingInput), '미확인 CPU 요청 배열이 필요합니다.')
  const missing = missingInput.map(missingCpuRequest)
  assert(missing.length === requests - cpuMatched, '미확인 CPU 요청 수가 다릅니다.')
  assert(
    new Set(missing.map((entry) => entry.rayId)).size === missing.length,
    '미확인 CPU 요청이 중복됐습니다.',
  )
  assert(
    typeof report.version === 'string' &&
      /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(report.version),
    '배포 버전이 필요합니다.',
  )
  assert(Array.isArray(cpu.versions), 'CPU 버전 배열이 필요합니다.')
  if (cpuMatched > 0)
    assert(
      cpu.versions.length === 1 && cpu.versions[0] === report.version,
      'CPU 배포 버전이 다릅니다.',
    )
  if (cpuMatched === 0) assert(cpu.versions.length === 0, 'CPU 표본 없는 배포 증거입니다.')
  const http = record(report.http, 'HTTP')
  const cpuGroups = record(cpu.summary, 'CPU 분포')
  for (const name of Object.keys(cpuGroups))
    assert(Object.hasOwn(http, name), 'HTTP와 연결되지 않은 CPU 경로입니다.')
  const groups = Object.entries(http).map(([name, value]) => {
    const [phase, kind, extra] = name.split(':')
    assert(phase && PHASES.includes(phase) && !extra, '요청 단계가 잘못됐습니다.')
    const flowKind = FLOW_KINDS.find((candidate) => candidate === kind)
    assert(flowKind, '일일 로그인 경로가 아닙니다.')
    const group = record(value, 'HTTP 경로')
    const count = integer(group.requests, '경로 요청 수')
    const knownCpu = cpuGroups[name]
    const knownCount =
      knownCpu === undefined ? 0 : integer(record(knownCpu, 'CPU 경로').count, 'CPU 경로 표본 수')
    assert(knownCount <= count, 'CPU 경로 표본이 HTTP 표본을 초과합니다.')
    const missingCount = missing.filter((entry) => `${entry.phase}:${entry.kind}` === name).length
    assert(knownCount + missingCount === count, '경로의 CPU 확인·미확인 표본 합계가 다릅니다.')
    return {
      kind: flowKind,
      requests: count,
      queries: distribution(group.queries, count).max,
      rowsRead: distribution(group.rowsRead, count).max,
      rowsWritten: distribution(group.rowsWritten, count).max,
      cpuKnownCount: knownCount,
      cpuMs: knownCpu === undefined ? null : distribution(knownCpu, knownCount).max,
    }
  })
  assert(sum(groups.map((group) => group.requests)) === requests, '측정 요청 합계가 다릅니다.')
  assert(
    sum(groups.map((group) => group.cpuKnownCount)) === cpuMatched,
    '확인한 CPU 표본 합계가 다릅니다.',
  )
  if (report.d1Coverage !== undefined) {
    const coverage = record(report.d1Coverage, 'D1 전체 대조')
    assert(
      coverage.completeCoverage === true &&
        coverage.expected === requests &&
        coverage.matched === requests,
      'HTTP 전체의 D1 소비가 확인되지 않았습니다.',
    )
  }
  const observedCosts = Object.fromEntries(
    FLOW_KINDS.map((kind) => {
      const samples = groups.filter((entry) => entry.kind === kind)
      assert(samples.length > 0, '일일 로그인 경로의 관측값이 누락됐습니다.')
      const knownCpuValues = samples.flatMap((entry) => (entry.cpuMs === null ? [] : [entry.cpuMs]))
      return [
        kind,
        {
          maxQueries: Math.max(...samples.map((entry) => entry.queries)),
          maxRowsRead: Math.max(...samples.map((entry) => entry.rowsRead)),
          maxRowsWritten: Math.max(...samples.map((entry) => entry.rowsWritten)),
          maxCpuMs: knownCpuValues.length > 0 ? Math.max(...knownCpuValues) : null,
          cpuKnownSamples: sum(samples.map((entry) => entry.cpuKnownCount)),
          cpuExpectedSamples: sum(samples.map((entry) => entry.requests)),
        },
      ]
    }),
  )
  const knownCpuValues = groups.flatMap((group) => (group.cpuMs === null ? [] : [group.cpuMs]))
  const measuredMaxCpuMs = knownCpuValues.length > 0 ? Math.max(...knownCpuValues) : null
  const allKnownBelowCpuLimit =
    measuredMaxCpuMs !== null && measuredMaxCpuMs < FREE_LIMITS.cpuMsPerRequest
  const allMeasuredBelowCpuLimit = completeCpuCoverage && allKnownBelowCpuLimit
  assert(cpu.allWithinFreeCpu === allMeasuredBelowCpuLimit, 'CPU 한도 판정과 관측값이 다릅니다.')
  if (cpu.allKnownBelowFreeCpu !== undefined)
    assert(
      cpu.allKnownBelowFreeCpu === allKnownBelowCpuLimit,
      '확인한 CPU 표본의 한도 판정이 다릅니다.',
    )
  const atLimitRequests = integer(cpu.atLimitRequests, 'CPU 경계 표본')
  const aboveLimitRequests = integer(cpu.aboveLimitRequests, 'CPU 초과 표본')
  assert(
    sum([atLimitRequests, aboveLimitRequests]) <= cpuMatched,
    'CPU 경계 표본 수가 잘못됐습니다.',
  )
  assert(
    aboveLimitRequests > 0 ===
      (measuredMaxCpuMs !== null && measuredMaxCpuMs > FREE_LIMITS.cpuMsPerRequest),
    'CPU 초과 표본과 최대값이 다릅니다.',
  )
  if (cpuMatched > 0)
    assert(
      allKnownBelowCpuLimit === (atLimitRequests + aboveLimitRequests === 0),
      'CPU 경계·초과 표본이 일치하지 않습니다.',
    )
  const baselineScenarios = record(previous.scenarios, '기존 예산 시나리오')
  const normal = record(baselineScenarios.normal, '기존 기본 예산')
  const baselineRequests = integer(normal.requests, '기존 일일 요청')
  const baselineRowsRead = integer(normal.rowsRead, '기존 일일 읽기')
  const administrationRequests = integer(normal.administrationRequests, '기존 관리자 일일 요청')
  assert(
    baselineRequests === 5_100 && baselineRowsRead === 845_800 && administrationRequests === 1_100,
    '기존 가상 조회 예산이 다릅니다.',
  )
  const plannedWrites = record(previous.plannedBusinessWrites, '계획 업무 쓰기')
  assert(plannedWrites.implemented === false, '업무 쓰기 예산과 실측을 구분해야 합니다.')
  const plannedBusinessRowsWritten = integer(plannedWrites.rowsWrittenPerDay, '계획 업무 일일 쓰기')
  assert(plannedBusinessRowsWritten === 10_000, '계획 업무 쓰기 예산이 다릅니다.')
  const session = observedCosts.session
  assert(session, '세션 관측 비용이 필요합니다.')
  const flowCost = {
    queries: sum(Object.values(observedCosts).map((entry) => entry.maxQueries)),
    rowsRead: sum(Object.values(observedCosts).map((entry) => entry.maxRowsRead)),
    rowsWritten: sum(Object.values(observedCosts).map((entry) => entry.maxRowsWritten)),
  }

  function scenario(requestMultiplier: number) {
    const loginFlowRequests = multiply(DAILY_ASSUMPTIONS.loginFlows, FLOW_KINDS.length)
    const authenticationRequests = sum([
      loginFlowRequests,
      DAILY_ASSUMPTIONS.additionalSessionRequests,
    ])
    const authenticationRowsRead = sum([
      multiply(flowCost.rowsRead, DAILY_ASSUMPTIONS.loginFlows),
      multiply(session.maxRowsRead, DAILY_ASSUMPTIONS.additionalSessionRequests),
    ])
    const authenticationRowsWritten = sum([
      multiply(flowCost.rowsWritten, DAILY_ASSUMPTIONS.loginFlows),
      multiply(session.maxRowsWritten, DAILY_ASSUMPTIONS.additionalSessionRequests),
    ])
    const authorizationRowsRead = multiply(administrationRequests, session.maxRowsRead)
    const totalRequests = multiply(
      sum([baselineRequests, authenticationRequests]),
      requestMultiplier,
    )
    const rowsRead = multiply(
      sum([baselineRowsRead, authenticationRowsRead, authorizationRowsRead]),
      requestMultiplier,
    )
    const rowsWritten = multiply(
      sum([authenticationRowsWritten, plannedBusinessRowsWritten]),
      requestMultiplier,
    )
    const withinDailyLimits =
      totalRequests <= FREE_LIMITS.requestsPerDay &&
      rowsRead <= FREE_LIMITS.rowsReadPerDay &&
      rowsWritten <= FREE_LIMITS.rowsWrittenPerDay
    return {
      requestMultiplier,
      baseline: {
        requests: multiply(baselineRequests, requestMultiplier),
        rowsRead: multiply(baselineRowsRead, requestMultiplier),
      },
      authentication: {
        requests: multiply(authenticationRequests, requestMultiplier),
        queries: multiply(
          sum([
            multiply(flowCost.queries, DAILY_ASSUMPTIONS.loginFlows),
            multiply(session.maxQueries, DAILY_ASSUMPTIONS.additionalSessionRequests),
          ]),
          requestMultiplier,
        ),
        rowsRead: multiply(authenticationRowsRead, requestMultiplier),
        rowsWritten: multiply(authenticationRowsWritten, requestMultiplier),
      },
      administrationAuthorization: {
        additionalHttpRequests: 0,
        requestsChecked: multiply(administrationRequests, requestMultiplier),
        rowsRead: multiply(authorizationRowsRead, requestMultiplier),
      },
      plannedBusinessWrites: {
        implemented: false,
        rowsWritten: multiply(plannedBusinessRowsWritten, requestMultiplier),
        retryMultiplierApplied: requestMultiplier,
      },
      requests: totalRequests,
      rowsRead,
      rowsWritten,
      requestsPercentOfFreeLimit: percentage(totalRequests, FREE_LIMITS.requestsPerDay),
      rowsReadPercentOfFreeLimit: percentage(rowsRead, FREE_LIMITS.rowsReadPerDay),
      rowsWrittenPercentOfFreeLimit: percentage(rowsWritten, FREE_LIMITS.rowsWrittenPerDay),
      withinDailyLimits,
      overall: withinDailyLimits && allMeasuredBelowCpuLimit,
    }
  }
  const scenarios = { normal: scenario(1), retryDouble: scenario(2) }
  return {
    measuredAt,
    inputs,
    assumptions: {
      ...DAILY_ASSUMPTIONS,
      httpRequestsPerLoginFlow: FLOW_KINDS.length,
      existingAdministrationRequests: administrationRequests,
    },
    freeLimits: { ...FREE_LIMITS },
    dailyReset: { utc: '00:00', asiaSeoul: '09:00' },
    observedCosts,
    loginFlowCost: flowCost,
    scenarios,
    cpu: {
      expected: requests,
      matched: cpuMatched,
      completeCoverage: completeCpuCoverage,
      missing,
      measuredMaxMs: measuredMaxCpuMs,
      freeLimitMs: FREE_LIMITS.cpuMsPerRequest,
      atLimitRequests,
      aboveLimitRequests,
      allMeasuredBelowLimit: allMeasuredBelowCpuLimit,
      allKnownBelowLimit: allKnownBelowCpuLimit,
    },
    d1Coverage: { expected: requests, matched: requests, completeCoverage: true },
    overall: scenarios.normal.overall && scenarios.retryDouble.overall,
    accountUsageIncluded: false,
    readyForProduction: false,
    limitations: [
      ...(inputs.some((input) => Object.values(EXTERNAL_SOURCES).includes(input))
        ? ['공개 문서 밖 입력의 실제 경로와 파일 이름은 출처에서 생략합니다.']
        : []),
      '일일 조회 5,100회·읽기 845,800행은 이전 가상 조회 예산이며 이번 계정 전체의 실제 소비가 아닙니다.',
      '경로별 관측 최대 비용을 하루 로그인 20회·추가 세션 조회 1,000회에 적용한 가정이며 장기 자료·백로그·재시도 비용 상한을 보장하지 않습니다.',
      '기존 관리자 조회 1,100회에 세션 확인의 최대 읽기 비용을 추가합니다. 추가 HTTP 요청은 만들지 않으며 가상 표식 보호 조회도 포함해 보수적으로 계산합니다.',
      '업무 쓰기 10,000행/일은 미구현 기능의 계획 예산입니다. 재시도 2배 시나리오는 계획 쓰기에도 2배를 적용하며 실제 중복 저장·재시도 동작의 실측을 뜻하지 않습니다.',
      '다른 Worker·D1·일회성 시드·배포 검증·관리 쿼리는 합산하지 않았습니다. CPU는 정수 표시 표본이며 10ms 경계도 기준 아래로 판정하지 않습니다.',
      'D1 일일 가정은 전체 HTTP의 계측값을 사용합니다. 미확인 CPU는 0이나 다른 표본으로 대체하지 않으며 CPU 대조가 불완전하면 전체 무료 한도 판정은 거절합니다.',
      '인증 외 업무 저장과 장기 DB 용량은 이번 계산으로 운영 준비 완료를 판정하지 않습니다.',
    ],
  }
}

/** 기본 측정 파일 또는 명시한 로컬 파일로 예산을 만들며 오류 원문을 노출하지 않는다. */
async function writeGoogleAuthBudget() {
  assert(
    process.argv.length === 2 || process.argv.length === 5,
    '입력·기존 예산·출력 파일을 함께 지정해주세요.',
  )
  const measurementPath = process.argv[2] ?? MEASUREMENT_PATH
  const baselinePath = process.argv[3] ?? BASELINE_PATH
  const outputPath = process.argv[4] ?? OUTPUT_PATH
  const inputs: unknown[] = await Promise.all(
    [measurementPath, baselinePath].map(async (path) => JSON.parse(await readFile(path, 'utf8'))),
  )
  const budget = calculateGoogleAuthBudget(inputs[0], inputs[1], {
    measurement: inputSourceLabel(measurementPath, 'measurement'),
    baseline: inputSourceLabel(baselinePath, 'baseline'),
  })
  await writeFile(outputPath, `${JSON.stringify(budget, null, 2)}\n`, 'utf8')
  console.log(
    JSON.stringify(
      {
        normal: budget.scenarios.normal,
        retryDouble: budget.scenarios.retryDouble,
        cpu: budget.cpu,
        overall: budget.overall,
      },
      null,
      2,
    ),
  )
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await writeGoogleAuthBudget()
  } catch {
    console.error('Google 인증 측정과 기존 조회 예산의 형식·대조 상태를 확인해주세요.')
    process.exitCode = 1
  }
}
