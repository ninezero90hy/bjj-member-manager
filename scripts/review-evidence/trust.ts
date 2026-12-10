import { objectValue } from './contracts.ts'
import { readPull, repositoryPath } from './github.ts'
import type { GithubRequest } from './github.ts'
import type { EvidenceRepository } from './contracts.ts'

const SHA = /^[a-f0-9]{40}$/
const WORKFLOW_PATH = '.github/workflows/review-evidence.yml'
const REPAIR_REF = 'refs/heads/cod98-review-evidence-status'

/** 실행 workflow·checkout·현재 ref를 대조한다. 입력 SHA 자체는 QA 승인 증명이 아니다. */
export async function trustedPublisher(
  request: GithubRequest,
  repository: EvidenceRepository,
  environment: NodeJS.ProcessEnv,
  payload: unknown,
) {
  const dispatch = environment.GITHUB_EVENT_NAME === 'workflow_dispatch'
  const ref = environment.GITHUB_REF ?? ''
  const revision = environment.GITHUB_SHA ?? ''
  const workflowRef = `${repository.owner}/${repository.name}/${WORKFLOW_PATH}@${ref}`
  if (
    !SHA.test(revision) ||
    environment.GITHUB_WORKFLOW_SHA !== revision ||
    environment.GITHUB_WORKFLOW_REF !== workflowRef ||
    environment.REVIEW_CHECKOUT_SHA !== revision
  )
    throw new Error('실행 workflow·checkout SHA 불일치')
  if (ref !== 'refs/heads/main' && (!dispatch || ref !== REPAIR_REF))
    throw new Error('신뢰된 main 또는 승인 후보 ref 필요')
  if (!dispatch) return { beforePublish: async () => {} }
  const inputs = objectValue(objectValue(payload).inputs)
  if (inputs.approved_sha !== revision) throw new Error('승인 SHA와 실행 SHA 불일치')
  const number = typeof inputs.target_pr === 'string' ? Number(inputs.target_pr) : NaN
  if (
    !Number.isSafeInteger(number) ||
    number <= 0 ||
    typeof inputs.target_head_sha !== 'string' ||
    !SHA.test(inputs.target_head_sha)
  )
    throw new Error('bootstrap 대상 PR·HEAD 필요')
  const beforePublish = async () => {
    const branch = objectValue(
      await request(`${repositoryPath(repository)}/git/ref/${ref.slice('refs/'.length)}`),
    )
    if (branch.ref !== ref || objectValue(branch.object).sha !== revision)
      throw new Error('승인 후 실행 ref 변경: bootstrap 중단')
    const pull = await readPull(request, repository, number)
    if (pull.headSha !== inputs.target_head_sha || pull.state !== 'open' || pull.baseRef !== 'main')
      throw new Error('승인 후 대상 PR HEAD·상태 변경: bootstrap 중단')
  }
  await beforePublish()
  return { number, beforePublish }
}
