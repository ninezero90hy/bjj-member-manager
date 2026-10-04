import { Octokit, RequestError } from 'octokit'

const GITHUB_REQUEST_TIMEOUT_MS = 30_000
const GITHUB_REQUEST_RETRIES = 2
const MAX_JSON_BYTES = 4 * 1024 * 1024
const COMMIT_SHA_PATTERN = /^[a-f0-9]{40}$/

type GitHubSnapshotConfig = { repository: string; ref: string; token: string | undefined }

function repositoryCoordinates(repository: string) {
  const sshCoordinates = /^git@github\.com:(.+)\.git$/.exec(repository)
  const coordinates = sshCoordinates?.[1] ?? repository
  const match = /^([A-Za-z0-9][A-Za-z0-9_.-]*)\/([A-Za-z0-9][A-Za-z0-9_.-]*)$/.exec(coordinates)
  if (!match) throw new Error('DATABASE_REPOSITORY에 GitHub owner/repo를 지정해주세요.')
  return { owner: match[1], repo: match[2] }
}

/** API 오류에서 자격 증명과 응답 본문을 제거하고 서버용 진단만 남긴다. */
async function githubRead<Value>(request: (signal: AbortSignal) => Promise<Value>): Promise<Value> {
  const controller = new AbortController()
  // 기본 AbortError는 SDK의 일시적 서버 오류 재시도 대상이 아니다.
  const deadline = setTimeout(() => controller.abort(), GITHUB_REQUEST_TIMEOUT_MS)
  try {
    return await request(controller.signal)
  } catch (error) {
    if (error instanceof RequestError)
      throw new Error(
        `GitHub 조회에 실패했습니다 (HTTP ${error.status}). 저장소·토큰·ref를 확인해주세요.`,
      )
    throw new Error('GitHub 조회에 실패했습니다. 네트워크 연결과 요청 제한 시간을 확인해주세요.')
  } finally {
    clearTimeout(deadline)
  }
}

function jsonText(content: unknown): string {
  if (typeof content === 'string') {
    if (Buffer.byteLength(content, 'utf8') > MAX_JSON_BYTES)
      throw new Error('GitHub JSON 파일은 4 MiB 이하여야 합니다.')
    return content
  }
  if (content instanceof ArrayBuffer) {
    if (content.byteLength > MAX_JSON_BYTES)
      throw new Error('GitHub JSON 파일은 4 MiB 이하여야 합니다.')
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(content)
    } catch {
      throw new Error('GitHub JSON 파일의 UTF-8 인코딩을 확인해주세요.')
    }
  }
  throw new Error('GitHub에서 JSON 파일 원문을 받지 못했습니다.')
}

/** ref를 한 커밋으로 고정한 뒤 해당 커밋의 JSON만 읽는 서버 전용 경계다. */
export async function openGitHubSnapshot({ repository, ref, token }: GitHubSnapshotConfig) {
  const coordinates = repositoryCoordinates(repository)
  if (!/^[A-Za-z0-9][A-Za-z0-9_./-]*$/.test(ref))
    throw new Error('DATABASE_REF에 유효한 브랜치·태그·커밋을 지정해주세요.')
  if (!token?.trim()) throw new Error('서버 전용 DATABASE_GITHUB_TOKEN을 설정해주세요.')

  const github = new Octokit({
    auth: token.trim(),
    userAgent: 'bjj-member-manager',
    retry: {
      retries: GITHUB_REQUEST_RETRIES,
      doNotRetry: [400, 401, 403, 404, 410, 422, 429, 451],
    },
    throttle: { onRateLimit: () => false, onSecondaryRateLimit: () => false },
  })
  const response = await githubRead((signal) =>
    github.rest.repos.getCommit({
      ...coordinates,
      ref,
      request: { signal },
    }),
  )
  const commit = response.data.sha
  if (typeof commit !== 'string' || !COMMIT_SHA_PATTERN.test(commit))
    throw new Error('GitHub 커밋 정보를 확인해주세요.')

  return {
    commit,
    async read(path: string): Promise<string> {
      const response = await githubRead((signal) =>
        github.rest.repos.getContent({
          ...coordinates,
          path,
          ref: commit,
          mediaType: { format: 'raw' },
          request: { signal },
        }),
      )
      return jsonText(response.data)
    },
  }
}
