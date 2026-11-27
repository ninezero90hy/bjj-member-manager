/** 전체 검증, E2E 집계와 두 shard가 모두 성공했는지 확인한다. */
function verifyCiResults() {
  const results = {
    validation: process.env.CI_VALIDATION_RESULT,
    e2e: process.env.CI_E2E_RESULT,
    'e2e (1/2)': process.env.CI_E2E_SHARD_1_RESULT,
    'e2e (2/2)': process.env.CI_E2E_SHARD_2_RESULT,
  }
  if (Object.values(results).some((result) => result !== 'success')) {
    const summary = Object.entries(results)
      .map(([job, result]) => `${job}=${result || 'missing'}`)
      .join(', ')
    console.error(`필수 검증 미통과: ${summary}`)
    process.exitCode = 1
    return
  }
  console.info('전체 검증과 E2E 두 shard 통과')
}

verifyCiResults()
