import assert from 'node:assert/strict'

export type QueryMeasurement = {
  phase: string
  kind: string
  method: string
  path: string
  status: number
  rayId: string
  roundTripMs: number
  queries: number
  rowsRead: number
  rowsWritten: number
  sqlMs: number
}

/** 외부 보고서의 객체 필드를 타입 단언 없이 검사한다. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** 자격 증명·하위 경로 없는 별도 개발 workers.dev 주소만 측정 대상으로 허용한다. */
export function developmentWorkerUrl(value: string | undefined): URL {
  assert(value, 'REMOTE_WORKER_URL에 별도 개발 Worker 주소를 설정해주세요.')
  const url = new URL(value)
  assert(url.protocol === 'https:' && url.hostname.endsWith('.workers.dev'))
  assert(url.hostname.startsWith('bjj-member-manager-development-'))
  assert(url.href === `${url.origin}/` && !url.username && !url.password && !url.port)
  return url
}

/** CPU·HTTP·SQL처럼 서로 다른 지표를 각각 요약할 때 사용한다. */
export function distribution(samples: number[]) {
  assert(samples.length > 0 && samples.every((sample) => Number.isFinite(sample) && sample >= 0))
  const sorted = [...samples].sort((left, right) => left - right)
  return {
    count: sorted.length,
    min: sorted[0],
    median: sorted[Math.floor(sorted.length / 2)],
    p95: sorted[Math.ceil(sorted.length * 0.95) - 1],
    max: sorted[sorted.length - 1],
    total: sorted.reduce((sum, sample) => sum + sample, 0),
  }
}

/** 누락된 계측 헤더를 0으로 바꾸지 않고 실패시킨다. */
export function measurementHeader(response: Response, name: string): number {
  const text = response.headers.get(`X-Bjj-D1-${name}`)
  assert(text !== null && text.trim() !== '', `D1 계측 헤더 누락: ${name}`)
  const value = Number(text)
  assert(Number.isFinite(value) && value >= 0, `D1 계측 값 오류: ${name}`)
  if (name !== 'Sql-Ms')
    assert(Number.isSafeInteger(value), `D1 행·쿼리 수는 정수여야 합니다: ${name}`)
  return value
}
