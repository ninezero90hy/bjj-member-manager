import { createHash } from 'node:crypto'
import {
  objectValue,
  meaningfulText,
  parseEvidence,
  verifyReport,
  verifySmallChange,
  isSmallNoticeFile,
} from './contracts.ts'
import type { EvidenceFile, EvidenceRepository } from './contracts.ts'

export type GithubRequest = (
  path: string,
  method?: 'GET' | 'POST' | 'PATCH',
  body?: unknown,
) => Promise<unknown>
export type PullSnapshot = {
  number: number
  headSha: string
  baseSha: string
  body: string
  changedFiles: number
  state: string
}
const MAX_PAGES = 20
const MAX_BODY_BYTES = 1024 * 1024
const SHA = /^[a-f0-9]{40}$/

function integer(value: unknown) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
    throw new Error('잘못된 GitHub 숫자 필드')
  return value
}
/** 모든 GitHub 요청은 고정 저장소 API 아래에서만 만들고 링크의 외부 주소로 토큰을 보내지 않는다. */
export function repositoryPath(repository: EvidenceRepository) {
  if (![repository.owner, repository.name].every((part) => /^[A-Za-z0-9_.-]+$/.test(part)))
    throw new Error('잘못된 저장소')
  return `/repos/${repository.owner}/${repository.name}`
}
/** 신뢰된 환경의 owner/repository 값을 고정 API 경로로 사용할 수 있는 형태로 확인한다. */
export function repositoryFromName(name: string): EvidenceRepository {
  const parts = name.split('/')
  if (parts.length !== 2) throw new Error('owner/repository 필요')
  const repository = { owner: parts[0], name: parts[1] }
  repositoryPath(repository)
  return repository
}
/** 페이지 전체를 읽으며 상한·API 실패·잘린 목록은 빈 성공으로 대체하지 않는다. */
export async function githubPages(request: GithubRequest, path: string): Promise<unknown[]> {
  const entries: unknown[] = []
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const separator = path.includes('?') ? '&' : '?'
    const result = await request(`${path}${separator}per_page=100&page=${page}`)
    if (!Array.isArray(result)) throw new Error('GitHub 목록 응답 오류')
    entries.push(...result)
    if (result.length < 100) return entries
  }
  throw new Error('GitHub 페이지 상한 초과: 검증 불완전')
}
/** 최신 PR HEAD·비교 기준·본문·변경 수를 조회해 이벤트의 오래된 정보를 대체한다. */
export async function readPull(
  request: GithubRequest,
  repository: EvidenceRepository,
  number: number,
): Promise<PullSnapshot> {
  if (!Number.isSafeInteger(number) || number <= 0) throw new Error('잘못된 PR 번호')
  const pull = objectValue(await request(`${repositoryPath(repository)}/pulls/${number}`))
  const head = objectValue(pull.head)
  const base = objectValue(pull.base)
  const baseSha = meaningfulText(base.sha)
  if (!SHA.test(baseSha)) throw new Error('PR 비교 기준 확인 불가')
  const headSha = meaningfulText(head.sha)
  if (!SHA.test(headSha) || (pull.body !== null && typeof pull.body !== 'string'))
    throw new Error('PR HEAD·본문 확인 불가')
  return {
    number,
    headSha,
    baseSha,
    body: typeof pull.body === 'string' ? pull.body : '',
    changedFiles: integer(pull.changed_files),
    state: meaningfulText(pull.state),
  }
}
/** 동일 저장소의 PR/이슈 본문·댓글 링크를 API 경로로 제한한다. 작성자의 명령은 실행하지 않는다. */
export function sourcePath(repository: EvidenceRepository, reference: string): string {
  const url = new URL(reference)
  if (url.origin !== 'https://github.com' || url.username || url.password || url.search)
    throw new Error('허용하지 않는 원문 주소')
  const prefix = `/${repository.owner}/${repository.name}/`
  if (!url.pathname.startsWith(prefix)) throw new Error('다른 저장소 원문은 지원하지 않음')
  const relative = url.pathname.slice(prefix.length)
  const match = /^(issues|pull)\/([1-9][0-9]*)$/.exec(relative)
  if (!match) throw new Error('GitHub PR/이슈 원문 링크 필요')
  const fragment = /^#issuecomment-([1-9][0-9]*)$/.exec(url.hash)
  if (fragment) return `${repositoryPath(repository)}/issues/comments/${fragment[1]}`
  if (url.hash) throw new Error('지원하지 않는 원문 위치')
  if (match[1] === 'pull') return `${repositoryPath(repository)}/pulls/${match[2]}`
  return `${repositoryPath(repository)}/issues/${match[2]}`
}
/** 정규 GitHub 위치와 응답 크기를 확인해 선언된 원문을 읽는다. */
export async function readSource(
  request: GithubRequest,
  repository: EvidenceRepository,
  reference: string,
): Promise<string> {
  const entry = objectValue(await request(sourcePath(repository, reference)))
  if (typeof entry.body !== 'string' || Buffer.byteLength(entry.body) > MAX_BODY_BYTES)
    throw new Error('원문 누락·크기 상한 초과')
  // URL에 적힌 부모와 실제 댓글 부모가 다르면 같은 저장소라도 잘못된 링크다.
  if (entry.html_url !== reference) throw new Error('원문 주소와 실제 GitHub 위치 불일치')
  return entry.body
}
/** 명세 파일 링크도 고정 커밋의 텍스트만 읽고 PR 소스로 실행하지 않는다. */
export async function readRequirements(
  request: GithubRequest,
  repository: EvidenceRepository,
  reference: string,
): Promise<string> {
  if (reference.startsWith('user-request: ')) {
    const text = meaningfulText(reference.slice('user-request: '.length))
    if (text.length < 20) throw new Error('명시적 사용자 요청 본문 필요')
    return text
  }
  const url = new URL(reference)
  const prefix = `/${repository.owner}/${repository.name}/blob/`
  if (!url.pathname.startsWith(prefix)) {
    const text = meaningfulText(await readSource(request, repository, reference))
    if (text.length < 20) throw new Error('요구사항 원문 누락·자리표시자')
    return text
  }
  if (url.origin !== 'https://github.com' || url.username || url.password || url.search || url.hash)
    throw new Error('명세 주소 오류')
  const parts = url.pathname.slice(prefix.length).split('/')
  const revision = parts.shift()
  if (
    !revision ||
    !SHA.test(revision) ||
    parts.length === 0 ||
    parts.some((part) => !part || part === '.' || part === '..') ||
    !parts.at(-1)?.endsWith('.md')
  )
    throw new Error('고정 SHA의 Markdown 명세 링크 필요')
  return readDocumentContent(request, repository, revision, parts.join('/'))
}

/** 고정 커밋의 UTF-8 Markdown 원문을 받아 코드 실행 없이 명세·문맥 판정에 사용한다. */
async function readDocumentContent(
  request: GithubRequest,
  repository: EvidenceRepository,
  revision: string,
  filename: string,
) {
  const encoded = filename.split('/').map(encodeURIComponent).join('/')
  const file = objectValue(
    await request(`${repositoryPath(repository)}/contents/${encoded}?ref=${revision}`),
  )
  if (file.encoding !== 'base64' || typeof file.content !== 'string')
    throw new Error('문서 텍스트 확인 불가')
  const text = Buffer.from(file.content, 'base64').toString('utf8')
  if (Buffer.byteLength(text) > MAX_BODY_BYTES || meaningfulText(text).length < 20)
    throw new Error('문서 원문 크기·본문 오류')
  return text
}

/** small 판정에 쓸 전체 변경 목록과 고정 비교 기준·HEAD의 문서 문맥을 확인한다. */
export async function readFiles(
  request: GithubRequest,
  repository: EvidenceRepository,
  pull: PullSnapshot,
): Promise<EvidenceFile[]> {
  const entries = await githubPages(
    request,
    `${repositoryPath(repository)}/pulls/${pull.number}/files`,
  )
  if (entries.length !== pull.changedFiles) throw new Error('PR 변경 파일 목록 누락')
  const files: EvidenceFile[] = entries.map((entry) => {
    const file = objectValue(entry)
    return {
      filename: meaningfulText(file.filename),
      status: meaningfulText(file.status),
      patch: typeof file.patch === 'string' ? file.patch : undefined,
      additions: integer(file.additions),
      deletions: integer(file.deletions),
    }
  })
  if (files.some((file) => !isSmallNoticeFile(file.filename) || file.status !== 'modified'))
    throw new Error('간소화 불가 경로: full 리뷰 필요')
  const comparison = objectValue(
    await request(`${repositoryPath(repository)}/compare/${pull.baseSha}...${pull.headSha}`),
  )
  const ancestorSha = meaningfulText(objectValue(comparison.merge_base_commit).sha)
  if (!SHA.test(ancestorSha)) throw new Error('문서 비교 기준 확인 불가')
  for (const file of files) {
    file.baseContent = await readDocumentContent(request, repository, ancestorSha, file.filename)
    file.headContent = await readDocumentContent(request, repository, pull.headSha, file.filename)
  }
  return files
}
/** 실행한 검증과 확인한 원문을 수집해 결과를 만들며 해시는 증거 변경 감지용이다. */
export async function assessPull(
  request: GithubRequest,
  repository: EvidenceRepository,
  pull: PullSnapshot,
) {
  const evidence = parseEvidence(pull.body, pull.headSha)
  const sources = [await readRequirements(request, repository, evidence.requirements)]
  if (evidence.mode === 'small') {
    const files = await readFiles(request, repository, pull)
    verifySmallChange(evidence, files)
    sources.push(JSON.stringify(files))
  }
  if (evidence.mode === 'full') {
    for (const axis of ['standards', 'spec'] as const) {
      const body = await readSource(request, repository, evidence.reviews[axis].url)
      verifyReport(body, axis, evidence)
      sources.push(body)
    }
  }
  const fingerprint = createHash('sha256').update(JSON.stringify({ pull, sources })).digest('hex')
  return {
    fingerprint,
    summary: `${evidence.mode} 증거 필드·원문 HEAD/해시·처리 상태 확인. 리뷰 수행·품질·승인 증명과 구분.`,
  }
}

/** HEAD와 증거를 두 번 대조해 늦은 실행이 새 변경에 성공을 붙이지 않도록 한다. */
export async function runEvidenceCheck(
  request: GithubRequest,
  repository: EvidenceRepository,
  number: number,
  publish = false,
) {
  const pull = await readPull(request, repository, number)
  if (pull.state !== 'open')
    return { success: false, summary: '열린 PR이 아니므로 새 결과 게시 없음' }
  const checks = `${repositoryPath(repository)}/check-runs`
  let checkId: number | undefined
  if (publish) {
    const externalId = `review-evidence-v1:${repository.owner}/${repository.name}:${number}:${pull.headSha}`
    const listing = objectValue(
      await request(
        `${repositoryPath(repository)}/commits/${pull.headSha}/check-runs?check_name=review-evidence&filter=latest&per_page=100`,
      ),
    )
    if (!Array.isArray(listing.check_runs)) throw new Error('기존 검사 결과 조회 실패')
    const existing = listing.check_runs
      .map(objectValue)
      .find(
        (entry) =>
          entry.external_id === externalId && objectValue(entry.app).slug === 'github-actions',
      )
    if (existing) {
      checkId = integer(existing.id)
      await request(`${checks}/${checkId}`, 'PATCH', {
        status: 'in_progress',
        output: {
          title: '리뷰 증거 재검사',
          summary: '이전 성공을 재사용하지 않고 현재 증거를 확인합니다.',
        },
      })
    }
    if (!existing) {
      const check = objectValue(
        await request(checks, 'POST', {
          name: 'review-evidence',
          head_sha: pull.headSha,
          external_id: externalId,
          status: 'in_progress',
        }),
      )
      checkId = integer(check.id)
    }
  }
  try {
    const first = await assessPull(request, repository, pull)
    const current = await readPull(request, repository, number)
    if (
      current.headSha !== pull.headSha ||
      current.baseSha !== pull.baseSha ||
      current.body !== pull.body ||
      current.state !== 'open'
    )
      throw new Error('검사 도중 HEAD·PR 본문 변경')
    const second = await assessPull(request, repository, current)
    if (second.fingerprint !== first.fingerprint) throw new Error('검사 도중 원문·변경 범위 변경')
    const final = await readPull(request, repository, number)
    if (
      final.headSha !== pull.headSha ||
      final.baseSha !== pull.baseSha ||
      final.body !== pull.body ||
      final.state !== 'open'
    )
      throw new Error('결과 게시 직전 PR 상태 변경')
    // 댓글 이벤트 처리 후에도 병합과 완전히 원자적으로 묶이지 않는 한계는 문서에 남긴다.
    if (checkId !== undefined)
      await request(`${checks}/${checkId}`, 'PATCH', {
        status: 'completed',
        conclusion: 'success',
        output: { title: '최신 리뷰 증거 확인', summary: first.summary },
      })
    return { success: true, summary: first.summary }
  } catch (error) {
    const summary = error instanceof Error ? error.message : '증거 검사 실패'
    if (checkId !== undefined)
      await request(`${checks}/${checkId}`, 'PATCH', {
        status: 'completed',
        conclusion: 'failure',
        output: { title: '리뷰 증거 누락·불일치', summary },
      })
    return { success: false, summary }
  }
}
