import { requestApi } from './apiRequest'
import {
  parseMembershipAdjustment,
  type MembershipAdjustment,
} from '../domain/membershipAdjustment'
import { parsePurchaseInput, type PurchaseInput } from '../domain/membershipPurchase'
import { AdminAuthError } from './adminAuth'
import { membershipDateRejection } from './membershipDateRejection'

/** 서버가 계산한 구매 저장의 지점·회원·확정 버전을 확인하고 불명확한 응답은 재확인 대상으로 남긴다. */
export async function saveMembershipPurchase(
  branchId: string,
  memberId: string,
  input: PurchaseInput,
  key: string,
  csrfToken: string,
  adminVersion: number,
  signal?: AbortSignal,
) {
  const validated = parsePurchaseInput(input)
  const { response, body } = await requestApi(
    `/api/admin/dojos/${encodeURIComponent(branchId)}/members/${encodeURIComponent(memberId)}/purchases`,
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
        : 'PURCHASE_REQUEST_FAILED'
    throw new AdminAuthError(code, '구매 요청을 처리하지 못했습니다.', response.status)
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
    throw new Error('구매 확정 결과를 확인할 수 없습니다.')
}

/** 사유를 남기는 직접 기간 변경도 같은 확정 버전·불명확한 응답 처리 계약으로 확인한다. */
export async function saveMembershipAdjustment(
  branchId: string,
  memberId: string,
  input: MembershipAdjustment,
  key: string,
  csrfToken: string,
  adminVersion: number,
  signal?: AbortSignal,
) {
  const validated = parseMembershipAdjustment(input)
  const { response, body } = await requestApi(
    `/api/admin/dojos/${encodeURIComponent(branchId)}/members/${encodeURIComponent(memberId)}/membership-schedule`,
    {
      method: 'PATCH',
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
        : 'ADJUSTMENT_REQUEST_FAILED'
    throw new AdminAuthError(code, '기간 조정 요청을 처리하지 못했습니다.', response.status)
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
    throw new Error('기간 조정 결과를 확인할 수 없습니다.')
}
