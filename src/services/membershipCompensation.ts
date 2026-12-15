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
import { membershipDateRejection } from './membershipDateRejection'
import {
  parseMembershipCompensationCorrection,
  type MembershipCompensationCorrection,
} from '../domain/membershipCompensationCorrection'

const changeRoutes = {
  compensations: {
    failureCode: 'COMPENSATION_REQUEST_FAILED',
    label: '보상 연장',
    failureMessage: '보상 연장 요청을 처리하지 못했습니다.',
  },
  'compensation-corrections': {
    failureCode: 'COMPENSATION_CORRECTION_REQUEST_FAILED',
    label: '보상 정정',
    failureMessage: '보상 정정 요청을 처리하지 못했습니다.',
  },
  'session-adjustments': {
    failureCode: 'SESSION_ADJUSTMENT_REQUEST_FAILED',
    label: '남은 횟수 변경',
    failureMessage: '남은 횟수 변경을 처리하지 못했습니다.',
  },
}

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

/** 원래 보상에 연결된 별도 정정의 확정 버전을 확인한다. */
export async function saveMembershipCompensationCorrection(
  branchId: string,
  memberId: string,
  input: MembershipCompensationCorrection,
  key: string,
  csrfToken: string,
  adminVersion: number,
  signal?: AbortSignal,
) {
  await saveMembershipChange(
    branchId,
    memberId,
    'compensation-corrections',
    parseMembershipCompensationCorrection(input),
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
  path: keyof typeof changeRoutes,
  validated:
    MembershipCompensation | MembershipCompensationCorrection | MembershipSessionAdjustment,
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
    const dateRejection = membershipDateRejection(body, response.status)
    if (dateRejection) throw dateRejection
    const route = changeRoutes[path]
    const code =
      body && typeof body === 'object' && 'code' in body && typeof body.code === 'string'
        ? body.code
        : route.failureCode
    throw new AdminAuthError(code, route.failureMessage, response.status)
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
    throw new Error(`${changeRoutes[path].label} 결과를 확인할 수 없습니다.`)
}
