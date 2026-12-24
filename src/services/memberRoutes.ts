import type { LoaderFunctionArgs } from 'react-router'
import { AdminAuthError } from './adminAuth'
import { parseMemberListSearch, type MemberListSearch } from '../domain/memberManagement'
import { loadAdminRouteQuery, type AdminRouteData } from './adminRouteData'
import { memberManagement, type MemberDirectory, type MemberProfile } from './memberManagement'

export type MemberRouteData = AdminRouteData<MemberDirectory | MemberProfile> & {
  memberId?: string
  inputError?: string
  search: MemberListSearch
}

const DEFAULT_SEARCH: MemberListSearch = { q: '', status: 'all' }

/** 목록 URL만 검색 계약으로 검증하고 상세의 구매 모달 query는 그대로 둔다. */
export async function loadMembersRoute({
  request,
  context,
  params,
}: LoaderFunctionArgs): Promise<MemberRouteData> {
  const memberId = params.memberId
  let search = DEFAULT_SEARCH
  let inputError: string | undefined
  if (!memberId) {
    try {
      const parameters = new URL(request.url).searchParams
      parameters.delete('sort')
      search = parseMemberListSearch(parameters)
    } catch (error) {
      inputError = error instanceof Error ? error.message : '회원 검색 조건을 확인해주세요.'
    }
  }
  const data = await loadAdminRouteQuery<MemberDirectory | MemberProfile>({
    request,
    context,
    branchSlug: params.branchSlug,
    resource: 'members',
    load: async ({ branchId, version, signal }) => {
      if (inputError) throw new RangeError(inputError)
      if (memberId) return memberManagement.find(branchId, memberId, version, signal)
      try {
        return await memberManagement.list(branchId, search, version, signal)
      } catch (error) {
        if (
          error instanceof AdminAuthError &&
          error.status === 400 &&
          error.code === 'INVALID_INPUT'
        )
          inputError = '회원 검색 조건을 확인해주세요.'
        throw error
      }
    },
    errorMessage: '회원 조회에 실패했습니다.',
  })
  return { ...data, memberId, search, inputError }
}
