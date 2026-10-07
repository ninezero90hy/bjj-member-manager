import { rotateDeviceCredential } from './credentials.ts'
import { parseMemberSearch } from '../../src/domain/memberManagement.ts'
import { parseDeviceName, parseDeviceVersion } from '../../src/domain/kioskDevice.ts'
import { assertSessionCsrf } from '../auth/access.ts'
import { readAdminBranchSession, type BranchAccessDependencies } from '../auth/branch-access.ts'
import { AuthError, authJson, readAuthBody, type AuthEnvironment } from '../auth/http.ts'
import { createDeviceStore } from './store.ts'

/** 기기 조회·변경 전에 현재 지점 권한·Origin·CSRF를 검사한다. */
export async function deviceManagementResponse(
  request: Request,
  environment: AuthEnvironment,
  dependencies: BranchAccessDependencies = {},
): Promise<Response> {
  try {
    const url = new URL(request.url)
    const match =
      /^\/api\/admin\/dojos\/([A-Za-z0-9_-]{1,100})\/kiosk-devices(?:\/([A-Za-z0-9_-]{1,100})(\/credentials)?)?$/.exec(
        url.pathname,
      )
    if (!match) return authJson({ code: 'NOT_FOUND', message: '경로를 찾을 수 없습니다.' }, 404)
    const methods = (() => {
      if (match[3]) return ['PUT']
      if (match[2]) return ['DELETE']
      return ['GET', 'POST']
    })()
    if (!methods.includes(request.method))
      return authJson({ code: 'METHOD_NOT_ALLOWED', message: '지원하지 않는 요청입니다.' }, 405, {
        Allow: methods.join(', '),
      })
    if (
      (request.method !== 'GET' && [...url.searchParams].length) ||
      [...url.searchParams.keys()].some((key) => key !== 'page')
    )
      throw new AuthError('INVALID_INPUT', '기기 요청 조건을 확인해주세요.')
    const current = await readAdminBranchSession(request, environment, match[1], dependencies)
    if (!environment.DB)
      throw new AuthError('AUTH_NOT_CONFIGURED', '기기 데이터베이스 설정을 확인해주세요.', 503)
    const actor = {
      adminId: current.session.admin.id,
      version: current.session.admin.version,
      credential: current.credential,
    }
    const now = (dependencies.now ?? (() => new Date()))().toISOString()
    const store = createDeviceStore(environment.DB)
    if (request.method === 'GET')
      return authJson(
        await store.list(actor, match[1], parseMemberSearch(url.searchParams).page, now),
      )
    await assertSessionCsrf(request, current.credential)
    const body = await readAuthBody(request)
    const key = request.headers.get('Idempotency-Key') ?? ''
    if (match[3])
      return authJson(
        await rotateDeviceCredential(environment.DB, actor, match[1], match[2], body, key, now),
      )
    if (match[2])
      return authJson(
        await store.revoke(actor, match[1], match[2], parseDeviceVersion(body), key, now),
      )
    return authJson(await store.register(actor, match[1], parseDeviceName(body), key, now), 201)
  } catch (error) {
    if (error instanceof AuthError)
      return authJson({ code: error.code, message: error.message }, error.status)
    if (error instanceof RangeError)
      return authJson({ code: 'INVALID_INPUT', message: '기기 입력을 확인해주세요.' }, 400)
    return authJson(
      {
        code: 'DATABASE_UNAVAILABLE',
        message: '기기 저장 결과를 확인하지 못했습니다. 같은 요청으로 다시 확인해주세요.',
      },
      503,
    )
  }
}
