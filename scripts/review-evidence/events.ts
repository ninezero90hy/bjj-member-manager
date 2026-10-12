import { githubPages, repositoryPath, repositoryFromName, runEvidenceCheck } from './github.ts'
import type { GithubRequest } from './github.ts'
import { objectValue } from './contracts.ts'
import type { EvidenceRepository } from './contracts.ts'

const GITHUB_REQUEST_TIMEOUT_MS = 15000
const MAX_GITHUB_RESPONSE_BYTES = 4 * 1024 * 1024

/** 모든 관련 이벤트에서 열린 PR 전체를 확인해 concurrency의 대기 이벤트 합쳐짐에도 변경을 놓치지 않는다. */
export async function eventPullNumbers(
  request: GithubRequest,
  repository: EvidenceRepository,
  eventName: string,
  payload: unknown,
): Promise<number[]> {
  const event = objectValue(payload)
  if (eventName === 'pull_request_target') {
    const pull = objectValue(event.pull_request)
    if (typeof pull.number !== 'number' || !Number.isSafeInteger(pull.number) || pull.number <= 0)
      throw new Error('PR 이벤트 번호 누락')
  }
  if (!['pull_request_target', 'issue_comment', 'issues', 'workflow_dispatch'].includes(eventName))
    throw new Error('지원하지 않는 증거 이벤트')
  const pulls = await githubPages(
    request,
    `${repositoryPath(repository)}/pulls?state=open&base=main`,
  )
  return pulls.map((entry) => {
    const pull = objectValue(entry)
    if (typeof pull.number !== 'number' || !Number.isSafeInteger(pull.number) || pull.number <= 0)
      throw new Error('PR 목록 번호 오류')
    return pull.number
  })
}

/** API 호출은 GitHub 고정 출처·요청 시간·응답 크기를 제한하며 토큰은 로그로 출력하지 않는다. */
export function githubRequest(token: string): GithubRequest {
  if (!token) throw new Error('GitHub 읽기/검사 결과 권한 토큰 필요')
  return async (path, method = 'GET', body) => {
    if (!path.startsWith('/repos/') || /[\r\n#]/.test(path)) throw new Error('API 경로 오류')
    const response = await fetch(`https://api.github.com${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/vnd.github+json',
        'content-type': 'application/json',
        'X-GitHub-Api-Version': '2022-11-28',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(GITHUB_REQUEST_TIMEOUT_MS),
    })
    if (!response.ok) throw new Error(`GitHub API ${response.status}: 원문/결과 접근 실패`)
    const text = await response.text()
    if (Buffer.byteLength(text) > MAX_GITHUB_RESPONSE_BYTES)
      throw new Error('GitHub 응답 크기 상한 초과')
    const value: unknown = JSON.parse(text)
    return value
  }
}

/** 실제 워크플로와 읽기 전용 CLI는 동일 검사 계약을 사용하고 실패를 성공으로 삼키지 않는다. */
export async function inspectEvent(
  request: GithubRequest,
  repository: EvidenceRepository,
  eventName: string,
  payload: unknown,
  publish: boolean,
) {
  const numbers = await eventPullNumbers(request, repository, eventName, payload)
  const results: { number: number; success: boolean; summary: string }[] = []
  for (const number of numbers) {
    try {
      results.push({ number, ...(await runEvidenceCheck(request, repository, number, publish)) })
    } catch (error) {
      results.push({
        number,
        success: false,
        summary: error instanceof Error ? error.message : 'GitHub 검사 실행 실패',
      })
    }
  }
  return results
}
export { repositoryFromName }
