import { mutationDayCondition } from '../business/mutation.ts'
import {
  addDays,
  attendanceInstantOnSeoulDate,
  KIOSK_CUTOFF_TIME,
  seoulDateAt,
} from '../../src/domain/membership.ts'
import {
  AuthError,
  authConfiguration,
  assertRequestOrigin,
  readAuthBody,
  readAuthCookie,
  authJson,
  type AuthEnvironment,
} from '../auth/http.ts'
import { requireDeviceIdentity } from '../devices/access.ts'
import { DEVICE_COOKIE, deviceCookieRefresh } from '../devices/cookie.ts'
import {
  KIOSK_ATTENDANCE_CLOCK_HEADER,
  KIOSK_ATTENDANCE_DAY_HEADER,
  KIOSK_ATTENDANCE_RETRY_HEADER,
  KIOSK_FULL_NAME_FORMAT,
  KIOSK_RECEIPT_NAME_HEADER,
  KIOSK_RECEIPT_TERMS_HEADER,
  KIOSK_RECEIPT_WEEKLY_HEADER,
} from '../../src/domain/kioskAttendance.ts'
import { checkInKiosk } from './store.ts'
import { KioskMembershipRejection } from './eligibility.ts'
const ATTENDANCE_BODY_BYTES = 4096
/** 기기 전용 쿠키·정확한 Origin·지점·선택 토큰·멱등 키를 검증하고 저장 확인 후에만 성공한다. */
export async function kioskAttendanceResponse(
  request: Request,
  environment: AuthEnvironment & { TEST_TODAY?: string },
  fixedNow?: string,
  testWriteNow = fixedNow,
): Promise<Response> {
  const now = fixedNow ?? new Date().toISOString()
  const supportsContractTerms = request.headers.get(KIOSK_RECEIPT_TERMS_HEADER) === '1'
  try {
    if (environment.AUTH_ENABLED !== 'true')
      return authJson({ code: 'NOT_FOUND', message: '경로를 찾을 수 없습니다.' }, 404)
    if (request.method !== 'POST')
      return authJson({ code: 'METHOD_NOT_ALLOWED', message: 'POST 요청을 사용해주세요.' }, 405, {
        Allow: 'POST',
      })
    const configuration = authConfiguration(environment)
    assertRequestOrigin(request, configuration)
    const url = new URL(request.url),
      branchId = url.searchParams.get('branchId')
    if (!branchId || !/^[A-Za-z0-9_-]{1,100}$/.test(branchId) || url.searchParams.size !== 1)
      throw new AuthError('INVALID_INPUT', '지점을 확인해주세요.')
    const body = await readAuthBody(request, ATTENDANCE_BODY_BYTES)
    if (
      Object.keys(body).some((key) => key !== 'selectionToken') ||
      typeof body.selectionToken !== 'string' ||
      !/^[A-Za-z0-9_-]{43}$/.test(body.selectionToken)
    )
      throw new AuthError('INVALID_INPUT', '선택을 확인해주세요.')
    if (!environment.DB)
      throw new AuthError('AUTH_NOT_CONFIGURED', '기기 설정을 확인해주세요.', 503)
    const credential = readAuthCookie(request, DEVICE_COOKIE, configuration) ?? ''
    const identity = await requireDeviceIdentity(environment.DB, credential, now, branchId)
    const attendanceInstant = new Date(now)
    const actualDay = seoulDateAt(attendanceInstant)
    const today =
      environment.APP_ENV === 'test' && environment.TEST_TODAY
        ? addDays(environment.TEST_TODAY, 0)
        : actualDay
    // 고정 테스트 날짜는 출석 시각에만 적용하고 권한·토큰·요청 시각은 실제 값을 사용한다.
    const checkedInAt =
      today === actualDay ? now : attendanceInstantOnSeoulDate(attendanceInstant, today)
    const testInstant = environment.APP_ENV === 'test' ? testWriteNow : undefined
    const dayCondition = mutationDayCondition({
      expectedToday: today,
      ...(environment.APP_ENV === 'test' && (fixedNow || environment.TEST_TODAY)
        ? { testToday: today }
        : {}),
    })
    const cutoffClock = testInstant ? '?' : "'now'"
    const requestDay = request.headers.get(KIOSK_ATTENDANCE_DAY_HEADER) ?? undefined
    const { fullNameReceipt, remainingSessions, ...receipt } = await checkInKiosk(
      environment.DB,
      identity,
      body.selectionToken,
      request.headers.get('Idempotency-Key') ?? '',
      today,
      now,
      checkedInAt,
      {
        sql: dayCondition.sql + ' AND time(' + cutoffClock + ", '+9 hours') < ?",
        bindings: [
          ...dayCondition.bindings,
          ...(testInstant ? [testInstant] : []),
          KIOSK_CUTOFF_TIME,
        ],
      },
      {
        requestDay,
        retry: request.headers.get(KIOSK_ATTENDANCE_RETRY_HEADER) === '1',
        now: () => new Date(testInstant ?? Date.now()),
      },
    )
    const typedReceipt =
      supportsContractTerms && remainingSessions !== undefined
        ? { ...receipt, remainingSessions }
        : receipt
    const weekly =
      request.headers.get(KIOSK_RECEIPT_WEEKLY_HEADER) === '1' && remainingSessions === undefined
        ? await environment.DB.withSession('first-primary')
            .prepare(
              `SELECT weekly_attendance_days AS weeklyAttendanceDays, attended_week_days AS attendedWeekDays FROM attendances WHERE dojo_id=? AND id=? AND contract_type='months'`,
            )
            .bind(identity.branchId, receipt.attendanceId)
            .first<{
              weeklyAttendanceDays: number
              attendedWeekDays: number
            }>()
        : null
    return authJson({ ...typedReceipt, ...weekly }, 200, {
      ...deviceCookieRefresh(credential, configuration),
      ...(fullNameReceipt ? { [KIOSK_RECEIPT_NAME_HEADER]: KIOSK_FULL_NAME_FORMAT } : {}),
    })
  } catch (error) {
    if (
      error instanceof AuthError &&
      !supportsContractTerms &&
      (error.code === 'MEMBERSHIP_WEEKLY_LIMIT' || error.code === 'MEMBERSHIP_SESSIONS_EXHAUSTED')
    )
      return authJson({ code: 'ATTENDANCE_CHANGED', message: error.message }, error.status)
    if (
      error instanceof KioskMembershipRejection &&
      request.headers.has(KIOSK_ATTENDANCE_DAY_HEADER)
    )
      return authJson(
        { code: error.code, message: error.message, member: error.member },
        error.status,
      )
    if (error instanceof AuthError && error.code === 'KIOSK_ATTENDANCE_CLOSED') {
      const clock =
        environment.APP_ENV === 'test' ? (testWriteNow ?? now) : new Date().toISOString()
      return authJson({ code: error.code, message: error.message }, error.status, {
        [KIOSK_ATTENDANCE_CLOCK_HEADER]: clock,
      })
    }
    if (error instanceof AuthError)
      return authJson(
        { code: error.code, message: error.message },
        error.status,
        error.status === 429 ? { 'Retry-After': '60' } : {},
      )
    return authJson(
      {
        code: 'DATABASE_UNAVAILABLE',
        message: '출석 저장 결과를 확인하지 못했습니다. 같은 요청으로 다시 확인해주세요.',
      },
      503,
    )
  }
}
