import type { D1Result } from '@cloudflare/workers-types'
import { describe, expect, it, vi } from 'vitest'
import { createAuthQueryMetrics, observeAuthQueryResults } from './query-metrics.ts'

function queryResult(
  rowsRead: number,
  rowsWritten: number,
  duration: number,
): D1Result<{ email: string }> {
  return {
    success: true,
    results: [{ email: 'private-result@example.invalid' }],
    meta: {
      rows_read: rowsRead,
      rows_written: rowsWritten,
      duration,
      size_after: 4096,
      last_row_id: 9,
      changed_db: rowsWritten > 0,
      changes: rowsWritten,
      served_by_region: 'fixture-region',
    },
  }
}

describe('요청별 인증 D1 메타데이터 계측', () => {
  it('batch의 각 statement를 한 쿼리로 합산하며 결과 행 수와 소비 행 수를 구분한다', () => {
    const measurements = createAuthQueryMetrics()
    observeAuthQueryResults(
      [queryResult(12, 3, 0.25), queryResult(4, 0, 0.5)],
      measurements.observe,
    )
    expect(measurements.totals).toEqual({
      queries: 2,
      rowsRead: 16,
      rowsWritten: 3,
      sqlDurationMs: 0.75,
    })
  })

  it('관찰자에게 사용량 세 필드만 전달하고 계정 응답·지역·내부 결과를 넘기지 않는다', () => {
    const observe = vi.fn()
    observeAuthQueryResults([queryResult(8, 2, 0.75)], observe)
    expect(observe).toHaveBeenCalledExactlyOnceWith({
      rows_read: 8,
      rows_written: 2,
      duration: 0.75,
    })
    expect(JSON.stringify(observe.mock.calls)).not.toContain('private-result')
    expect(JSON.stringify(observe.mock.calls)).not.toContain('fixture-region')
  })

  it('서로 다른 요청의 누산기는 동시에 사용해도 값을 공유하지 않는다', async () => {
    const first = createAuthQueryMetrics()
    const second = createAuthQueryMetrics()
    await Promise.all([
      Promise.resolve().then(() => observeAuthQueryResults([queryResult(3, 0, 1)], first.observe)),
      Promise.resolve().then(() => observeAuthQueryResults([queryResult(7, 1, 2)], second.observe)),
    ])
    expect(first.totals).toEqual({ queries: 1, rowsRead: 3, rowsWritten: 0, sqlDurationMs: 1 })
    expect(second.totals).toEqual({ queries: 1, rowsRead: 7, rowsWritten: 1, sqlDurationMs: 2 })
  })

  it('관찰자는 선택 사항이고 응답 없는 실패를 성공 쿼리로 추정하지 않는다', () => {
    const measurements = createAuthQueryMetrics()
    observeAuthQueryResults([queryResult(7, 1, 2)])
    observeAuthQueryResults([], measurements.observe)
    expect(measurements.totals).toEqual({
      queries: 0,
      rowsRead: 0,
      rowsWritten: 0,
      sqlDurationMs: 0,
    })
  })

  it('batch에 실패 결과가 있으면 일부 성공 합계를 반환하지 않고 측정 전체를 실패시킨다', () => {
    const measurements = createAuthQueryMetrics()
    expect(() =>
      observeAuthQueryResults([queryResult(7, 1, 2), { success: false }], measurements.observe),
    ).toThrow('측정 결과가 완전하지 않습니다')
    expect(measurements.totals).toEqual({
      queries: 0,
      rowsRead: 0,
      rowsWritten: 0,
      sqlDurationMs: 0,
    })
  })

  it('성공 응답에도 메타가 없으면 측정 실패로 처리하고 관찰자가 없으면 기존 동작을 유지한다', () => {
    const observe = vi.fn()
    expect(() => observeAuthQueryResults([{ success: true }], observe)).toThrow(
      '측정 결과가 완전하지 않습니다',
    )
    expect(observe).not.toHaveBeenCalled()
    expect(() => observeAuthQueryResults([{ success: false }])).not.toThrow()
    expect(() => observeAuthQueryResults([{ success: true }])).not.toThrow()
  })
})
