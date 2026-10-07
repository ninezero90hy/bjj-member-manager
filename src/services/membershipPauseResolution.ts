import {
  parseMembershipPauseResolution,
  type MembershipPauseResolutionInput,
} from '../domain/membershipPauseResolution'
import { AdminAuthError } from './adminAuth'

/** 날짜·선택 사유를 남기는 휴회 취소·복귀도 같은 확정 버전·불명확한 응답 처리 계약으로 확인한다. */
export async function saveMembershipPauseResolution(
  branchId: string,
  memberId: string,
  pauseId: string,
  action: 'cancel' | 'return',
  input: MembershipPauseResolutionInput,
  key: string,
  csrfToken: string,
  adminVersion: number,
  signal?: AbortSignal,
) {
  const validated = parseMembershipPauseResolution(input)
  const response = await fetch(
    `/api/admin/dojos/${encodeURIComponent(branchId)}/members/${encodeURIComponent(memberId)}/pauses/${encodeURIComponent(pauseId)}/${action}`,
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
  const body: unknown = await response.json().catch(() => undefined)
  if (!response.ok) {
    const code =
      body && typeof body === 'object' && 'code' in body && typeof body.code === 'string'
        ? body.code
        : 'PAUSE_RESOLUTION_REQUEST_FAILED'
    throw new AdminAuthError(code, '휴회 취소·복귀 요청을 처리하지 못했습니다.', response.status)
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
    body.version !== input.memberVersion + 1
  )
    throw new Error('휴회 취소·복귀 결과를 확인할 수 없습니다.')
}
