import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { distribution, isRecord } from './remote/measurements.ts'

const reportPath = process.argv[2] ?? '.wrangler/remote/preview-http.json'
const logsPath = process.argv[3] ?? '.wrangler/remote/preview-invocations.json'
const outputPath = process.argv[4] ?? '.wrangler/remote/preview-cpu.json'
const report: unknown = JSON.parse(await readFile(reportPath, 'utf8'))
const logs: unknown = JSON.parse(await readFile(logsPath, 'utf8'))
assert(isRecord(report) && Array.isArray(report.observations) && report.status === 'passed')
assert(Array.isArray(logs))
const correlated = report.observations.map((observation: unknown) => {
  assert(isRecord(observation))
  assert(typeof observation.rayId === 'string' && typeof observation.path === 'string')
  const matches = logs.filter(
    (entry: unknown) => isRecord(entry) && entry.rayId === observation.rayId,
  )
  assert.equal(
    matches.length,
    1,
    `CF-Ray당 invocation 로그가 정확히 한 건이어야 합니다: ${observation.rayId}`,
  )
  const invocation: unknown = matches[0]
  assert(isRecord(invocation))
  assert.equal(invocation.path, observation.path)
  assert.equal(invocation.method, observation.method)
  assert.equal(invocation.status, observation.status)
  assert.equal(invocation.outcome, 'ok')
  assert(typeof invocation.cpuMs === 'number' && Number.isFinite(invocation.cpuMs))
  assert(invocation.cpuMs >= 0)
  assert(typeof invocation.version === 'string' && invocation.version.length > 0)
  return {
    phase: observation.phase,
    kind: observation.kind,
    rayId: observation.rayId,
    cpuMs: invocation.cpuMs,
    version: invocation.version,
  }
})
const versions = [...new Set(correlated.map((entry) => entry.version))]
assert.equal(versions.length, 1, '측정 중 배포 버전이 바뀌었습니다.')
assert.equal(versions[0], report.expectedVersion, '실제 배포 버전과 로그가 일치하지 않습니다.')
const groups = [...new Set(correlated.map((entry) => `${entry.phase}:${entry.kind}`))]
const summary = Object.fromEntries(
  groups.map((group) => [
    group,
    distribution(
      correlated
        .filter((entry) => `${entry.phase}:${entry.kind}` === group)
        .map((entry) => entry.cpuMs),
    ),
  ]),
)
await writeFile(
  outputPath,
  `${JSON.stringify(
    {
      source: 'Cloudflare invocation logs; integer milliseconds',
      correlation: 'exact CF-Ray + method + path + status + single deployment version',
      expected: report.observations.length,
      matched: correlated.length,
      versions,
      summary,
      allWithinFreeCpu: correlated.every((entry) => entry.cpuMs < 10),
      limitations: [
        '0ms is rounded display, not zero CPU',
        'No authentication or business writes measured',
      ],
    },
    null,
    2,
  )}\n`,
)
console.log(JSON.stringify({ matched: correlated.length, versions, summary }, null, 2))
