import { selectKioskMember } from './selection.ts'
import { addDays, isKioskAttendanceClosed, seoulDateAt } from '../../src/domain/membership.ts'
import {
  AuthError,
  authConfiguration,
  assertRequestOrigin,
  readAuthBody,
  readAuthCookie,
  authJson,
  type AuthEnvironment,
} from '../auth/http.ts'
import { DEVICE_COOKIE, deviceCookieRefresh } from '../devices/cookie.ts'
import { requireDeviceIdentity } from '../devices/access.ts'
import { lookupKioskCandidates } from './lookups.ts'
import {
  KIOSK_ATTENDANCE_CLOCK_HEADER,
  KIOSK_CLOSED_MESSAGE,
} from '../../src/domain/kioskAttendance.ts'
import { IDEMPOTENCY_KEY_PATTERN } from '../business/mutation.ts'
const KIOSK_BODY_BYTES = 4096
/** 등록 기기의 쿠키·정확한 출처·URL 지점을 검사한 후 POST 본문의 네 자리만 조회한다. */
export async function kioskLookupResponse(
  request: Request,
  environment: AuthEnvironment & { TEST_TODAY?: string },
  now = new Date().toISOString(),
): Promise<Response> {
  try {
    const url = new URL(request.url)
    const selecting = url.pathname === '/api/kiosk/member-selections'
    if (url.pathname !== '/api/kiosk/member-lookups' && !selecting)
      return authJson({ code: 'NOT_FOUND', message: '경로를 찾을 수 없습니다.' }, 404)
    if (request.method !== 'POST')
      return authJson({ code: 'METHOD_NOT_ALLOWED', message: 'POST 요청을 사용해주세요.' }, 405, {
        Allow: 'POST',
      })
    const configuration = authConfiguration(environment)
    assertRequestOrigin(request, configuration)
    const branchId = url.searchParams.get('branchId')
    if (!branchId || !/^[A-Za-z0-9_-]{1,100}$/.test(branchId) || url.searchParams.size !== 1)
      throw new AuthError('INVALID_INPUT', '지점을 확인해주세요.')
    const body = await readAuthBody(request, KIOSK_BODY_BYTES)
    const field = selecting ? 'selectionToken' : 'lastFour'
    const value = body[field]
    if (
      Object.keys(body).some((key) => key !== field) ||
      typeof value !== 'string' ||
      !(selecting ? /^[A-Za-z0-9_-]{43}$/ : /^[0-9]{4}$/).test(value)
    )
      throw new AuthError('INVALID_INPUT', '조회 입력을 확인해주세요.')
    if (!environment.DB)
      throw new AuthError('AUTH_NOT_CONFIGURED', '기기 설정을 확인해주세요.', 503)
    const credential = readAuthCookie(request, DEVICE_COOKIE, configuration) ?? ''
    const identity = await requireDeviceIdentity(environment.DB, credential, now, branchId)
    if (isKioskAttendanceClosed(new Date(now)))
      throw new AuthError('KIOSK_ATTENDANCE_CLOSED', KIOSK_CLOSED_MESSAGE, 409)
    if (selecting) {
      const attendanceKey = request.headers.get('Idempotency-Key') ?? undefined
      if (attendanceKey && !IDEMPOTENCY_KEY_PATTERN.test(attendanceKey))
        throw new AuthError('INVALID_INPUT', '요청 키를 확인해주세요.')
      const today =
        environment.APP_ENV === 'test' && environment.TEST_TODAY
          ? addDays(environment.TEST_TODAY, 0)
          : seoulDateAt(new Date(now))
      return authJson(
        await selectKioskMember(environment.DB, identity, value, today, now, attendanceKey),
        200,
        deviceCookieRefresh(credential, configuration),
      )
    }
    return authJson(
      await lookupKioskCandidates(environment.DB, identity, value, now),
      200,
      deviceCookieRefresh(credential, configuration),
    )
  } catch (error) {
    if (error instanceof AuthError)
      return authJson({ code: error.code, message: error.message }, error.status, {
        ...(error.status === 429 ? { 'Retry-After': '60' } : {}),
        ...(error.code === 'KIOSK_ATTENDANCE_CLOSED'
          ? { [KIOSK_ATTENDANCE_CLOCK_HEADER]: now }
          : {}),
      })
    return authJson(
      {
        code: 'DATABASE_UNAVAILABLE',
        message: '회원 정보를 확인하지 못했습니다. 다시 시도해주세요.',
      },
      503,
    )
  }
}
