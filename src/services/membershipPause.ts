import { requestApi } from './apiRequest'
import { parseMembershipPause, type MembershipPauseInput } from '../domain/membershipPause'
import { AdminAuthError } from './adminAuth'
import { membershipDateRejection } from './membershipDateRejection'

/** 날짜·선택 사유를 남기는 휴회 등록도 같은 확정 버전·불명확한 응답 처리 계약으로 확인한다. */
export async function saveMembershipPause(
  branchId: string,
  memberId: string,
  input: MembershipPauseInput,
  key: string,
  csrfToken: string,
  adminVersion: number,
  signal?: AbortSignal,
) {
  const validated = parseMembershipPause(input)
  const { response, body } = await requestApi(
    `/api/admin/dojos/${encodeURIComponent(branchId)}/members/${encodeURIComponent(memberId)}/pauses`,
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
    const dateRejection = membershipDateRejection(body, response.status)
    if (dateRejection) throw dateRejection
    const code =
      body && typeof body === 'object' && 'code' in body && typeof body.code === 'string'
        ? body.code
        : 'PAUSE_REQUEST_FAILED'
    throw new AdminAuthError(code, '휴회 등록 요청을 처리하지 못했습니다.', response.status)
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
    throw new Error('휴회 등록 결과를 확인할 수 없습니다.')
}
