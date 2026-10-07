import { parseMemberRegistration, parseMemberSearch } from '../../src/domain/memberManagement.ts'
import { addDays, todayInSeoul } from '../../src/domain/membership.ts'
import { assertSessionCsrf } from '../auth/access.ts'
import { readAdminBranchSession, type BranchAccessDependencies } from '../auth/branch-access.ts'
import { AuthError, authJson, readAuthBody, type AuthEnvironment } from '../auth/http.ts'
import { createMemberRegistrationStore } from './registration.ts'
import { createMemberQueryStore } from './queries.ts'

type MemberDependencies = BranchAccessDependencies & {
  registration?: ReturnType<typeof createMemberRegistrationStore>
  queries?: ReturnType<typeof createMemberQueryStore>
}

/** 현재 지점 권한으로 인증 회원을 검색하며 등록은 CSRF·원자적 저장까지 검사한다. */
export async function memberManagementResponse(
  request: Request,
  environment: AuthEnvironment & { TEST_TODAY?: string },
  dependencies: MemberDependencies = {},
): Promise<Response> {
  try {
    const url = new URL(request.url)
    const match = /^\/api\/admin\/dojos\/([A-Za-z0-9_-]{1,100})\/members$/.exec(url.pathname)
    if (!match) return authJson({ code: 'NOT_FOUND', message: '경로를 찾을 수 없습니다.' }, 404)
    if (request.method !== 'POST' && request.method !== 'GET')
      return authJson({ code: 'METHOD_NOT_ALLOWED', message: '지원하지 않는 요청입니다.' }, 405, {
        Allow: 'GET, POST',
      })
    if (request.method === 'POST' && [...url.searchParams].length)
      throw new AuthError('INVALID_INPUT', '지원하지 않는 요청 조건입니다.')
    const branchId = match[1]
    const current = await readAdminBranchSession(request, environment, branchId, dependencies)
    const now = (dependencies.now ?? (() => new Date()))().toISOString()
    const actor = {
      adminId: current.session.admin.id,
      version: current.session.admin.version,
      credential: current.credential,
    }
    if (request.method === 'GET') {
      const queries =
        dependencies.queries ??
        (environment.DB ? createMemberQueryStore(environment.DB) : undefined)
      if (!queries)
        throw new AuthError('AUTH_NOT_CONFIGURED', '회원 데이터베이스 설정을 확인해주세요.', 503)
      const today =
        environment.APP_ENV === 'test' && environment.TEST_TODAY
          ? addDays(environment.TEST_TODAY, 0)
          : todayInSeoul()
      return authJson(
        await queries.list(actor, branchId, parseMemberSearch(url.searchParams), today, now),
      )
    }
    await assertSessionCsrf(request, current.credential)
    const registration =
      dependencies.registration ??
      (environment.DB ? createMemberRegistrationStore(environment.DB) : undefined)
    if (!registration)
      throw new AuthError('AUTH_NOT_CONFIGURED', '회원 데이터베이스 설정을 확인해주세요.', 503)
    const input = parseMemberRegistration(await readAuthBody(request))
    return authJson(
      {
        member: await registration.register(
          actor,
          branchId,
          input,
          request.headers.get('Idempotency-Key') ?? '',
          now,
        ),
      },
      201,
    )
  } catch (error) {
    if (error instanceof AuthError)
      return authJson({ code: error.code, message: error.message }, error.status)
    if (error instanceof RangeError)
      return authJson(
        { code: 'INVALID_INPUT', message: '회원 입력·검색 조건을 확인해주세요.' },
        400,
      )
    return authJson(
      {
        code: 'DATABASE_UNAVAILABLE',
        message: '회원 저장 결과를 확인하지 못했습니다. 같은 요청으로 다시 확인해주세요.',
      },
      503,
    )
  }
}
