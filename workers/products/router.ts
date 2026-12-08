import { PRODUCT_TERMS_HEADER } from '../../src/domain/productManagement.ts'
import { UNLIMITED_WEEKLY_ATTENDANCE_DAYS } from '../../src/domain/membershipProductTerms.ts'
import { parseMemberSearch } from '../../src/domain/memberManagement.ts'
import { assertSessionCsrf } from '../auth/access.ts'
import { readAdminBranchSession, type BranchAccessDependencies } from '../auth/branch-access.ts'
import { AuthError, authJson, type AuthEnvironment } from '../auth/http.ts'
import { createProductStore } from './store.ts'
import { readCurrentBusinessInput } from '../business/input.ts'

/** 상품 조회·변경 전에 현재 지점 권한·Origin·CSRF를 검사한다. */
export async function productManagementResponse(
  request: Request,
  environment: AuthEnvironment,
  dependencies: BranchAccessDependencies = {},
): Promise<Response> {
  try {
    const url = new URL(request.url)
    const match =
      /^\/api\/admin\/dojos\/([A-Za-z0-9_-]{1,100})\/products(?:\/([A-Za-z0-9_-]{1,100}))?$/.exec(
        url.pathname,
      )
    if (!match) return authJson({ code: 'NOT_FOUND', message: '경로를 찾을 수 없습니다.' }, 404)
    const methods = match[2] ? ['PATCH'] : ['GET', 'POST']
    if (!methods.includes(request.method))
      return authJson({ code: 'METHOD_NOT_ALLOWED', message: '지원하지 않는 요청입니다.' }, 405, {
        Allow: methods.join(', '),
      })
    if (
      (request.method !== 'GET' && [...url.searchParams].length) ||
      [...url.searchParams.keys()].some((key) => key !== 'page')
    )
      throw new AuthError('INVALID_INPUT', '상품 요청 조건을 확인해주세요.')
    const current = await readAdminBranchSession(request, environment, match[1], dependencies)
    if (!environment.DB)
      throw new AuthError('AUTH_NOT_CONFIGURED', '상품 데이터베이스 설정을 확인해주세요.', 503)
    const actor = {
      adminId: current.session.admin.id,
      version: current.session.admin.version,
      credential: current.credential,
    }
    const now = (dependencies.now ?? (() => new Date()))().toISOString()
    const store = createProductStore(environment.DB)
    if (request.method === 'GET') {
      parseMemberSearch(url.searchParams)
      const result = await store.list(actor, match[1], now)
      if (request.headers.get(PRODUCT_TERMS_HEADER) === '1') return authJson(result)
      const products = result.products
        .filter((product) => product.type === 'months')
        .filter((product) => product.weeklyAttendanceDays === UNLIMITED_WEEKLY_ATTENDANCE_DAYS)
        .map(({ id, branchId, name, durationMonths, isActive, salesTerms, version }) => ({
          id,
          branchId,
          name,
          durationMonths,
          isActive,
          salesTerms,
          version,
        }))
      return authJson({ ...result, products })
    }
    await assertSessionCsrf(request, current.credential)
    const body = await readCurrentBusinessInput(request)
    const key = request.headers.get('Idempotency-Key') ?? ''
    if (match[2]) return authJson(await store.edit(actor, match[1], match[2], body, key, now))
    return authJson(await store.create(actor, match[1], body, key, now), 201)
  } catch (error) {
    if (error instanceof AuthError)
      return authJson({ code: error.code, message: error.message }, error.status)
    if (error instanceof RangeError)
      return authJson({ code: 'INVALID_INPUT', message: '상품 입력을 확인해주세요.' }, 400)
    return authJson(
      {
        code: 'DATABASE_UNAVAILABLE',
        message: '상품 저장 결과를 확인하지 못했습니다. 같은 요청으로 다시 확인해주세요.',
      },
      503,
    )
  }
}
