import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import { calculateFreeBudget } from './calculate-free-budget.ts'
import { isRecord } from './remote/measurements.ts'

async function previewMeasurement(): Promise<unknown> {
  return JSON.parse(
    await readFile(
      new URL('../docs/measurements/preview-2026-10-05.json', import.meta.url),
      'utf8',
    ),
  )
}

describe('synthetic preview free budget', () => {
  it('reproduces normal and doubled retry budgets without treating write assumptions as measurements', async () => {
    const measurement = await previewMeasurement()
    const original = structuredClone(measurement)
    const budget = calculateFreeBudget(measurement)

    expect(budget.measuredQueryCosts).toEqual({
      kioskRowsReadPerRequest: 58,
      administrationRowsReadPerRequest: 558,
      observedRowsWritten: 0,
    })
    expect(budget.scenarios.normal).toEqual({
      requestMultiplier: 1,
      kioskRequests: 4000,
      administrationRequests: 1100,
      requests: 5100,
      rowsRead: 845800,
      requestsPercentOfFreeLimit: 5.1,
      rowsReadPercentOfFreeLimit: 16.916,
      withinDailyReadAndRequestLimits: true,
    })
    expect(budget.scenarios.retryDouble).toEqual({
      requestMultiplier: 2,
      kioskRequests: 8000,
      administrationRequests: 2200,
      requests: 10200,
      rowsRead: 1691600,
      requestsPercentOfFreeLimit: 10.2,
      rowsReadPercentOfFreeLimit: 33.832,
      withinDailyReadAndRequestLimits: true,
    })
    expect(budget.plannedBusinessWrites).toEqual({
      implemented: false,
      rowsWrittenPerDay: 10000,
      rowsWrittenPercentOfFreeLimit: 10,
      withinDailyWriteLimit: true,
      retryOverheadMeasured: false,
    })
    expect(budget.oneTimeSeedConsumption).toEqual({
      rowsRead: 17012,
      rowsWritten: 11673,
      includedInDailyScenarios: false,
    })
    expect(budget.storage).toEqual({
      measuredBytes: 1753088,
      budgetBytes: 500000000,
      percentOfBudget: 0.350618,
      withinBudget: true,
    })
    expect(budget.cpu).toEqual({
      measuredMaxMs: 12,
      freeLimitMs: 10,
      aboveLimitRequests: 2,
      atLimitRequests: 1,
      allMeasuredBelowLimit: false,
    })
    expect(budget.accountUsageIncluded).toBe(false)
    expect(budget.readyForProduction).toBe(false)
    expect(measurement).toEqual(original)
  })

  it('rejects incomplete, invalid, or uncorrelated measurements instead of replacing missing consumption with zero', async () => {
    const original = await previewMeasurement()
    expect(isRecord(original)).toBe(true)
    if (!isRecord(original)) throw new Error('측정 입력 객체가 필요합니다.')

    for (const invalidBytes of [-1, 1.5, '1753088', Number.POSITIVE_INFINITY]) {
      expect(() => calculateFreeBudget({ ...original, databaseBytes: invalidBytes })).toThrow()
    }
    expect(() => calculateFreeBudget({ ...original, requests: 281 })).toThrow()
    expect(() => calculateFreeBudget({ ...original, http: {} })).toThrow()
    expect(() => calculateFreeBudget({ ...original, httpFailures: 1 })).toThrow()
    expect(() => calculateFreeBudget({ ...original, cpuAbove10Ms: 0 })).toThrow()
    if (!isRecord(original.cpu)) throw new Error('CPU 측정 객체가 필요합니다.')
    const cpu = original.cpu
    expect(() => calculateFreeBudget({ ...original, cpu: { ...cpu, matched: 279 } })).toThrow()
    expect(() =>
      calculateFreeBudget({
        ...original,
        cpu: { ...cpu, versions: ['another-deployment'] },
      }),
    ).toThrow()
    if (!isRecord(original.http)) throw new Error('HTTP 측정 객체가 필요합니다.')
    const http = original.http
    if (!isRecord(http['baseline:kiosk'])) throw new Error('키오스크 측정 객체가 필요합니다.')
    const kiosk = http['baseline:kiosk']
    expect(() =>
      calculateFreeBudget({
        ...original,
        http: { ...http, 'baseline:kiosk': { ...kiosk, rowsWritten: 1 } },
      }),
    ).toThrow()
    expect(() =>
      calculateFreeBudget({
        ...original,
        http: {
          ...http,
          'baseline:kiosk': {
            ...kiosk,
            rowsRead: { count: 20, min: 58, median: 58, p95: 58, max: -1, total: 1160 },
          },
        },
      }),
    ).toThrow()
  })
})
