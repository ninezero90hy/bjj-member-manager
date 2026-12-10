import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { githubRequest, inspectEvent, repositoryFromName } from './review-evidence/events.ts'
import { trustedPublisher } from './review-evidence/trust.ts'
import { runEvidenceCheck } from './review-evidence/github.ts'

/** 로컬은 GET만 사용하며 게시 모드는 workflow·checkout SHA와 bootstrap 대상을 대조한다. */
export async function verifyReviewEvidence(arguments_: string[], environment: NodeJS.ProcessEnv) {
  const request = githubRequest(environment.GITHUB_TOKEN ?? '')
  const repository = repositoryFromName(environment.GITHUB_REPOSITORY ?? '')
  if (arguments_.length === 2 && arguments_[0] === '--pr') {
    const number = Number(arguments_[1])
    const result = await runEvidenceCheck((path) => request(path), repository, number)
    return [{ number, ...result }]
  }
  if (arguments_.length !== 1 || arguments_[0] !== '--event')
    throw new Error('사용법: --pr <번호> (읽기 전용) 또는 --event (신뢰 워크플로)')
  if (environment.GITHUB_ACTIONS !== 'true' || !environment.GITHUB_EVENT_PATH)
    throw new Error('워크플로 이벤트 필요')
  const eventName = environment.GITHUB_EVENT_NAME ?? ''
  const payload: unknown = JSON.parse(await readFile(environment.GITHUB_EVENT_PATH, 'utf8'))
  const trusted = await trustedPublisher(request, repository, environment, payload)
  if (trusted.number !== undefined)
    return [
      {
        number: trusted.number,
        ...(await runEvidenceCheck(
          request,
          repository,
          trusted.number,
          true,
          trusted.beforePublish,
        )),
      },
    ]
  return inspectEvent(request, repository, eventName, payload, true)
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const results = await verifyReviewEvidence(process.argv.slice(2), process.env)
    for (const result of results)
      console.log(`PR #${result.number}: ${result.success ? 'PASS' : 'FAIL'} — ${result.summary}`)
    if (results.some((result) => !result.success)) process.exitCode = 1
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'review-evidence 실행 실패')
    process.exitCode = 1
  }
}
