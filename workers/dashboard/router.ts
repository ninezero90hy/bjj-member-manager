import { parseDashboardSearch } from '../../src/domain/adminDashboard.ts'
import { addDays, todayInSeoul } from '../../src/domain/membership.ts'
import { readAdminBranchSession, type BranchAccessDependencies } from '../auth/branch-access.ts'
import { AuthError, authJson, type AuthEnvironment } from '../auth/http.ts'
import { readAdminDashboard } from './queries.ts'

/** 날짜를 클라이언트에서 받지 않고 현재 허용 지점의 실제 홈 집계를 반환한다. */
export async function adminDashboardResponse(
  request: Request,
  environment: AuthEnvironment & { TEST_TODAY?: string },
  dependencies: BranchAccessDependencies = {},
) {
  if (environment.AUTH_ENABLED !== 'true')
    return authJson({ code: 'NOT_FOUND', message: '경로를 찾을 수 없습니다.' }, 404)
  try {
    const url = new URL(request.url)
    const match = /^\/api\/admin\/dojos\/([A-Za-z0-9_-]{1,100})\/dashboard$/.exec(url.pathname)
    if (!match) return authJson({ code: 'NOT_FOUND', message: '경로를 찾을 수 없습니다.' }, 404)
    if (request.method !== 'GET')
      return authJson({ code: 'METHOD_NOT_ALLOWED', message: '지원하지 않는 요청입니다.' }, 405, {
        Allow: 'GET',
      })
    const page = parseDashboardSearch(url.searchParams)
    const now = (dependencies.now ?? (() => new Date()))().toISOString()
    const current = await readAdminBranchSession(request, environment, match[1], {
      ...dependencies,
      now: () => new Date(now),
    })
    if (!environment.DB)
      throw new AuthError('AUTH_NOT_CONFIGURED', '홈 DB 설정을 확인해주세요.', 503)
    const today =
      environment.APP_ENV === 'test' && environment.TEST_TODAY
        ? addDays(environment.TEST_TODAY, 0)
        : todayInSeoul(new Date(now))
    return authJson(
      await readAdminDashboard(
        environment.DB,
        {
          adminId: current.session.admin.id,
          version: current.session.admin.version,
          credential: current.credential,
        },
        match[1],
        page,
        today,
        now,
      ),
    )
  } catch (error) {
    if (error instanceof AuthError)
      return authJson({ code: error.code, message: error.message }, error.status)
    if (error instanceof RangeError)
      return authJson({ code: 'INVALID_INPUT', message: '홈 조회 조건을 확인해주세요.' }, 400)
    return authJson(
      { code: 'DATABASE_UNAVAILABLE', message: '홈 집계를 확인하지 못했습니다.' },
      503,
    )
  }
}
