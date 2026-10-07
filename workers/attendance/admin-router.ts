import { parseAttendanceSearch } from '../../src/domain/adminAttendance.ts'
import { addDays, todayInSeoul } from '../../src/domain/membership.ts'
import { readAdminBranchSession, type BranchAccessDependencies } from '../auth/branch-access.ts'
import { AuthError, authJson, type AuthEnvironment } from '../auth/http.ts'
import { readAdminAttendance } from './admin-queries.ts'

/** 인증 환경의 날짜별·회원별 출석만 현재 허용 지점에서 조회한다. */
export async function adminAttendanceResponse(
  request: Request,
  environment: AuthEnvironment & { TEST_TODAY?: string },
  dependencies: BranchAccessDependencies = {},
): Promise<Response> {
  if (environment.AUTH_ENABLED !== 'true')
    return authJson({ code: 'NOT_FOUND', message: '경로를 찾을 수 없습니다.' }, 404)
  try {
    const url = new URL(request.url)
    const match =
      /^\/api\/admin\/dojos\/([A-Za-z0-9_-]{1,100})\/(?:members\/([A-Za-z0-9_-]{1,100})\/)?attendances$/.exec(
        url.pathname,
      )
    if (!match) return authJson({ code: 'NOT_FOUND', message: '경로를 찾을 수 없습니다.' }, 404)
    if (request.method !== 'GET')
      return authJson({ code: 'METHOD_NOT_ALLOWED', message: '조회 전용입니다.' }, 405, {
        Allow: 'GET',
      })
    const current = await readAdminBranchSession(request, environment, match[1], dependencies)
    if (!environment.DB)
      throw new AuthError('AUTH_NOT_CONFIGURED', '출석 DB 설정을 확인해주세요.', 503)
    const now = (dependencies.now ?? (() => new Date()))().toISOString()
    const today =
      environment.APP_ENV === 'test' && environment.TEST_TODAY
        ? addDays(environment.TEST_TODAY, 0)
        : todayInSeoul(new Date(now))
    const search = parseAttendanceSearch(url.searchParams, match[2], today)
    return authJson(
      await readAdminAttendance(
        environment.DB,
        {
          adminId: current.session.admin.id,
          version: current.session.admin.version,
          credential: current.credential,
        },
        match[1],
        match[2] ?? null,
        search.date,
        search.page,
        today,
        now,
      ),
    )
  } catch (error) {
    if (error instanceof AuthError)
      return authJson({ code: error.code, message: error.message }, error.status)
    if (error instanceof RangeError)
      return authJson({ code: 'INVALID_INPUT', message: '출석 입력을 확인해주세요.' }, 400)
    return authJson(
      { code: 'DATABASE_UNAVAILABLE', message: '출석 결과를 확인하지 못했습니다.' },
      503,
    )
  }
}
