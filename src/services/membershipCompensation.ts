import { requestApi } from './apiRequest'
import {
  parseMembershipCompensation,
  type MembershipCompensation,
} from '../domain/membershipCompensation'
import {
  parseMembershipSessionAdjustment,
  type MembershipSessionAdjustment,
} from '../domain/membershipSessionAdjustment'
import { AdminAuthError } from './adminAuth'

/** 일수·사유를 남기는 보상 연장도 같은 확정 버전·불명확한 응답 처리 계약으로 확인한다. */
export async function saveMembershipCompensation(
  branchId: string,
  memberId: string,
  input: MembershipCompensation,
  key: string,
  csrfToken: string,
  adminVersion: number,
  signal?: AbortSignal,
) {
  await saveMembershipChange(
    branchId,
    memberId,
    'compensations',
    parseMembershipCompensation(input),
    key,
    csrfToken,
    adminVersion,
    signal,
  )
}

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
  await saveMembershipChange(
    branchId,
    memberId,
    'session-adjustments',
    parseMembershipSessionAdjustment(input),
    key,
    csrfToken,
    adminVersion,
    signal,
  )
}

async function saveMembershipChange(
  branchId: string,
  memberId: string,
  path: 'compensations' | 'session-adjustments',
  validated: MembershipCompensation | MembershipSessionAdjustment,
  key: string,
  csrfToken: string,
  adminVersion: number,
  signal?: AbortSignal,
) {
  const { response, body } = await requestApi(
    `/api/admin/dojos/${encodeURIComponent(branchId)}/members/${encodeURIComponent(memberId)}/${path}`,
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
    const fallbackCode =
      path === 'compensations' ? 'COMPENSATION_REQUEST_FAILED' : 'SESSION_ADJUSTMENT_REQUEST_FAILED'
    const code =
      body && typeof body === 'object' && 'code' in body && typeof body.code === 'string'
        ? body.code
        : fallbackCode
    const message =
      path === 'compensations'
        ? '보상 연장 요청을 처리하지 못했습니다.'
        : '남은 횟수 변경을 처리하지 못했습니다.'
    throw new AdminAuthError(code, message, response.status)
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
    throw new Error(
      path === 'compensations'
        ? '보상 연장 결과를 확인할 수 없습니다.'
        : '남은 횟수 변경 결과를 확인할 수 없습니다.',
    )
}
