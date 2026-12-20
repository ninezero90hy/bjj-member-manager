import type { D1Database } from '@cloudflare/workers-types'
import type { MemberActor } from '../members/registration.ts'
import { AuthError } from '../auth/http.ts'
import { commitBusinessMutation } from '../business/mutation.ts'
import { readMembershipForMutation } from './current.ts'

/** 보상 저장은 종료하고, 확정된 기존 요청의 재확인만 같은 입력으로 허용한다. */
export async function replayRetiredMembershipWrite(
  database: D1Database,
  actor: MemberActor,
  dojoId: string,
  memberId: string,
  key: string,
  now: string,
  operation: 'membership_compensation' | 'membership_compensation_correction',
  input: { memberVersion: number },
) {
  const snapshot = await readMembershipForMutation(database, actor, dojoId, memberId, key, now)
  if (!snapshot.replay)
    throw new AuthError('CONFLICT', '회원 상세의 이용기간 변경에서 다시 처리해 주세요.', 409)
  return commitBusinessMutation(
    database,
    actor,
    dojoId,
    key,
    now,
    operation,
    { memberId, ...input },
    { branchId: dojoId, targetId: memberId, version: input.memberVersion + 1 },
    { sql: '0', bindings: [] },
    () => [],
  )
}
