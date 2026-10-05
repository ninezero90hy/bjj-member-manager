import type { D1Meta } from '@cloudflare/workers-types'

type AuthQueryMetadata = Pick<D1Meta, 'rows_read' | 'rows_written' | 'duration'>
type AuthQueryResult = { success: boolean; meta?: AuthQueryMetadata }

export type AuthQueryObserver = (metrics: AuthQueryMetadata) => void

/** 요청마다 새 누산기를 만들며 SQL·입력·계정 정보 없이 D1 사용량만 합산한다. */
export function createAuthQueryMetrics() {
  const totals = { queries: 0, rowsRead: 0, rowsWritten: 0, sqlDurationMs: 0 }
  const observe: AuthQueryObserver = (metrics) => {
    totals.queries += 1
    totals.rowsRead += metrics.rows_read
    totals.rowsWritten += metrics.rows_written
    totals.sqlDurationMs += metrics.duration
  }
  return { observe, totals }
}

/** 모든 statement의 성공 메타를 확인한 뒤 전달하며 불완전한 batch는 측정 실패로 처리한다. */
export function observeAuthQueryResults(
  results: readonly AuthQueryResult[],
  observe?: AuthQueryObserver,
): void {
  if (!observe) return
  const measurements = results.map((result) => {
    if (result.success !== true || !result.meta)
      throw new Error('D1 쿼리 측정 결과가 완전하지 않습니다.')
    return {
      rows_read: result.meta.rows_read,
      rows_written: result.meta.rows_written,
      duration: result.meta.duration,
    }
  })
  for (const measurement of measurements) observe(measurement)
}
