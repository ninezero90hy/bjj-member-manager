import { requestApi } from './apiRequest'
import {
  parseMembershipSessionAdjustment,
  type MembershipSessionAdjustment,
} from '../domain/membershipSessionAdjustment'
import { AdminAuthError } from './adminAuth'
/** 남은 횟수 변경도 동일 요청의 확정 영수증과 최신 버전을 대조한다. */
export async function saveMembershipSessionAdjustment(
  branchId: string,
  memberId: string,
  input: MembershipSessionAdjustment,
  key: string,
  csrfToken: string,
  adminVersion: number,
  signal?: AbortSignal,
) {
  const validated = parseMembershipSessionAdjustment(input)
  const { response, body } = await requestApi(
    `/api/admin/dojos/${encodeURIComponent(branchId)}/members/${encodeURIComponent(memberId)}/session-adjustments`,
    {
      method: 'POST',
      signal,
      credentials: 'same-origin',
      cache: 'no-store',
      headers: {
        'Content-Type': 'application/json',
        'X-Bjj-Request': '1',
        'X-Bjj-Admin-Version': String(adminVersion),
        'X-CSRF-Token': csrfToken,
        'Idempotency-Key': key,
      },
      body: JSON.stringify(validated),
    },
  )

  if (!response.ok) {
    const code =
      body && typeof body === 'object' && 'code' in body && typeof body.code === 'string'
        ? body.code
        : 'SESSION_ADJUSTMENT_REQUEST_FAILED'
    throw new AdminAuthError(code, '남은 횟수 변경을 처리하지 못했습니다.', response.status)
  }
  if (
    body === null ||
    typeof body !== 'object' ||
    Array.isArray(body) ||
    !('branchId' in body) ||
    body.branchId !== branchId ||
    !('targetId' in body) ||
    body.targetId !== memberId ||
    !('version' in body) ||
    body.version !== validated.memberVersion + 1
  )
    throw new Error('남은 횟수 변경 결과를 확인할 수 없습니다.')
}
