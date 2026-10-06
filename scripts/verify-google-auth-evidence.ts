import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import {
  summarizeGoogleAuthAttempt,
  summarizeGoogleAuthCollection,
} from './remote/google-auth-evidence.ts'
import { summarizeGoogleAuthD1Evidence } from './remote/google-auth-d1-evidence.ts'

function collectionOptions(argumentsAfterFiles: string[]) {
  let requireCacheLifecycle = false
  let tailInvocationsPath: string | undefined
  let d1SpansPath: string | undefined
  for (let index = 0; index < argumentsAfterFiles.length; index += 1) {
    const option = argumentsAfterFiles[index]
    if (option === '--require-cache-lifecycle') {
      assert(!requireCacheLifecycle, '캐시 검증 옵션이 중복됐습니다.')
      requireCacheLifecycle = true
      continue
    }
    if (option === '--tail-invocations') {
      const path = argumentsAfterFiles[index + 1]
      assert(
        !tailInvocationsPath && path && !path.startsWith('--'),
        'live tail 파일을 지정해주세요.',
      )
      tailInvocationsPath = path
      index += 1
      continue
    }
    if (option === '--d1-spans') {
      const path = argumentsAfterFiles[index + 1]
      assert(!d1SpansPath && path && !path.startsWith('--'), 'D1 span 파일을 지정해주세요.')
      d1SpansPath = path
      index += 1
      continue
    }
    assert(false, '지원하지 않는 증거 수집 옵션입니다.')
  }
  return { requireCacheLifecycle, tailInvocationsPath, d1SpansPath }
}

/** 안전한 파일만 대조하며 JSON·파일 오류 원문은 출력하지 않는다. */
async function verifyGoogleAuthEvidence() {
  const usage =
    '사용법: node scripts/verify-google-auth-evidence.ts harness.json invocations.json roots.json traces.json VERSION output.json [--require-cache-lifecycle] [--tail-invocations tail.json] [--d1-spans spans.json]'
  const suppliedArguments = process.argv.slice(2)
  assert(suppliedArguments.length >= 6, usage)
  const [harnessPath, invocationsPath, rootsPath, tracesPath, version, outputPath] =
    suppliedArguments.slice(0, 6)
  const { requireCacheLifecycle, tailInvocationsPath, d1SpansPath } = collectionOptions(
    suppliedArguments.slice(6),
  )
  assert(harnessPath && invocationsPath && rootsPath && tracesPath && version && outputPath, usage)
  const inputPaths = [harnessPath, invocationsPath, rootsPath, tracesPath]
  if (tailInvocationsPath) inputPaths.push(tailInvocationsPath)
  const d1InputIndex = inputPaths.length
  if (d1SpansPath) inputPaths.push(d1SpansPath)
  const inputs: unknown[] = await Promise.all(
    inputPaths.map(async (path) => JSON.parse(await readFile(path, 'utf8'))),
  )
  const authentication = tailInvocationsPath
    ? summarizeGoogleAuthCollection(inputs[0], inputs[1], inputs[2], inputs[3], version, inputs[4])
    : summarizeGoogleAuthAttempt(inputs[0], inputs[1], inputs[2], inputs[3], version)
  const d1SpanCorroboration = d1SpansPath
    ? summarizeGoogleAuthD1Evidence(inputs[0], inputs[2], inputs[d1InputIndex], version)
    : undefined
  const summary = {
    ...authentication,
    ...(d1SpanCorroboration ? { d1SpanCorroboration } : {}),
  }
  await writeFile(outputPath, `${JSON.stringify(summary, null, 2)}\n`, 'utf8')
  console.log(
    JSON.stringify(
      {
        requests: summary.requests,
        successfulLogins: summary.successfulLogins,
        failedLogins: summary.failedLogins,
        cpuMatched: summary.cpu.matched,
        cpuSource: summary.cpu.source,
        allBelowFreeCpu: summary.cpu.allWithinFreeCpu,
        keyFetch: summary.googleKeyFetch.classifications,
        keyCache: {
          conditions: summary.googleKeyCache.conditions,
          lifecycleConfirmed: summary.googleKeyCache.lifecycleConfirmed,
          metadataComplete: summary.googleKeyCache.metadataCoverage.completeCoverage,
        },
        consumption: summary.consumption,
        ...(d1SpanCorroboration
          ? {
              d1SpanCorroboration: {
                expected: d1SpanCorroboration.expected,
                matched: d1SpanCorroboration.matched,
                completeCoverage: d1SpanCorroboration.completeCoverage,
                unattributedSpans: d1SpanCorroboration.unattributedD1Spans.length,
              },
            }
          : {}),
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
  if (d1SpanCorroboration && !d1SpanCorroboration.completeCoverage) {
    console.error('미완료 D1 대조 회차를 저장했습니다. HTTP별 독립 D1 span을 추가 확인해주세요.')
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
