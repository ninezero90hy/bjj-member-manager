import {
  AuthError,
  authConfiguration,
  assertRequestOrigin,
  readAuthBody,
  readAuthCookie,
  authCookie,
  authJson,
  type AuthEnvironment,
} from '../auth/http.ts'
import { requireDeviceIdentity } from './access.ts'
import { KIOSK_ATTENDANCE_CLOCK_HEADER } from '../../src/domain/kioskAttendance.ts'
import { DEVICE_COOKIE, DEVICE_COOKIE_LIFETIME_SECONDS, deviceCookieRefresh } from './cookie.ts'
/** 관리자 세션과 분리된 기기 쿠키를 설정하고 현재 primary 기기 권한만 최소 응답으로 제공한다. */
export async function kioskSessionResponse(
  request: Request,
  environment: AuthEnvironment,
  fixedNow?: string,
): Promise<Response> {
  const now = fixedNow ?? new Date().toISOString()
  try {
    const url = new URL(request.url)
    if (url.pathname !== '/api/kiosk/session')
      return authJson({ code: 'NOT_FOUND', message: '경로를 찾을 수 없습니다.' }, 404)
    if (!['GET', 'POST', 'DELETE'].includes(request.method))
      return authJson({ code: 'METHOD_NOT_ALLOWED', message: '지원하지 않는 요청입니다.' }, 405, {
        Allow: 'GET, POST, DELETE',
      })
    const configuration = authConfiguration(environment)
    assertRequestOrigin(request, configuration)
    if (
      [...url.searchParams.keys()].some((key) => key !== 'branchId') ||
      url.searchParams.getAll('branchId').length > 1
    )
      throw new AuthError('INVALID_INPUT', '기기 요청을 확인해주세요.')
    const branchId = url.searchParams.get('branchId')
    if (branchId !== null && !/^[A-Za-z0-9_-]{1,100}$/.test(branchId))
      throw new AuthError('INVALID_INPUT', '지점을 확인해주세요.')
    if (request.method === 'DELETE')
      return authJson({ disconnected: true }, 200, {
        'Set-Cookie': authCookie(DEVICE_COOKIE, '', configuration, 0),
      })
    if (!environment.DB)
      throw new AuthError('AUTH_NOT_CONFIGURED', '기기 인증 설정을 확인해주세요.', 503)
    const credential = await (async () => {
      if (request.method === 'GET') return readAuthCookie(request, DEVICE_COOKIE, configuration)
      const body = await readAuthBody(request)
      if (
        Object.keys(body).some((key) => key !== 'credential') ||
        typeof body.credential !== 'string'
      )
        throw new AuthError('INVALID_INPUT', '기기 자격 증명을 확인해주세요.')
      return body.credential
    })()
    const identity = await requireDeviceIdentity(
      environment.DB,
      credential ?? '',
      now,
      branchId ?? undefined,
    )
    return authJson(
      {
        ...identity,
        expiresAt: new Date(Date.parse(now) + DEVICE_COOKIE_LIFETIME_SECONDS * 1000).toISOString(),
      },
      200,
      {
        ...deviceCookieRefresh(credential ?? '', configuration),
        [KIOSK_ATTENDANCE_CLOCK_HEADER]: fixedNow ?? new Date().toISOString(),
      },
    )
  } catch (error) {
    if (error instanceof AuthError)
      return authJson({ code: error.code, message: error.message }, error.status)
    return authJson(
      {
        code: 'DATABASE_UNAVAILABLE',
        message: '기기 연결 상태를 확인하지 못했습니다. 다시 시도해주세요.',
      },
      503,
    )
  }
}
