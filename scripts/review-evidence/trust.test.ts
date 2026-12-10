import { describe, expect, it } from 'vitest'
import { trustedPublisher } from './trust.ts'
import type { GithubRequest } from './github.ts'

const REPOSITORY = { owner: 'fixture-owner', name: 'fixture-repo' }
const SHA = '1234567890abcdef'.repeat(2) + '12345678'
const HEAD = 'abcdef1234567890'.repeat(2) + 'abcdef12'
const REF = 'refs/heads/cod98-review-evidence-status'
const ENVIRONMENT = {
  GITHUB_EVENT_NAME: 'workflow_dispatch',
  GITHUB_REF: REF,
  GITHUB_SHA: SHA,
  GITHUB_WORKFLOW_SHA: SHA,
  GITHUB_WORKFLOW_REF: `fixture-owner/fixture-repo/.github/workflows/review-evidence.yml@${REF}`,
  REVIEW_CHECKOUT_SHA: SHA,
}
const PAYLOAD = { inputs: { approved_sha: SHA, target_pr: '50', target_head_sha: HEAD } }
function fixture() {
  const branch = { ref: REF, object: { sha: SHA } }
  const pull = {
    head: { sha: HEAD },
    base: { sha: SHA, ref: 'main' },
    body: '',
    changed_files: 1,
    state: 'open',
  }
  const calls: string[] = []
  const request: GithubRequest = async (path, method = 'GET') => {
    expect(method).toBe('GET')
    calls.push(path)
    if (path.endsWith('/git/ref/heads/cod98-review-evidence-status')) return branch
    if (path.endsWith('/pulls/50')) return pull
    throw new Error('예상하지 않은 신뢰 경계 조회')
  }
  return { branch, pull, calls, request }
}

describe('고정 SHA bootstrap 신뢰 경계', () => {
  it('승인·workflow·checkout·현재 ref·대상 HEAD를 대조하고 게시 전마다 다시 확인한다', async () => {
    const api = fixture()
    const trusted = await trustedPublisher(api.request, REPOSITORY, ENVIRONMENT, PAYLOAD)
    expect(trusted.number).toBe(50)
    expect(api.calls).toHaveLength(2)
    await trusted.beforePublish()
    expect(api.calls).toHaveLength(4)
    api.branch.object.sha = HEAD
    await expect(trusted.beforePublish()).rejects.toThrow('ref 변경')
  })
  it.each([
    'GITHUB_SHA',
    'GITHUB_WORKFLOW_SHA',
    'REVIEW_CHECKOUT_SHA',
    'GITHUB_WORKFLOW_REF',
    'GITHUB_REF',
  ])('%s 불일치면 원격 게시 전에 중단한다', async (field) => {
    const api = fixture()
    await expect(
      trustedPublisher(api.request, REPOSITORY, { ...ENVIRONMENT, [field]: HEAD }, PAYLOAD),
    ).rejects.toThrow()
    expect(api.calls).toHaveLength(0)
  })
  it.each([
    { ...PAYLOAD.inputs, approved_sha: HEAD },
    { ...PAYLOAD.inputs, target_pr: '0' },
    { ...PAYLOAD.inputs, target_pr: '50; echo unsafe' },
    { ...PAYLOAD.inputs, target_head_sha: 'main' },
  ])('잘못된 승인 SHA·대상은 데이터로 검증하고 실행하지 않는다', async (inputs) => {
    const api = fixture()
    await expect(
      trustedPublisher(api.request, REPOSITORY, ENVIRONMENT, { inputs }),
    ).rejects.toThrow()
    expect(api.calls).toHaveLength(0)
  })
  it.each(['head', 'closed', 'base', 'ref', 'api'])(
    '사전 대조 후 %s 변경·실패도 게시 직전 중단한다',
    async (change) => {
      const api = fixture()
      const trusted = await trustedPublisher(api.request, REPOSITORY, ENVIRONMENT, PAYLOAD)
      if (change === 'head') api.pull.head.sha = SHA
      if (change === 'closed') api.pull.state = 'closed'
      if (change === 'base') api.pull.base.ref = 'other'
      if (change === 'ref') api.branch.ref = 'refs/heads/other'
      if (change === 'api')
        api.request = async () => {
          throw new Error('GitHub API 403')
        }
      // API 대역은 생성 시 참조되므로 실패 경계는 새 검증에서도 확인한다.
      if (change === 'api') {
        await expect(
          trustedPublisher(api.request, REPOSITORY, ENVIRONMENT, PAYLOAD),
        ).rejects.toThrow('403')
        return
      }
      await expect(trusted.beforePublish()).rejects.toThrow()
    },
  )
  it('자동 이벤트는 main workflow와 checkout만 허용하고 PR payload SHA는 쓰지 않는다', async () => {
    const api = fixture()
    const ref = 'refs/heads/main'
    const trusted = await trustedPublisher(
      api.request,
      REPOSITORY,
      {
        ...ENVIRONMENT,
        GITHUB_EVENT_NAME: 'workflow_run',
        GITHUB_REF: ref,
        GITHUB_WORKFLOW_REF: `fixture-owner/fixture-repo/.github/workflows/review-evidence.yml@${ref}`,
      },
      { workflow_run: { head_sha: HEAD } },
    )
    expect(trusted.number).toBeUndefined()
    expect(api.calls).toHaveLength(0)
    await expect(
      trustedPublisher(
        api.request,
        REPOSITORY,
        {
          ...ENVIRONMENT,
          GITHUB_EVENT_NAME: 'workflow_run',
        },
        {},
      ),
    ).rejects.toThrow('신뢰된 main')
  })
})
