import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { summarizeGoogleAuthAttempt } from './remote/google-auth-evidence.ts'

/** 안전한 파일만 대조하며 JSON·파일 오류 원문은 출력하지 않는다. */
async function verifyGoogleAuthEvidence() {
  const usage =
    '사용법: node scripts/verify-google-auth-evidence.ts harness.json invocations.json roots.json traces.json VERSION output.json [--require-cache-lifecycle]'
  const suppliedArguments = process.argv.slice(2)
  const requireCacheLifecycle = suppliedArguments.at(-1) === '--require-cache-lifecycle'
  const argumentsWithoutFlag = requireCacheLifecycle
    ? suppliedArguments.slice(0, -1)
    : suppliedArguments
  assert(argumentsWithoutFlag.length === 6, usage)
  const [harnessPath, invocationsPath, rootsPath, tracesPath, version, outputPath] =
    argumentsWithoutFlag
  assert(harnessPath && invocationsPath && rootsPath && tracesPath && version && outputPath, usage)
  const inputs: unknown[] = await Promise.all(
    [harnessPath, invocationsPath, rootsPath, tracesPath].map(async (path) =>
      JSON.parse(await readFile(path, 'utf8')),
    ),
  )
  const summary = summarizeGoogleAuthAttempt(inputs[0], inputs[1], inputs[2], inputs[3], version)
  await writeFile(outputPath, `${JSON.stringify(summary, null, 2)}\n`, 'utf8')
  console.log(
    JSON.stringify(
      {
        requests: summary.requests,
        successfulLogins: summary.successfulLogins,
        failedLogins: summary.failedLogins,
        cpuMatched: summary.cpu.matched,
        allBelowFreeCpu: summary.cpu.allWithinFreeCpu,
        keyFetch: summary.googleKeyFetch.classifications,
        keyCache: {
          conditions: summary.googleKeyCache.conditions,
          lifecycleConfirmed: summary.googleKeyCache.lifecycleConfirmed,
          metadataComplete: summary.googleKeyCache.metadataCoverage.completeCoverage,
        },
        consumption: summary.consumption,
      },
      null,
      2,
    ),
  )
  if (!summary.cpu.completeCoverage || !summary.googleKeyFetch.completeCoverage) {
    console.error('미완료 계측 회차를 저장했습니다. 누락 CPU·로그인 trace를 추가 확인해주세요.')
    process.exitCode = 1
    return
  }
  if (
    requireCacheLifecycle &&
    (!summary.googleKeyCache.metadataCoverage.completeCoverage ||
      !summary.googleKeyCache.lifecycleConfirmed)
  ) {
    console.error(
      '미완료 캐시 계측 회차를 저장했습니다. 같은 캐시의 초기·반복·TTL 갱신 증거가 필요합니다.',
    )
    process.exitCode = 1
  }
}

try {
  await verifyGoogleAuthEvidence()
} catch {
  console.error('Google 인증 계측 파일의 형식과 전체 증거 대조를 확인해주세요.')
  process.exitCode = 1
}
