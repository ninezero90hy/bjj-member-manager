import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { calculateGoogleAuthBudget } from './calculate-google-auth-budget.ts'

const VERSION = '11111111-1111-4111-8111-111111111111'
const PRIVATE_MARKER = 'private-value-must-not-be-printed'
const COSTS = [
  { kind: 'health', queries: 1, rowsRead: 1, rowsWritten: 0, cpuMs: 1 },
  { kind: 'config', queries: 1, rowsRead: 1, rowsWritten: 0, cpuMs: 1 },
  { kind: 'challenge', queries: 3, rowsRead: 5, rowsWritten: 4, cpuMs: 2 },
  { kind: 'google-login', queries: 8, rowsRead: 30, rowsWritten: 8, cpuMs: 16 },
  { kind: 'session', queries: 2, rowsRead: 12, rowsWritten: 0, cpuMs: 2 },
  { kind: 'logout', queries: 2, rowsRead: 2, rowsWritten: 1, cpuMs: 2 },
]

function distribution(value: number) {
  return { count: 1, min: value, median: value, p95: value, max: value, total: value }
}

function countedDistribution(value: number, count: number) {
  return { count, min: value, median: value, p95: value, max: value, total: value * count }
}

function measurement(maxCpuMs = 16) {
  const costs = COSTS.map((entry) => ({
    ...entry,
    cpuMs: entry.kind === 'google-login' ? maxCpuMs : entry.cpuMs,
  }))
  return {
    measuredAt: '2026-10-06',
    version: VERSION,
    requests: costs.length,
    successfulLogins: 1,
    failedLogins: 0,
    http: Object.fromEntries(
      costs.map((entry) => [
        `cold:${entry.kind}`,
        {
          requests: 1,
          statuses: { '200': 1 },
          queries: distribution(entry.queries),
          rowsRead: distribution(entry.rowsRead),
          rowsWritten: distribution(entry.rowsWritten),
        },
      ]),
    ),
    cpu: {
      expected: costs.length,
      matched: costs.length,
      versions: [VERSION],
      allWithinFreeCpu: maxCpuMs < 10,
      atLimitRequests: Number(maxCpuMs === 10),
      aboveLimitRequests: Number(maxCpuMs > 10),
      summary: Object.fromEntries(
        costs.map((entry) => [`cold:${entry.kind}`, distribution(entry.cpuMs)]),
      ),
    },
  }
}

async function baseline(): Promise<unknown> {
  return JSON.parse(
    await readFile(
      new URL('../docs/measurements/free-budget-2026-10-05.json', import.meta.url),
      'utf8',
    ),
  )
}

describe('daily Google authentication budget', () => {
  it('uses a later report date and explicit public sources without weakening partial CPU evidence', async () => {
    const input = measurement(13)
    const cpuSummary = { ...input.cpu.summary }
    delete cpuSummary['cold:session']
    const report = {
      ...input,
      measuredAt: '2026-10-07',
      d1Coverage: { expected: 6, matched: 6, completeCoverage: true },
      cpu: {
        ...input.cpu,
        matched: 5,
        completeCoverage: false,
        allWithinFreeCpu: false,
        summary: cpuSummary,
        missing: [
          {
            rayId: '0000000000000001',
            method: 'GET',
            path: '/api/admin/me',
            status: 200,
            phase: 'cold',
            kind: 'session',
          },
        ],
      },
    }
    const previous = await baseline()
    const budget = calculateGoogleAuthBudget(report, previous, {
      measurement: 'docs/measurements/google-auth-2026-10-07.json',
      baseline: 'docs/measurements/free-budget-2026-10-05.json',
    })
    expect(budget.measuredAt).toBe('2026-10-07')
    expect(budget.inputs).toEqual([
      'docs/measurements/google-auth-2026-10-07.json',
      'docs/measurements/free-budget-2026-10-05.json',
    ])
    expect(budget.cpu).toMatchObject({
      expected: 6,
      matched: 5,
      completeCoverage: false,
      measuredMaxMs: 13,
      allKnownBelowLimit: false,
      allMeasuredBelowLimit: false,
    })
    expect(budget.d1Coverage).toEqual({ expected: 6, matched: 6, completeCoverage: true })
    expect(budget.overall).toBe(false)
    expect(calculateGoogleAuthBudget(report, previous).inputs).toEqual([
      'docs/measurements/google-auth-2026-10-06.json',
      'docs/measurements/free-budget-2026-10-05.json',
    ])
  })

  it('accepts canonical Gregorian dates and rejects malformed or nonexistent dates', async () => {
    const previous = await baseline()
    for (const measuredAt of ['2026-10-07', '2028-02-29', '2000-02-29'])
      expect(calculateGoogleAuthBudget({ ...measurement(), measuredAt }, previous).measuredAt).toBe(
        measuredAt,
      )
    for (const measuredAt of [
      undefined,
      null,
      20261007,
      '2026-1-07',
      '2026-10-7',
      '2026-10-07T00:00:00Z',
      '2026-02-29',
      '2026-02-30',
      '1900-02-29',
      '2026-04-31',
      '0000-01-01',
      '2026-13-01',
      '2026-00-01',
    ])
      expect(() => calculateGoogleAuthBudget({ ...measurement(), measuredAt }, previous)).toThrow()
  })

  it('rejects private or ambiguous provenance labels without reflecting their values', async () => {
    const previous = await baseline()
    for (const source of [
      `/Users/${PRIVATE_MARKER}/input.json`,
      '../private.json',
      'docs/measurements/../private.json',
      'docs/measurements/input.json?token=private',
      'docs\\measurements\\input.json',
      'external-baseline.json',
      null,
    ]) {
      const calculate = () =>
        calculateGoogleAuthBudget(measurement(), previous, {
          measurement: source,
          baseline: 'docs/measurements/free-budget-2026-10-05.json',
        })
      expect(calculate).toThrow('공개 측정 출처 표시가 잘못됐습니다.')
      expect(calculate).not.toThrow(PRIVATE_MARKER)
    }
  })

  it('calculates all 53 HTTP/D1 costs independently from an incomplete 51-request CPU sample', async () => {
    const counts = [8, 8, 8, 10, 10, 9]
    const input = measurement()
    const http = Object.fromEntries(
      COSTS.map((entry, index) => {
        const count = counts[index]!
        return [
          `cold:${entry.kind}`,
          {
            requests: count,
            queries: countedDistribution(entry.queries, count),
            rowsRead: countedDistribution(entry.rowsRead, count),
            rowsWritten: countedDistribution(entry.rowsWritten, count),
          },
        ]
      }),
    )
    const cpuSummary = Object.fromEntries(
      COSTS.map((entry, index) => [
        `cold:${entry.kind}`,
        countedDistribution(entry.cpuMs, entry.kind === 'session' ? 8 : counts[index]!),
      ]),
    )
    const missing = [1, 2].map((index) => ({
      rayId: index.toString(16).padStart(16, '0'),
      method: 'GET',
      path: '/api/admin/me',
      status: 200,
      phase: 'cold',
      kind: 'session',
    }))
    const budget = calculateGoogleAuthBudget(
      {
        ...input,
        requests: 53,
        successfulLogins: 10,
        d1Coverage: { expected: 53, matched: 53, completeCoverage: true },
        http,
        cpu: {
          ...input.cpu,
          expected: 53,
          matched: 51,
          completeCoverage: false,
          summary: cpuSummary,
          aboveLimitRequests: 10,
          missing,
        },
      },
      await baseline(),
    )
    expect(budget.d1Coverage).toEqual({ expected: 53, matched: 53, completeCoverage: true })
    expect(budget.measuredAt).toBe('2026-10-06')
    expect(budget.inputs).toEqual([
      'docs/measurements/google-auth-2026-10-06.json',
      'docs/measurements/free-budget-2026-10-05.json',
    ])
    expect(budget.cpu).toMatchObject({
      expected: 53,
      matched: 51,
      completeCoverage: false,
      measuredMaxMs: 16,
    })
    expect(budget.cpu.missing).toHaveLength(2)
    expect(budget.observedCosts.session).toMatchObject({
      maxCpuMs: 2,
      cpuKnownSamples: 8,
      cpuExpectedSamples: 10,
    })
    expect(budget.scenarios.normal.rowsRead).toBe(872_020)
    expect(budget.scenarios.normal.withinDailyLimits).toBe(true)
    expect(budget.overall).toBe(false)
    for (const request of budget.cpu.missing) expect(request).not.toHaveProperty('cpuMs')
  })

  it('keeps missing CPU unknown even when every known sample is below 10ms', async () => {
    const input = measurement(9)
    const cpuSummary = { ...input.cpu.summary }
    delete cpuSummary['cold:session']
    const budget = calculateGoogleAuthBudget(
      {
        ...input,
        cpu: {
          ...input.cpu,
          matched: 5,
          completeCoverage: false,
          allWithinFreeCpu: false,
          summary: cpuSummary,
          missing: [
            {
              rayId: '0000000000000001',
              method: 'GET',
              path: '/api/admin/me',
              status: 200,
              phase: 'cold',
              kind: 'session',
            },
          ],
        },
      },
      await baseline(),
    )
    expect(budget.cpu.allKnownBelowLimit).toBe(true)
    expect(budget.cpu.allMeasuredBelowLimit).toBe(false)
    expect(budget.observedCosts.session?.maxCpuMs).toBeNull()
    expect(budget.overall).toBe(false)
  })

  it('rejects partial CPU claims with missing identities, count mismatches or incomplete D1', async () => {
    const input = measurement(9)
    const previous = await baseline()
    for (const invalid of [
      {
        ...input,
        cpu: { ...input.cpu, matched: 5, completeCoverage: false, allWithinFreeCpu: false },
      },
      { ...input, d1Coverage: { expected: 6, matched: 5, completeCoverage: false } },
      { ...input, cpu: { ...input.cpu, completeCoverage: false } },
    ])
      expect(() => calculateGoogleAuthBudget(invalid, previous)).toThrow()
  })
  it('adds 20 six-request flows, extra sessions and current authorization to the existing preview budget', async () => {
    const input = measurement()
    const original = structuredClone(input)
    const budget = calculateGoogleAuthBudget(input, await baseline())
    expect(budget.loginFlowCost).toEqual({ queries: 17, rowsRead: 51, rowsWritten: 13 })
    expect(budget.scenarios.normal).toMatchObject({
      requests: 6_220,
      rowsRead: 872_020,
      rowsWritten: 10_260,
      baseline: { requests: 5_100, rowsRead: 845_800 },
      authentication: { requests: 1_120, queries: 2_340, rowsRead: 13_020, rowsWritten: 260 },
      administrationAuthorization: {
        additionalHttpRequests: 0,
        requestsChecked: 1_100,
        rowsRead: 13_200,
      },
      plannedBusinessWrites: { implemented: false, rowsWritten: 10_000 },
      withinDailyLimits: true,
      overall: false,
    })
    expect(budget.scenarios.retryDouble).toMatchObject({
      requestMultiplier: 2,
      requests: 12_440,
      rowsRead: 1_744_040,
      rowsWritten: 20_520,
      authentication: { requests: 2_240, rowsWritten: 520 },
      plannedBusinessWrites: { rowsWritten: 20_000, retryMultiplierApplied: 2 },
      withinDailyLimits: true,
      overall: false,
    })
    expect(budget.cpu).toMatchObject({
      measuredMaxMs: 16,
      allMeasuredBelowLimit: false,
      aboveLimitRequests: 1,
    })
    expect(budget.overall).toBe(false)
    expect(budget.dailyReset).toEqual({ utc: '00:00', asiaSeoul: '09:00' })
    expect(budget.accountUsageIncluded).toBe(false)
    expect(budget.readyForProduction).toBe(false)
    expect(input).toEqual(original)
  })

  it('keeps the 10ms boundary blocking even while all daily request and D1 budgets fit', async () => {
    const previous = await baseline()
    for (const cpuMs of [9, 10, 16]) {
      const budget = calculateGoogleAuthBudget(measurement(cpuMs), previous)
      expect(budget.scenarios.normal.withinDailyLimits).toBe(true)
      expect(budget.overall).toBe(cpuMs < 10)
    }
  })

  it('uses maximum observations across phases and preserves conservative retry writes', async () => {
    const input = measurement(9)
    input.requests += 1
    input.http['warm:session'] = {
      requests: 1,
      statuses: { '200': 1 },
      queries: distribution(3),
      rowsRead: distribution(20),
      rowsWritten: distribution(0),
    }
    input.cpu.summary['warm:session'] = distribution(2)
    input.cpu.expected += 1
    input.cpu.matched += 1
    const budget = calculateGoogleAuthBudget(input, await baseline())
    expect(budget.observedCosts.session?.maxRowsRead).toBe(20)
    expect(budget.loginFlowCost.rowsRead).toBe(59)
    expect(budget.scenarios.normal.rowsRead).toBe(888_980)
    expect(budget.scenarios.retryDouble.rowsWritten).toBe(20_520)
  })

  it('blocks daily write or read excess independently of a CPU value below 10ms', async () => {
    const previous = await baseline()
    const writeHeavy = measurement(9)
    writeHeavy.http['cold:google-login']!.rowsWritten = distribution(3_000)
    expect(calculateGoogleAuthBudget(writeHeavy, previous).scenarios.normal.withinDailyLimits).toBe(
      true,
    )
    expect(
      calculateGoogleAuthBudget(writeHeavy, previous).scenarios.retryDouble.withinDailyLimits,
    ).toBe(false)
    expect(calculateGoogleAuthBudget(writeHeavy, previous).overall).toBe(false)
    const readHeavy = measurement(9)
    readHeavy.http['cold:session']!.rowsRead = distribution(5_000)
    expect(calculateGoogleAuthBudget(readHeavy, previous).scenarios.normal.withinDailyLimits).toBe(
      false,
    )
  })

  it('rejects missing paths, numeric measurements, CPU matches and conflicting versions', async () => {
    const previous = await baseline()
    const missingPath = measurement()
    delete missingPath.http['cold:challenge']
    const missingNumber = measurement()
    const firstGroup = missingNumber.http['cold:health']!
    const invalidGroup = { ...firstGroup, rowsRead: null }
    const missingCpu = measurement()
    missingCpu.cpu.matched -= 1
    const wrongVersion = measurement()
    wrongVersion.cpu.versions = ['22222222-2222-4222-8222-222222222222']
    const falseCpu = measurement()
    falseCpu.cpu.allWithinFreeCpu = true
    for (const input of [
      missingPath,
      { ...missingNumber, http: { ...missingNumber.http, 'cold:health': invalidGroup } },
      missingCpu,
      wrongVersion,
      falseCpu,
      { ...measurement(), measuredAt: '2026-02-30' },
    ])
      expect(() => calculateGoogleAuthBudget(input, previous)).toThrow()
  })

  it('rejects multiplication overflow and input distributions outside safe arithmetic', async () => {
    const previous = await baseline()
    for (const value of [
      Number.MAX_SAFE_INTEGER,
      Number.MAX_SAFE_INTEGER + 1,
      -1,
      Number.POSITIVE_INFINITY,
    ]) {
      const input = measurement()
      input.http['cold:google-login']!.rowsWritten = distribution(value)
      expect(() => calculateGoogleAuthBudget(input, previous)).toThrow()
    }
  })

  it('keeps baseline assumptions fixed and distinguishes planned writes from observed writes', async () => {
    const previous = await baseline()
    if (typeof previous !== 'object' || previous === null)
      throw new Error('기존 예산 객체가 필요합니다.')
    const invalid = {
      ...previous,
      plannedBusinessWrites: { implemented: true, rowsWrittenPerDay: 10_000 },
    }
    expect(() => calculateGoogleAuthBudget(measurement(), invalid)).toThrow()
    expect(() =>
      calculateGoogleAuthBudget(measurement(), { ...previous, measuredAt: '2026-10-06' }),
    ).toThrow()
  })

  it('records public relative sources for absolute CLI inputs and preserves the historical budget', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'bjj-budget-public-test-'))
    try {
      const scriptPath = fileURLToPath(
        new URL('./calculate-google-auth-budget.ts', import.meta.url),
      )
      const measurementPath = fileURLToPath(
        new URL('../docs/measurements/google-auth-2026-10-06.json', import.meta.url),
      )
      const baselinePath = fileURLToPath(
        new URL('../docs/measurements/free-budget-2026-10-05.json', import.meta.url),
      )
      const outputPath = join(directory, 'budget.json')
      const result = spawnSync(
        process.execPath,
        [scriptPath, measurementPath, baselinePath, outputPath],
        { encoding: 'utf8' },
      )
      expect(result.status).toBe(0)
      const output: unknown = JSON.parse(await readFile(outputPath, 'utf8'))
      expect(output).toMatchObject({
        measuredAt: '2026-10-06',
        inputs: [
          'docs/measurements/google-auth-2026-10-06.json',
          'docs/measurements/free-budget-2026-10-05.json',
        ],
        cpu: { expected: 53, matched: 51, measuredMaxMs: 16, completeCoverage: false },
        overall: false,
      })
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('keeps explicit external CLI inputs usable while redacting their paths and file names', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'bjj-budget-external-test-'))
    try {
      const scriptPath = fileURLToPath(
        new URL('./calculate-google-auth-budget.ts', import.meta.url),
      )
      const measurementPath = join(directory, `${PRIVATE_MARKER}-measurement.json`)
      const baselinePath = join(directory, `${PRIVATE_MARKER}-baseline.json`)
      const outputPath = join(directory, 'budget.json')
      await writeFile(
        measurementPath,
        JSON.stringify({ ...measurement(13), measuredAt: '2026-10-07' }),
      )
      await writeFile(baselinePath, JSON.stringify(await baseline()))
      const result = spawnSync(
        process.execPath,
        [scriptPath, measurementPath, baselinePath, outputPath],
        { encoding: 'utf8' },
      )
      expect(result.status).toBe(0)
      const outputText = await readFile(outputPath, 'utf8')
      const output: unknown = JSON.parse(outputText)
      expect(output).toMatchObject({
        measuredAt: '2026-10-07',
        inputs: ['external-measurement.json', 'external-baseline.json'],
        limitations: expect.arrayContaining([
          '공개 문서 밖 입력의 실제 경로와 파일 이름은 출처에서 생략합니다.',
        ]),
        cpu: { measuredMaxMs: 13, allMeasuredBelowLimit: false },
        overall: false,
      })
      for (const text of [outputText, result.stdout, result.stderr]) {
        expect(text).not.toContain(PRIVATE_MARKER)
        expect(text).not.toContain(directory)
      }
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('prints only a generic error when malformed JSON includes private input', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'bjj-budget-test-'))
    try {
      const inputPath = join(directory, 'invalid.json')
      const outputPath = join(directory, 'output.json')
      const baselinePath = fileURLToPath(
        new URL('../docs/measurements/free-budget-2026-10-05.json', import.meta.url),
      )
      await writeFile(inputPath, `{ ${PRIVATE_MARKER} `)
      for (const script of ['calculate-google-auth-budget.ts', 'verify-google-auth-evidence.ts']) {
        const scriptPath = fileURLToPath(new URL(`./${script}`, import.meta.url))
        const args =
          script === 'calculate-google-auth-budget.ts'
            ? [inputPath, baselinePath, outputPath]
            : [inputPath, baselinePath, baselinePath, baselinePath, VERSION, outputPath]
        const result = spawnSync(process.execPath, [scriptPath, ...args], { encoding: 'utf8' })
        expect(result.status).toBe(1)
        expect(result.stdout).toBe('')
        expect(result.stderr).not.toContain(PRIVATE_MARKER)
        expect(result.stderr).not.toContain(inputPath)
        expect(result.stderr).not.toContain('SyntaxError')
      }
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })
})
