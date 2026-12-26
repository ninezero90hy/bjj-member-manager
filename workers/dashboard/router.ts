import { parseDashboardExpiryDays, parseDashboardSearch } from '../../src/domain/adminDashboard.ts'
import { addDays, todayInSeoul } from '../../src/domain/membership.ts'
import { assertSessionCsrf } from '../auth/access.ts'
import { readAdminBranchSession, type BranchAccessDependencies } from '../auth/branch-access.ts'
import { AuthError, authJson, isRecord, readAuthBody, type AuthEnvironment } from '../auth/http.ts'
import { readDashboardExpiryDays, saveDashboardExpiryDays } from './expiry-settings.ts'
import { readAdminDashboard } from './queries.ts'

/** 날짜를 클라이언트에서 받지 않고 허용 지점의 홈 집계와 기간 설정을 처리한다. */
export async function adminDashboardResponse(
  request: Request,
  environment: AuthEnvironment & { TEST_TODAY?: string },
  dependencies: BranchAccessDependencies = {},
) {
  if (environment.AUTH_ENABLED !== 'true')
    return authJson({ code: 'NOT_FOUND', message: '경로를 찾을 수 없습니다.' }, 404)
  const url = new URL(request.url)
  const match = /^\/api\/admin\/dojos\/([A-Za-z0-9_-]{1,100})\/dashboard(\/expiry-settings)?$/.exec(
    url.pathname,
  )
  if (!match) return authJson({ code: 'NOT_FOUND', message: '경로를 찾을 수 없습니다.' }, 404)
  const branchId = match[1]
  const settings = !!match[2]
  const writing = settings && request.method === 'PUT'
  try {
    if (request.method !== 'GET' && !writing)
      return authJson({ code: 'METHOD_NOT_ALLOWED', message: '지원하지 않는 요청입니다.' }, 405, {
        Allow: settings ? 'GET, PUT' : 'GET',
      })
    if (settings && url.search) throw new RangeError('기간 설정 요청 조건을 확인해주세요.')
    parseDashboardSearch(url.searchParams)
    const now = (dependencies.now ?? (() => new Date()))().toISOString()
    const current = await readAdminBranchSession(request, environment, branchId, {
      ...dependencies,
      now: () => new Date(now),
    })
    if (!environment.DB)
      throw new AuthError('AUTH_NOT_CONFIGURED', '홈 DB 설정을 확인해주세요.', 503)
    const actor = {
      adminId: current.session.admin.id,
      version: current.session.admin.version,
      credential: current.credential,
    }
    if (writing) {
      await assertSessionCsrf(request, actor.credential)
      const body = await readAuthBody(request)
      if (!isRecord(body) || Object.keys(body).length !== 1) throw new RangeError('잘못된 설정')
      const days = parseDashboardExpiryDays(body.days)
      const key = request.headers.get('Idempotency-Key') ?? ''
      return authJson(
        await saveDashboardExpiryDays(environment.DB, actor, branchId, days, key, now),
      )
    }
    if (settings) {
      const days = await readDashboardExpiryDays(
        environment.DB.withSession('first-primary'),
        actor,
        branchId,
        now,
      )
      return authJson({ branchId, days })
    }
    const today =
      environment.APP_ENV === 'test' && environment.TEST_TODAY
        ? addDays(environment.TEST_TODAY, 0)
        : todayInSeoul(new Date(now))
    return authJson(await readAdminDashboard(environment.DB, actor, branchId, today, now))
  } catch (error) {
    if (error instanceof AuthError)
      return authJson({ code: error.code, message: error.message }, error.status)
    if (error instanceof RangeError) {
      const message = settings
        ? '만료 예정 기간 설정을 확인해주세요.'
        : '홈 조회 조건을 확인해주세요.'
      return authJson({ code: 'INVALID_INPUT', message }, 400)
    }
    const message = settings
      ? '만료 예정 기간 설정을 확인하지 못했습니다.'
      : '홈 집계를 확인하지 못했습니다.'
    return authJson({ code: 'DATABASE_UNAVAILABLE', message }, 503)
  }
}
