import type { LoaderFunctionArgs } from 'react-router'
import type { AdminDirectory } from '../domain/adminManagement'
import { parseMemberSearch } from '../domain/memberManagement'
import { adminManagement } from './adminManagement'
import { loadAdminRouteQuery, type AdminRouteData } from './adminRouteData'

export type AccountsRouteData = AdminRouteData<AdminDirectory> & { search: string }

/** 계정 목록은 기존 페이지 입력만 검증하며 회원 검색 조건을 받지 않는다. */
export function parseAccountsPage(search: URLSearchParams): number {
  if ([...search.keys()].some((key) => key !== 'page'))
    throw new RangeError('관리자 목록 조회 조건을 확인해주세요.')
  try {
    return parseMemberSearch(search).page
  } catch {
    throw new RangeError('관리자 목록 조회 조건을 확인해주세요.')
  }
}

/** 배정 지점 유무와 관계없이 총관리자 역할을 확인하고 전체 목록을 준비한다. */
export async function loadAccountsRoute({
  request,
  context,
}: LoaderFunctionArgs): Promise<AccountsRouteData> {
  const search = new URL(request.url).search
  let inputError: string | undefined
  try {
    parseAccountsPage(new URLSearchParams(search))
  } catch (error) {
    inputError = error instanceof Error ? error.message : '관리자 목록 조회 조건을 확인해주세요.'
  }
  const data = await loadAdminRouteQuery({
    request,
    context,
    scope: 'super_admin',
    resource: 'accounts',
    load: ({ signal }) => {
      if (inputError) throw new RangeError(inputError)
      return adminManagement.list(signal)
    },
    errorMessage: '관리자 정보를 처리하지 못했습니다. 다시 시도해주세요.',
  })
  return { ...data, search }
}
