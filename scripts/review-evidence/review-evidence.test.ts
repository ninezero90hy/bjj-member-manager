import { readFile } from 'node:fs/promises'
import { describe, expect, it, vi } from 'vitest'
import { parseEvidence, verifySmallChange, objectValue } from './contracts.ts'
import type { FullEvidence, SmallEvidence, EvidenceFile } from './contracts.ts'
import {
  assessPull,
  readPull,
  runEvidenceCheck,
  sourcePath,
  githubPages,
  readRequirements,
} from './github.ts'
import type { GithubRequest } from './github.ts'
import { eventPullNumbers, inspectEvent, githubRequest } from './events.ts'
import { trustedPublisher } from './trust.ts'

const REPOSITORY = { owner: 'fixture-owner', name: 'fixture-repo' }
const ROOT = '/repos/fixture-owner/fixture-repo'
const HEAD = '1234567890abcdef'.repeat(2) + '12345678'
const OLD_HEAD = 'abcdef1234567890'.repeat(2) + 'abcdef12'
const SNAPSHOT = '1234567890abcdef'.repeat(4)
const REQUIREMENTS = 'https://github.com/fixture-owner/fixture-repo/issues/49'
const RAW = 'https://github.com/fixture-owner/fixture-repo/pull/50#issuecomment-101'
const EVIDENCE: FullEvidence = {
  version: 1,
  mode: 'full',
  headSha: HEAD,
  requirements: REQUIREMENTS,
  snapshotSha256: SNAPSHOT,
  reviews: {
    standards: {
      url: RAW,
      status: 'completed',
      unresolvedRequired: 0,
      disposition: '남은 필수 지적 없음',
    },
    spec: {
      url: RAW,
      status: 'completed',
      unresolvedRequired: 0,
      disposition: '남은 필수 지적 없음',
    },
  },
  validation: {
    executed: ['npm run check 통과; 합성 fixture의 실패·최신 증거·우회 사례 확인'],
    unverified: '운영 배포·실제 병합 차단은 미실행',
  },
}
function block(name: 'review-evidence' | 'review-report', value: unknown) {
  return `<!-- ${name}:v1 -->\n\u0060\u0060\u0060json\n${JSON.stringify(value)}\n\u0060\u0060\u0060\n<!-- /${name} -->`
}
function reportBody(headSha = HEAD, unresolvedRequired = 0) {
  return (['standards', 'spec'] as const)
    .map((axis) =>
      block('review-report', {
        version: 1,
        axis,
        headSha,
        snapshotSha256: SNAPSHOT,
        status: 'completed',
        unresolvedRequired,
        disposition: '남은 필수 지적 없음',
        report: `${axis} 독립 리뷰 원문: 요구사항과 변경 범위를 확인했고 필수 수정 지적은 없습니다.`,
      }),
    )
    .join('\n')
}
const README_FILE: EvidenceFile = {
  filename: 'README.md',
  status: 'modified',
  additions: 1,
  deletions: 1,
  patch: '@@ -1 +1 @@\n-소개 문장입니디.\n+소개 문장입니다.',
  baseContent: '# 프로젝트 안내\n소개 문장입니디. 나머지 안내를 확인하세요.',
  headContent: '# 프로젝트 안내\n소개 문장입니다. 나머지 안내를 확인하세요.',
}
const SMALL: SmallEvidence = {
  version: 1,
  mode: 'small',
  headSha: HEAD,
  requirements: REQUIREMENTS,
  exemption: { reason: '소개 문장 오타 수정', scope: ['README.md'] },
  validation: {
    executed: ['변경 산문과 링크를 직접 대조함'],
    unverified: '업무 동작 변경 없음; 운영 검증 미실행',
  },
}

/** GitHub 응답과 SHA별 commit status 이력만 메모리에 두며 실제 GitHub에 쓰지 않는 경계 fixture다. */
function fixture() {
  const pull: {
    number: number
    head: { sha: string }
    base: { sha: string; ref: string }
    body: string | null
    changed_files: number
    state: string
  } = {
    number: 50,
    head: { sha: HEAD },
    base: { sha: OLD_HEAD, ref: 'main' },
    body: block('review-evidence', EVIDENCE),
    changed_files: 1,
    state: 'open',
  }
  const sources = new Map<string, { body: string; html_url: string }>([
    [
      `${ROOT}/issues/49`,
      {
        body: '요청: 최신 PR의 검증·독립 리뷰 증거를 확인하며 다른 개발은 재개하지 않는다.',
        html_url: REQUIREMENTS,
      },
    ],
    [`${ROOT}/issues/comments/101`, { body: reportBody(), html_url: RAW }],
  ])
  const calls: { path: string; method: string; body: unknown }[] = []
  const statuses: Record<string, unknown>[] = []
  const pulls = new Map([[50, pull]])
  let files: EvidenceFile[] = [README_FILE]
  let beforeRequest: ((path: string, method: string) => void) | undefined
  const request: GithubRequest = async (path, method = 'GET', body) => {
    calls.push({ path, method, body })
    beforeRequest?.(path, method)
    if (method === 'POST' && path.startsWith(`${ROOT}/statuses/`)) {
      const status = { ...objectValue(body), sha: path.split('/').at(-1) }
      statuses.push(status)
      return structuredClone(status)
    }
    if (method !== 'GET') throw new Error('fixture에 없는 쓰기 요청')
    const pullNumber = /^\/repos\/fixture-owner\/fixture-repo\/pulls\/([1-9][0-9]*)$/.exec(path)
    if (pullNumber && pulls.has(Number(pullNumber[1])))
      return structuredClone(pulls.get(Number(pullNumber[1])))
    if (path === `${ROOT}/pulls/50/files?per_page=100&page=1`) return structuredClone(files)
    if (path === `${ROOT}/pulls?state=open&base=main&per_page=100&page=1`)
      return [...pulls.values()]
        .filter((entry) => entry.state === 'open' && entry.base.ref === 'main')
        .map((entry) => ({ number: entry.number }))
    if (path === `${ROOT}/compare/${OLD_HEAD}...${HEAD}`)
      return { merge_base_commit: { sha: OLD_HEAD } }
    if (path === `${ROOT}/contents/README.md?ref=${HEAD}`)
      return {
        encoding: 'base64',
        content: Buffer.from(files[0]?.headContent ?? '').toString('base64'),
      }
    if (path === `${ROOT}/contents/README.md?ref=${OLD_HEAD}`)
      return {
        encoding: 'base64',
        content: Buffer.from(files[0]?.baseContent ?? '').toString('base64'),
      }
    const source = sources.get(path)
    if (!source) throw new Error('GitHub API 404: 원문 접근 불가')
    return structuredClone(source)
  }
  return {
    pull,
    pulls,
    sources,
    calls,
    statuses,
    request,
    setFiles: (entries: EvidenceFile[]) => {
      files = entries
    },
    hook: (callback: (path: string, method: string) => void) => {
      beforeRequest = callback
    },
  }
}

describe('필수 증거와 원문 경계', () => {
  it.each([
    ['증거 없음', ''],
    ['자리표시자 본문', 'TODO'],
    [
      '잘못된 JSON',
      '<!-- review-evidence:v1 -->\n```json\n{broken}\n```\n<!-- /review-evidence -->',
    ],
    ['증거 중복', block('review-evidence', EVIDENCE) + block('review-evidence', EVIDENCE)],
    ['이전 HEAD', block('review-evidence', { ...EVIDENCE, headSha: OLD_HEAD })],
    ['요구사항 누락', block('review-evidence', { ...EVIDENCE, requirements: '' })],
    ['요구사항 자리표시자', block('review-evidence', { ...EVIDENCE, requirements: 'TODO' })],
    ['해시 자리표시자', block('review-evidence', { ...EVIDENCE, snapshotSha256: 'a'.repeat(64) })],
    [
      'Spec 누락',
      block('review-evidence', { ...EVIDENCE, reviews: { standards: EVIDENCE.reviews.standards } }),
    ],
    [
      'Standards 미실행',
      block('review-evidence', {
        ...EVIDENCE,
        reviews: {
          ...EVIDENCE.reviews,
          standards: { ...EVIDENCE.reviews.standards, status: 'not_run' },
        },
      }),
    ],
    [
      '필수 지적 남음',
      block('review-evidence', {
        ...EVIDENCE,
        reviews: { ...EVIDENCE.reviews, spec: { ...EVIDENCE.reviews.spec, unresolvedRequired: 1 } },
      }),
    ],
    [
      '검증 미작성',
      block('review-evidence', { ...EVIDENCE, validation: { executed: [], unverified: '없음' } }),
    ],
    [
      '미확인 범위 미작성',
      block('review-evidence', {
        ...EVIDENCE,
        validation: { executed: ['검사 통과'], unverified: '' },
      }),
    ],
  ])('%s는 실패한다', async (_, body) => {
    const api = fixture()
    api.pull.body = body
    const result = await runEvidenceCheck(api.request, REPOSITORY, 50, true)
    expect(result.success).toBe(false)
    expect(api.statuses.at(-1)).toMatchObject({
      context: 'review-evidence',
      sha: HEAD,
      state: 'failure',
    })
  })
  it('최신 증거와 두 원문이 일치하면 현재 HEAD에 성공을 게시한다', async () => {
    const api = fixture()
    expect(await runEvidenceCheck(api.request, REPOSITORY, 50, true)).toMatchObject({
      success: true,
    })
    expect(api.statuses).toHaveLength(2)
    expect(api.statuses.at(-1)).toMatchObject({
      context: 'review-evidence',
      sha: HEAD,
      state: 'success',
    })
    expect(api.calls.filter((call) => call.method === 'POST')).toHaveLength(2)
  })
  it.each(['missing', 'old', 'unresolved', 'empty', 'wrong-url', 'wrong-hash', 'duplicate'])(
    '접근불가·오래된·잘못된 원문 %s는 실패한다',
    async (kind) => {
      const api = fixture()
      const path = `${ROOT}/issues/comments/101`
      if (kind === 'missing') api.sources.delete(path)
      if (kind === 'old') api.sources.set(path, { body: reportBody(OLD_HEAD), html_url: RAW })
      if (kind === 'unresolved') api.sources.set(path, { body: reportBody(HEAD, 1), html_url: RAW })
      if (kind === 'empty') api.sources.set(path, { body: '요약: 지적 없음', html_url: RAW })
      if (kind === 'wrong-url')
        api.sources.set(path, { body: reportBody(), html_url: RAW.replace('/50#', '/51#') })
      if (kind === 'wrong-hash')
        api.sources.set(path, {
          body: reportBody().replaceAll(SNAPSHOT, 'abcdef1234567890'.repeat(4)),
          html_url: RAW,
        })
      if (kind === 'duplicate')
        api.sources.set(path, { body: reportBody() + reportBody(), html_url: RAW })
      expect((await runEvidenceCheck(api.request, REPOSITORY, 50)).success).toBe(false)
    },
  )
  it('명시적 사용자 요청과 고정 SHA의 명세 파일도 출처로 확인한다', async () => {
    expect(
      await readRequirements(
        fixture().request,
        REPOSITORY,
        'user-request: 최신 PR의 독립 리뷰 증거를 확인하라는 명시적 사용자 요청',
      ),
    ).toContain('독립 리뷰')
    const text = '명세: 필수 리뷰 원문과 최신 검토 상태를 비교해 결과를 기록한다.'
    const request: GithubRequest = async (path) => {
      expect(path).toBe(`${ROOT}/contents/docs/spec.md?ref=${HEAD}`)
      return { encoding: 'base64', content: Buffer.from(text).toString('base64') }
    }
    expect(
      await readRequirements(
        request,
        REPOSITORY,
        `https://github.com/fixture-owner/fixture-repo/blob/${HEAD}/docs/spec.md`,
      ),
    ).toBe(text)
    await expect(
      readRequirements(
        request,
        REPOSITORY,
        'https://github.com/fixture-owner/fixture-repo/blob/main/docs/spec.md',
      ),
    ).rejects.toThrow()
  })
  it.each([
    'https://evil.test/fixture-owner/fixture-repo/issues/49',
    'https://github.com/foreign/repo/issues/49',
    'https://github.com/fixture-owner/fixture-repo/pull/50/files',
    'https://github.com/fixture-owner/fixture-repo/issues/49?secret=x',
    'https://github.com/fixture-owner/fixture-repo/pull/50#discussion_r10',
  ])('임의 링크로 토큰을 보내지 않는다: %s', (url) => {
    expect(() => sourcePath(REPOSITORY, url)).toThrow()
  })
})

describe('간소화 범위와 우회', () => {
  it('확인 범위를 기록한 국소 안내 오타는 허용한다', async () => {
    const api = fixture()
    api.pull.body = block('review-evidence', SMALL)
    expect((await runEvidenceCheck(api.request, REPOSITORY, 50)).success).toBe(true)
  })
  it.each([
    { ...README_FILE, filename: 'src/App.tsx' },
    { ...README_FILE, filename: '.github/workflows/check.yml' },
    { ...README_FILE, filename: 'docs/validation.md' },
    { ...README_FILE, filename: 'AGENTS.md' },
    { ...README_FILE, patch: '@@ -1 +1 @@\n-npm run check\n+npm run build' },
    { ...README_FILE, patch: '@@ -1 +1 @@\n-GET /api/example\n+POST /api/example' },
    { ...README_FILE, patch: '@@ -1 +1 @@\n-권한 필수\n+권한 선택' },
    { ...README_FILE, patch: undefined },
    { ...README_FILE, status: 'renamed' },
    { ...README_FILE, additions: 50 },
    { ...README_FILE, patch: '@@ -1 +1 @@\n-```sh\n+```js' },
  ])('코드·명령·계약·불명확한 diff를 작은 문구로 면제하지 않는다: $filename', (file) => {
    const evidence = { ...SMALL, exemption: { ...SMALL.exemption, scope: [file.filename] } }
    expect(() => verifySmallChange(evidence, [file])).toThrow()
  })
  it('기록한 범위 누락과 실제 파일 목록 누락을 실패 처리한다', async () => {
    expect(() =>
      verifySmallChange({ ...SMALL, exemption: { ...SMALL.exemption, scope: [] } }, [README_FILE]),
    ).toThrow()
    const api = fixture()
    api.pull.body = block('review-evidence', SMALL)
    api.pull.changed_files = 2
    expect((await runEvidenceCheck(api.request, REPOSITORY, 50)).success).toBe(false)
  })
  it('국소 범위를 초과한 문구 diff는 full로 돌린다', () => {
    const patch = Array.from({ length: 21 }, () => '+소개 문장입니다.').join('\n')
    expect(() =>
      verifySmallChange(SMALL, [{ ...README_FILE, patch, additions: 21, deletions: 0 }]),
    ).toThrow()
  })
})

describe('갱신·삭제·늦은 실행', () => {
  it('같은 HEAD의 원문 삭제는 기존 성공을 다시 실패로 바꾼다', async () => {
    const api = fixture()
    expect((await runEvidenceCheck(api.request, REPOSITORY, 50, true)).success).toBe(true)
    api.sources.delete(`${ROOT}/issues/comments/101`)
    expect((await runEvidenceCheck(api.request, REPOSITORY, 50, true)).success).toBe(false)
    expect(api.statuses).toHaveLength(4)
    expect(api.statuses.at(-1)?.state).toBe('failure')
    expect(
      api.calls.some(
        (call) => call.method === 'POST' && objectValue(call.body).state === 'pending',
      ),
    ).toBe(true)
  })
  it('본문이 처음부터 null이면 현재 HEAD에 증거 누락 실패를 게시한다', async () => {
    const api = fixture()
    api.pull.body = null
    expect((await runEvidenceCheck(api.request, REPOSITORY, 50, true)).success).toBe(false)
    expect(api.statuses.at(-1)).toMatchObject({ sha: HEAD, state: 'failure' })
  })
  it('성공 후 본문을 완전히 지우면 같은 HEAD의 성공을 실패로 갱신한다', async () => {
    const api = fixture()
    expect((await runEvidenceCheck(api.request, REPOSITORY, 50, true)).success).toBe(true)
    api.pull.body = null
    expect((await runEvidenceCheck(api.request, REPOSITORY, 50, true)).success).toBe(false)
    expect(api.statuses).toHaveLength(4)
    expect(api.statuses.at(-1)?.state).toBe('failure')
    expect(
      api.calls.some(
        (call) => call.method === 'POST' && objectValue(call.body).state === 'pending',
      ),
    ).toBe(true)
  })
  it('새 HEAD는 이전 성공을 복사하지 않고 새 SHA에서 실패한다', async () => {
    const api = fixture()
    await runEvidenceCheck(api.request, REPOSITORY, 50, true)
    api.pull.head.sha = OLD_HEAD
    expect((await runEvidenceCheck(api.request, REPOSITORY, 50, true)).success).toBe(false)
    expect(api.statuses.at(-1)).toMatchObject({ sha: OLD_HEAD, state: 'failure' })
  })
  it.each(['head', 'body', 'source'])(
    '검사 도중 %s 변경이면 성공 게시를 거절한다',
    async (change) => {
      const api = fixture()
      let reads = 0
      api.hook((path, method) => {
        // PR 집합 조회 횟수와 무관하게 첫 양축 원문 확인 뒤 두 번째 판정에서 변경한다.
        if (method !== 'GET' || path !== `${ROOT}/issues/comments/101`) return
        reads += 1
        if (reads !== 3) return
        if (change === 'head') api.pull.head.sha = OLD_HEAD
        if (change === 'body') api.pull.body += '\n수정된 요구사항'
        if (change === 'source')
          api.sources.set(`${ROOT}/issues/comments/101`, {
            body: reportBody() + '\n변경된 원문',
            html_url: RAW,
          })
      })
      expect((await runEvidenceCheck(api.request, REPOSITORY, 50, true)).success).toBe(false)
      expect(api.statuses.at(-1)?.state).toBe('failure')
    },
  )
  it('읽기 전용 검사는 POST/PATCH를 호출하지 않는다', async () => {
    const api = fixture()
    expect((await runEvidenceCheck(api.request, REPOSITORY, 50)).success).toBe(true)
    expect(api.calls.every((call) => call.method === 'GET')).toBe(true)
  })
  it('PR 댓글 생성·수정·삭제와 연결 이슈 수정은 열린 PR에 결과를 갱신한다', async () => {
    const api = fixture()
    for (const action of ['created', 'edited', 'deleted']) {
      expect(await eventPullNumbers(api.request, REPOSITORY, 'issue_comment', { action })).toEqual([
        50,
      ])
    }
    expect(await eventPullNumbers(api.request, REPOSITORY, 'issues', { action: 'edited' })).toEqual(
      [50],
    )
    expect(
      await eventPullNumbers(api.request, REPOSITORY, 'workflow_run', {
        pull_request: { number: 50 },
      }),
    ).toEqual([50])
    expect(
      await inspectEvent(api.request, REPOSITORY, 'issue_comment', { action: 'deleted' }, true),
    ).toMatchObject([{ number: 50, success: true }])
    expect(api.statuses.at(-1)).toMatchObject({ sha: HEAD })
  })
  it('페이지/조회 오류는 성공이나 빈 목록으로 바꾸지 않는다', async () => {
    const broken: GithubRequest = async () => {
      throw new Error('GitHub API 403')
    }
    await expect(githubPages(broken, `${ROOT}/pulls?state=open`)).rejects.toThrow('403')
    const endless: GithubRequest = async () => Array.from({ length: 100 }, () => ({ number: 50 }))
    await expect(githubPages(endless, `${ROOT}/pulls?state=open`)).rejects.toThrow('상한')
    await expect(githubPages(async () => ({}), `${ROOT}/pulls?state=open`)).rejects.toThrow()
    await expect(
      assessPull(broken, REPOSITORY, await readPull(fixture().request, REPOSITORY, 50)),
    ).rejects.toThrow()
  })
  it('다른 대상 브랜치의 원문 PR 수정 이벤트도 main PR의 성공을 다시 판정한다', async () => {
    const api = fixture()
    const rawPull = 'https://github.com/fixture-owner/fixture-repo/pull/51'
    const evidence = structuredClone(EVIDENCE)
    evidence.reviews.standards.url = rawPull
    evidence.reviews.spec.url = rawPull
    api.pull.body = block('review-evidence', evidence)
    api.sources.set(`${ROOT}/pulls/51`, { body: reportBody(), html_url: rawPull })
    expect((await runEvidenceCheck(api.request, REPOSITORY, 50, true)).success).toBe(true)
    api.sources.set(`${ROOT}/pulls/51`, { body: '', html_url: rawPull })
    expect(
      await inspectEvent(
        api.request,
        REPOSITORY,
        'workflow_run',
        { action: 'edited', pull_request: { number: 51, base: { ref: 'other-branch' } } },
        true,
      ),
    ).toMatchObject([{ number: 50, success: false }])
    expect(api.statuses).toHaveLength(4)
    expect(api.statuses.at(-1)?.state).toBe('failure')
  })
})

it('무권한 relay는 모든 대상 PR 수정을 깨우고 publisher는 PR 코드를 실행하지 않는다', async () => {
  const relay = await readFile(
    new URL('../../.github/workflows/review-evidence-wake.yml', import.meta.url),
    'utf8',
  )
  const workflow = await readFile(
    new URL('../../.github/workflows/review-evidence.yml', import.meta.url),
    'utf8',
  )
  expect(relay).toContain('pull_request:')
  expect(relay).toContain('edited')
  expect(relay).toContain('permissions: {}')
  expect(relay).not.toMatch(/branches(?:-ignore)?:|checkout|uses:/)
  expect(workflow).toContain('workflow_run:')
  expect(workflow).toContain('workflows: [Review evidence wake]')
  expect(workflow).not.toContain('pull_request_target:')
})

it('인증 요청은 외부 주소를 거절하고 GitHub 조회에 redirect 차단과 제한 시간을 적용한다', async () => {
  const request = githubRequest('synthetic-token')
  const fetch = vi.fn().mockResolvedValue(Response.json({ ok: true }))
  vi.stubGlobal('fetch', fetch)
  const signal = new AbortController().signal
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(signal)
  try {
    await expect(request('https://example.test/')).rejects.toThrow('경로')
    expect(fetch).not.toHaveBeenCalled()
    await expect(request(ROOT)).resolves.toEqual({ ok: true })
    expect(timeout).toHaveBeenCalledExactlyOnceWith(15_000)
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      `https://api.github.com${ROOT}`,
      expect.objectContaining({ redirect: 'error', signal }),
    )
  } finally {
    timeout.mockRestore()
    vi.unstubAllGlobals()
  }
})
it('신뢰 워크플로는 main 코드만 실행하고 증거는 PR HEAD에 별도 게시한다', async () => {
  const workflow = await readFile(
    new URL('../../.github/workflows/review-evidence.yml', import.meta.url),
    'utf8',
  )
  expect(workflow).toContain('ref: ${{ github.workflow_sha }}')
  expect(workflow).toContain('persist-credentials: false')
  expect(workflow).toContain('statuses: write')
  expect(workflow).toContain('cancel-in-progress: false')
  expect(workflow).toContain('types: [created, edited, deleted]')
  expect(workflow).not.toContain('npm ci')
  expect(workflow).not.toContain('head.sha')
  expect(parseEvidence(block('review-evidence', EVIDENCE), HEAD).mode).toBe('full')
})

it('대기 원문 이벤트가 다른 PR 이벤트로 대체돼도 모든 main PR을 다시 검사 대상으로 잡는다', async () => {
  const api = fixture()
  const request: GithubRequest = async (path, method, body) => {
    if (path === `${ROOT}/pulls?state=open&base=main&per_page=100&page=1`)
      return [{ number: 50 }, { number: 51 }]
    return api.request(path, method, body)
  }
  expect(
    await eventPullNumbers(request, REPOSITORY, 'workflow_run', {
      pull_request: { number: 51 },
    }),
  ).toEqual([50, 51])
})

it.each(['curl https://old.test', 'git checkout main', 'unknown-tool --old'])(
  '기존 fenced code 내부 변경은 patch에 fence가 없어도 거절한다: %s',
  (command) => {
    const changed = command.replace('old', 'new').replace('main', 'feature')
    const file = {
      ...README_FILE,
      baseContent: '소개 문장입니다.\n```sh\n' + command + '\n```',
      headContent: '소개 문장입니다.\n```sh\n' + changed + '\n```',
      patch: `@@ -3 +3 @@\n-${command}\n+${changed}`,
    }
    expect(() => verifySmallChange(SMALL, [file])).toThrow('코드 문맥 변경')
  },
)
it('본문 밖에서 시작된 code fence의 원문을 읽어 실행 명령 변경 small을 실제 실패 처리한다', async () => {
  const api = fixture()
  api.pull.body = block('review-evidence', SMALL)
  api.setFiles([
    {
      ...README_FILE,
      baseContent: '소개 문장입니다.\n```sh\ncurl https://old.test\n```',
      headContent: '소개 문장입니다.\n```sh\ncurl https://new.test\n```',
      patch: '@@ -3 +3 @@\n-curl https://old.test\n+curl https://new.test',
    },
  ])
  expect((await runEvidenceCheck(api.request, REPOSITORY, 50, true)).success).toBe(false)
  expect(api.statuses.at(-1)?.state).toBe('failure')
})
it('코드가 섞인 문서라도 코드가 그대로인 바깥 산문 오타는 허용한다', () => {
  const code = '\n```sh\ncurl https://example.test\n```'
  expect(() =>
    verifySmallChange(SMALL, [
      {
        ...README_FILE,
        baseContent: README_FILE.baseContent + code,
        headContent: README_FILE.headContent + code,
      },
    ]),
  ).not.toThrow()
})
it.each(['> ```sh\n> command\n> ```', '- ```sh\ncommand\n```', '```sh\ncommand'])(
  '불명확한 fence 문맥은 간소화하지 않는다',
  (content) => {
    expect(() =>
      verifySmallChange(SMALL, [{ ...README_FILE, baseContent: content, headContent: content }]),
    ).toThrow()
  },
)

it('오래된 check suite를 조회·수정하지 않고 현재 HEAD의 pending 뒤 실제 검증 결과만 게시한다', async () => {
  const api = fixture()
  expect((await runEvidenceCheck(api.request, REPOSITORY, 50, true)).success).toBe(true)
  expect(api.statuses).toEqual([
    {
      sha: HEAD,
      context: 'review-evidence',
      state: 'pending',
      description: '현재 리뷰 증거 확인 중',
    },
    {
      sha: HEAD,
      context: 'review-evidence',
      state: 'success',
      description: '최신 리뷰 증거 필드·원문 확인',
    },
  ])
  expect(api.calls.some((call) => call.path.includes('check-runs'))).toBe(false)
})

it.each(['증거 누락', '만료된 HEAD', '만료된 snapshot', '원문 삭제', '출처 불일치'])(
  '기존 성공 뒤 %s은 같은 SHA의 최신 status를 실패로 바꾼다',
  async (change) => {
    const api = fixture()
    await runEvidenceCheck(api.request, REPOSITORY, 50, true)
    if (change === '증거 누락') api.pull.body = ''
    if (change === '만료된 HEAD')
      api.pull.body = block('review-evidence', { ...EVIDENCE, headSha: OLD_HEAD })
    if (change === '만료된 snapshot')
      api.sources.set(`${ROOT}/issues/comments/101`, {
        body: reportBody().replaceAll(SNAPSHOT, 'abcdef12'.repeat(8)),
        html_url: RAW,
      })
    if (change === '원문 삭제') api.sources.delete(`${ROOT}/issues/comments/101`)
    if (change === '출처 불일치')
      api.sources.set(`${ROOT}/issues/comments/101`, {
        body: reportBody(),
        html_url: RAW.replace('101', '102'),
      })
    expect((await runEvidenceCheck(api.request, REPOSITORY, 50, true)).success).toBe(false)
    expect(api.statuses.map((entry) => entry.state)).toEqual([
      'pending',
      'success',
      'pending',
      'failure',
    ])
    expect(
      api.statuses.every((entry) => entry.sha === HEAD && entry.context === 'review-evidence'),
    ).toBe(true)
  },
)

it.each(['pending', 'success', 'failure'])(
  'status %s 게시 API 실패는 PASS로 삼키지 않는다',
  async (state) => {
    const api = fixture()
    if (state === 'failure') api.pull.body = ''
    api.hook((_path, method) => {
      if (method !== 'POST') return
      if (objectValue(api.calls.at(-1)?.body).state === state) throw new Error('GitHub API 403')
    })
    const results = await inspectEvent(api.request, REPOSITORY, 'workflow_dispatch', {}, true)
    expect(results[0].success).toBe(false)
    expect(api.statuses.at(-1)?.state).not.toBe('success')
  },
)

it('최종 HEAD 재조회 직전 변경도 새 SHA에 성공을 복사하지 않는다', async () => {
  const api = fixture()
  let reads = 0
  api.hook((path, method) => {
    if (method !== 'GET' || path !== `${ROOT}/pulls/50`) return
    reads += 1
    if (reads === 3) api.pull.head.sha = OLD_HEAD
  })
  expect((await runEvidenceCheck(api.request, REPOSITORY, 50, true)).success).toBe(false)
  expect(api.statuses.at(-1)).toMatchObject({ sha: HEAD, state: 'failure' })
  expect(api.statuses.some((entry) => entry.sha === OLD_HEAD)).toBe(false)
})

it('검사 중 base 대상 변경은 같은 HEAD라도 성공하지 않는다', async () => {
  const api = fixture()
  let reads = 0
  api.hook((path, method) => {
    if (method !== 'GET' || path !== `${ROOT}/pulls/50`) return
    reads += 1
    if (reads === 2) api.pull.base.ref = 'other'
  })
  expect((await runEvidenceCheck(api.request, REPOSITORY, 50, true)).success).toBe(false)
  expect(api.statuses.at(-1)?.state).toBe('failure')
})

it('게시 직전 신뢰 경계 guard가 바뀌면 pending 이후 성공을 게시하지 않는다', async () => {
  const api = fixture()
  let calls = 0
  const beforePublish = async () => {
    calls += 1
    if (calls > 1) throw new Error('승인 후 ref 변경')
  }
  await expect(runEvidenceCheck(api.request, REPOSITORY, 50, true, beforePublish)).rejects.toThrow(
    'ref 변경',
  )
  expect(api.statuses.map((entry) => entry.state)).toEqual(['pending'])
})

it('PR relay가 억제돼도 main의 독립 schedule이 원문 삭제를 다시 실패 처리한다', async () => {
  const api = fixture()
  await runEvidenceCheck(api.request, REPOSITORY, 50, true)
  api.sources.delete(`${ROOT}/issues/comments/101`)
  expect(await inspectEvent(api.request, REPOSITORY, 'schedule', {}, true)).toMatchObject([
    { number: 50, success: false },
  ])
  expect(api.statuses.at(-1)?.state).toBe('failure')
  const workflow = await readFile(
    new URL('../../.github/workflows/review-evidence.yml', import.meta.url),
    'utf8',
  )
  expect(workflow).toContain('schedule:')
  expect(workflow).toContain("cron: '17 3 * * *'")
})

/** 서로 다른 PR의 본문·원문과 SHA별 공용 status를 실제 parser로 함께 검사한다. */
function sharedHeadFixture(order = [51, 50]) {
  const api = fixture()
  const sibling = { ...structuredClone(api.pull), number: 51 }
  const evidence = structuredClone(EVIDENCE)
  evidence.reviews.standards.url = RAW.replace('101', '102')
  evidence.reviews.spec.url = RAW.replace('101', '102')
  sibling.body = block('review-evidence', evidence)
  api.sources.set(`${ROOT}/issues/comments/102`, {
    body: reportBody(),
    html_url: RAW.replace('101', '102'),
  })
  api.pulls.clear()
  for (const number of order) api.pulls.set(number, number === 50 ? api.pull : sibling)
  return { ...api, sibling }
}

describe('같은 HEAD의 PR들이 공유하는 필수 status', () => {
  it.each([
    [51, 50],
    [50, 51],
  ])('처리 순서 %j에서도 형제 PR 실패를 성공으로 덮지 않는다', async (...order) => {
    const api = sharedHeadFixture(order)
    api.sibling.body = ''
    const results = await inspectEvent(api.request, REPOSITORY, 'schedule', {}, true)
    expect(results).toHaveLength(2)
    expect(results.every((result) => !result.success)).toBe(true)
    expect(api.statuses.at(-1)).toMatchObject({ sha: HEAD, state: 'failure' })
    expect(api.statuses.some((entry) => entry.state === 'success')).toBe(false)
  })

  it('같은 HEAD의 모든 PR 증거가 정상이면 공용 status를 성공으로 게시한다', async () => {
    const api = sharedHeadFixture()
    expect((await runEvidenceCheck(api.request, REPOSITORY, 50, true)).success).toBe(true)
    expect(api.statuses.at(-1)).toMatchObject({ sha: HEAD, state: 'success' })
    expect(api.calls.some((call) => call.path === `${ROOT}/issues/comments/102`)).toBe(true)
  })

  it.each(['본문 누락', 'HEAD 만료', 'snapshot 만료', '원문 삭제', '출처 오류', 'API 오류'])(
    '단일 대상 bootstrap도 형제 PR의 %s을 함께 실패 처리한다',
    async (change) => {
      const api = sharedHeadFixture()
      if (change === '본문 누락') api.sibling.body = ''
      if (change === 'HEAD 만료') api.sibling.body = api.sibling.body?.replace(HEAD, OLD_HEAD) ?? ''
      if (change === 'snapshot 만료')
        api.sources.set(`${ROOT}/issues/comments/102`, {
          body: reportBody().replaceAll(SNAPSHOT, 'abcdef12'.repeat(8)),
          html_url: RAW.replace('101', '102'),
        })
      if (change === '원문 삭제') api.sources.delete(`${ROOT}/issues/comments/102`)
      if (change === '출처 오류')
        api.sources.set(`${ROOT}/issues/comments/102`, { body: reportBody(), html_url: RAW })
      if (change === 'API 오류')
        api.hook((path) => {
          if (path === `${ROOT}/pulls/51`) throw new Error('GitHub API 403')
        })
      const ref = 'refs/heads/cod98-review-evidence-status'
      let guardReads = 0
      const request: GithubRequest = async (path, method, body) => {
        if (path === `${ROOT}/git/ref/heads/cod98-review-evidence-status`) {
          guardReads += 1
          return { ref, object: { sha: OLD_HEAD } }
        }
        return api.request(path, method, body)
      }
      const trusted = await trustedPublisher(
        request,
        REPOSITORY,
        {
          GITHUB_EVENT_NAME: 'workflow_dispatch',
          GITHUB_REF: ref,
          GITHUB_SHA: OLD_HEAD,
          GITHUB_WORKFLOW_SHA: OLD_HEAD,
          REVIEW_CHECKOUT_SHA: OLD_HEAD,
          GITHUB_WORKFLOW_REF: `fixture-owner/fixture-repo/.github/workflows/review-evidence.yml@${ref}`,
        },
        { inputs: { approved_sha: OLD_HEAD, target_pr: '50', target_head_sha: HEAD } },
      )
      const result = await runEvidenceCheck(request, REPOSITORY, 50, true, trusted.beforePublish)
      expect(result.success).toBe(false)
      expect(api.statuses.map((entry) => entry.state)).toEqual(['pending', 'failure'])
      expect(api.statuses.every((entry) => entry.sha === HEAD)).toBe(true)
      expect(guardReads).toBe(3)
    },
  )

  it('공유 HEAD 성공 뒤 한 형제 원문 삭제는 모든 대상 순서에서 failure로 남는다', async () => {
    const api = sharedHeadFixture()
    await runEvidenceCheck(api.request, REPOSITORY, 50, true)
    api.sources.delete(`${ROOT}/issues/comments/102`)
    const start = api.statuses.length
    const results = await inspectEvent(api.request, REPOSITORY, 'schedule', {}, true)
    expect(results.every((result) => !result.success)).toBe(true)
    expect(api.statuses.slice(start).some((entry) => entry.state === 'success')).toBe(false)
    expect(api.statuses.at(-1)?.state).toBe('failure')
  })

  it('다른 HEAD의 증거 실패는 정상 HEAD의 성공을 막거나 덮지 않는다', async () => {
    const api = sharedHeadFixture()
    api.sibling.head.sha = OLD_HEAD
    api.sibling.body = ''
    expect(await inspectEvent(api.request, REPOSITORY, 'schedule', {}, true)).toMatchObject([
      { number: 51, success: false },
      { number: 50, success: true },
    ])
    expect(api.statuses.filter((entry) => entry.sha === HEAD).at(-1)?.state).toBe('success')
    expect(api.statuses.filter((entry) => entry.sha === OLD_HEAD).at(-1)?.state).toBe('failure')
  })

  it.each(['HEAD', 'base', 'closed', 'body', 'join', 'source'])(
    '검사 도중 형제 PR의 %s 변경은 공용 success를 게시하지 않는다',
    async (change) => {
      const api = sharedHeadFixture()
      let reads = 0
      api.hook((path) => {
        if (change === 'source') {
          if (path !== `${ROOT}/pulls/50`) return
          reads += 1
          if (reads === 3)
            api.sources.set(`${ROOT}/issues/comments/102`, {
              body: reportBody() + '\n검토 원문 수정',
              html_url: RAW.replace('101', '102'),
            })
          return
        }
        if (path !== `${ROOT}/issues/comments/101`) return
        reads += 1
        if (reads !== 2) return
        if (change === 'HEAD') api.sibling.head.sha = OLD_HEAD
        if (change === 'base') api.sibling.base.ref = 'other'
        if (change === 'closed') api.sibling.state = 'closed'
        if (change === 'body') api.sibling.body = ''
        if (change === 'join')
          api.pulls.set(52, { ...structuredClone(api.pull), number: 52, body: '' })
      })
      expect((await runEvidenceCheck(api.request, REPOSITORY, 50, true)).success).toBe(false)
      expect(api.statuses.at(-1)).toMatchObject({ sha: HEAD, state: 'failure' })
    },
  )

  it('집합 목록 순서만 바뀌면 동일한 전체 증거를 확인해 성공한다', async () => {
    const api = sharedHeadFixture()
    api.hook((path) => {
      if (path !== `${ROOT}/issues/comments/101`) return
      api.pulls.delete(51)
      api.pulls.set(51, api.sibling)
    })
    expect((await runEvidenceCheck(api.request, REPOSITORY, 50, true)).success).toBe(true)
  })

  it('공유 대상 목록 API 오류는 기존 성공 뒤 pending/failure로 갱신한다', async () => {
    const api = sharedHeadFixture()
    await runEvidenceCheck(api.request, REPOSITORY, 50, true)
    api.hook((path) => {
      if (path.includes('/pulls?')) throw new Error('GitHub API 403')
    })
    expect((await runEvidenceCheck(api.request, REPOSITORY, 50, true)).success).toBe(false)
    expect(api.statuses.at(-1)?.state).toBe('failure')
  })

  it('목록에서 승인 대상이 누락되면 형제만 정상이어도 성공하지 않는다', async () => {
    const api = sharedHeadFixture()
    const request: GithubRequest = async (path, method, body) => {
      if (path.includes('/pulls?')) return [{ number: 51 }]
      return api.request(path, method, body)
    }
    expect((await runEvidenceCheck(request, REPOSITORY, 50, true)).success).toBe(false)
    expect(api.statuses.at(-1)?.state).toBe('failure')
  })

  it('두 번째 원문 검증 뒤 새 형제가 합류해도 최종 집합 대조에서 중단한다', async () => {
    const api = sharedHeadFixture()
    let reads = 0
    api.hook((path) => {
      if (path !== `${ROOT}/issues/comments/102`) return
      reads += 1
      if (reads === 4) api.pulls.set(52, { ...structuredClone(api.pull), number: 52, body: '' })
    })
    expect((await runEvidenceCheck(api.request, REPOSITORY, 50, true)).success).toBe(false)
    expect(api.statuses.at(-1)?.state).toBe('failure')
  })
})
