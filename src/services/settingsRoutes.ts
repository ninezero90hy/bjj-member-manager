import type { LoaderFunctionArgs } from 'react-router'
import { parseMemberSearch } from '../domain/memberManagement'
import { adminSession } from './adminSession'
import { loadAdminRouteQuery, type AdminRouteData } from './adminRouteData'
import { productManagement } from './productManagement'
import { deviceManagement } from './deviceManagement'

type SettingsRouteQuery = {
  resource: 'products' | 'devices'
  page: number
  revision: number
}
export type SettingsRouteData = { queryKey: string } & (
  | AdminRouteData<never>
  | (AdminRouteData<Awaited<ReturnType<typeof productManagement.list>>> &
      SettingsRouteQuery & { resource: 'products' })
  | (AdminRouteData<Awaited<ReturnType<typeof deviceManagement.list>>> &
      SettingsRouteQuery & { resource: 'devices' })
)

/** 각 목록의 페이지·조회 세대는 주소 이동 없이 해당 fetcher 결과만 구분한다. */
export function settingsRouteSearch({ resource, page, revision }: SettingsRouteQuery): string {
  return new URLSearchParams({
    resource,
    page: String(page),
    revision: String(revision),
  }).toString()
}

function parseRouteQuery(search: URLSearchParams): SettingsRouteQuery {
  if (
    [...search.keys()].some(
      (key) => !['resource', 'page', 'revision'].includes(key) || search.getAll(key).length !== 1,
    )
  )
    throw new RangeError('설정 조회 조건을 확인해주세요.')
  const resource = search.get('resource')
  if (resource !== 'products' && resource !== 'devices')
    throw new RangeError('설정 조회 조건을 확인해주세요.')
  const revision = search.get('revision') ?? '0'
  if (!/^(0|[1-9]\d*)$/.test(revision) || !Number.isSafeInteger(Number(revision)))
    throw new RangeError('설정 조회 조건을 확인해주세요.')
  const page = parseMemberSearch(new URLSearchParams({ page: search.get('page') ?? '1' })).page
  return { resource, page, revision: Number(revision) }
}

/** 최초 진입은 범위만 확인하고 두 목록은 독립 fetcher에서 기존 API로 읽는다. */
export async function loadSettingsRoute({
  request,
  params,
}: LoaderFunctionArgs): Promise<SettingsRouteData> {
  const state = await adminSession.ready(request.signal)
  const search = new URL(request.url).searchParams
  const metadata = { epoch: state.epoch, queryKey: search.toString() }
  if (state.mode !== 'authenticated' || !state.session) return metadata
  const branch = state.session.dojos.find((candidate) => candidate.slug === params.branchSlug)
  if (!branch) return metadata
  const scoped = { ...metadata, branchId: branch.id }
  if (search.size === 0) return scoped
  let query: SettingsRouteQuery
  try {
    query = parseRouteQuery(search)
  } catch (error) {
    return {
      ...scoped,
      error: error instanceof Error ? error.message : '설정 조회 조건을 확인해주세요.',
    }
  }
  const details = { ...query, queryKey: settingsRouteSearch(query) }
  const options = {
    request,
    branchSlug: params.branchSlug,
    resource: `settings-${query.resource}`,
    errorMessage: '설정 목록을 불러오지 못했습니다. 다시 확인해주세요.',
  }
  if (query.resource === 'products') {
    const data = await loadAdminRouteQuery({
      ...options,
      load: ({ branchId, version, signal }) =>
        productManagement.list(branchId, query.page, version, signal),
    })
    return { ...data, ...details, resource: 'products' }
  }
  const data = await loadAdminRouteQuery({
    ...options,
    load: ({ branchId, version, signal }) =>
      deviceManagement.list(branchId, query.page, version, signal),
  })
  return { ...data, ...details, resource: 'devices' }
}
