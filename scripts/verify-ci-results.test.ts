import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const scriptPath = fileURLToPath(new URL('./verify-ci-results.ts', import.meta.url))
const successfulResults = {
  CI_VALIDATION_RESULT: 'success',
  CI_E2E_RESULT: 'success',
  CI_E2E_SHARD_1_RESULT: 'success',
  CI_E2E_SHARD_2_RESULT: 'success',
}

describe('필수 CI 결과 집계', () => {
  it('전체 검증, E2E 집계와 두 shard가 모두 성공해야 통과한다', () => {
    const result = runResults(successfulResults)
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('전체 검증과 E2E 두 shard 통과')
  })

  describe.each([
    ['CI_VALIDATION_RESULT', 'validation'],
    ['CI_E2E_RESULT', 'e2e'],
    ['CI_E2E_SHARD_1_RESULT', 'e2e (1/2)'],
    ['CI_E2E_SHARD_2_RESULT', 'e2e (2/2)'],
  ])('%s', (key, label) => {
    it.each(['failure', 'cancelled', 'skipped', 'in_progress', '', undefined])(
      '%s 상태를 성공으로 대체하지 않는다',
      (status) => {
        const result = runResults({ ...successfulResults, [key]: status })
        expect(result.status).toBe(1)
        expect(result.stderr).toContain(`${label}=${status || 'missing'}`)
      },
    )
  })

  it('모든 결과가 누락되면 실패한다', () => {
    expect(runResults({}).status).toBe(1)
  })
})

function runResults(results: Record<string, string | undefined>) {
  return spawnSync(process.execPath, [scriptPath], {
    encoding: 'utf8',
    env: results,
  })
}
