import { parseMemberSnapshot } from '../domain/memberTransfer'
import { requestApi } from './apiRequest'
import { AdminAuthError } from './adminAuth'

/** 검색·페이지와 무관한 현재 지점 기본정보를 현재 관리자 권한으로 다시 조회한다. */
export async function loadMemberSnapshot(branchId: string, version: number, signal: AbortSignal) {
  const { response, body } = await requestApi(
    `/api/admin/dojos/${encodeURIComponent(branchId)}/member-export`,
    {
      signal,
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'X-Bjj-Request': '1', 'X-Bjj-Admin-Version': String(version) },
    },
  )
  if (!response.ok) {
    const code =
      body && typeof body === 'object' && 'code' in body && typeof body.code === 'string'
        ? body.code
        : 'EXPORT_FAILED'
    throw new AdminAuthError(
      code,
      '회원 내보내기에 실패했습니다. 현재 지점 권한과 최대 500명 조건을 확인해주세요.',
      response.status,
    )
  }
  return parseMemberSnapshot(body, branchId)
}
