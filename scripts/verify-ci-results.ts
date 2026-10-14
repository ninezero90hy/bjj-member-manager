/** 전체 검증과 E2E 중 실패·취소·skip·누락이 있으면 필수 CI를 실패시킨다. */
function verifyCiResults() {
  const validation = process.env.CI_VALIDATION_RESULT
  const e2e = process.env.CI_E2E_RESULT
  if (validation !== 'success' || e2e !== 'success') {
    console.error(
      `필수 검증 미통과: validation=${validation ?? 'missing'}, e2e=${e2e ?? 'missing'}`,
    )
    process.exitCode = 1
    return
  }
  console.info('전체 검증과 E2E 통과')
}

verifyCiResults()
