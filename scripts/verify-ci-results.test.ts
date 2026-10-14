import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const scriptPath = fileURLToPath(new URL('./verify-ci-results.ts', import.meta.url))

describe('필수 CI 결과 집계', () => {
  it('전체 검증과 전체 E2E가 모두 성공해야 통과한다', () => {
    const result = runResults('success', 'success')
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('전체 검증과 E2E 통과')
  })

  it.each(['failure', 'cancelled', 'skipped', 'in_progress', undefined])(
    '전체 검증의 %s 상태를 성공으로 대체하지 않는다',
    (status) => {
      const result = runResults(status, 'success')
      expect(result.status).toBe(1)
      expect(result.stderr).toContain('필수 검증 미통과')
    },
  )

  it.each(['failure', 'cancelled', 'skipped', 'in_progress', undefined])(
    '전체 E2E의 %s 상태를 성공으로 대체하지 않는다',
    (status) => {
      const result = runResults('success', status)
      expect(result.status).toBe(1)
      expect(result.stderr).toContain('필수 검증 미통과')
    },
  )

  it('두 결과가 모두 누락되면 실패한다', () => {
    expect(runResults(undefined, undefined).status).toBe(1)
  })
})

function runResults(validation: string | undefined, e2e: string | undefined) {
  return spawnSync(process.execPath, [scriptPath], {
    encoding: 'utf8',
    env: { ...process.env, CI_VALIDATION_RESULT: validation, CI_E2E_RESULT: e2e },
  })
}
