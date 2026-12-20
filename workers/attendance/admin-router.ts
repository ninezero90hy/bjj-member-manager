import { mutationDayCondition } from '../business/mutation.ts'
import { parseAttendanceProductIds } from '../../src/domain/attendanceMembers.ts'
import { assertSessionCsrf } from '../auth/access.ts'
import { createAdminAttendanceStore } from './admin-store.ts'
import {
  parseAttendanceSearch,
  parseManualAttendance,
  parseAttendanceCorrection,
  parseAttendanceRangeSearch,
  resolveAttendanceRange,
} from '../../src/domain/adminAttendance.ts'
import { addDays, todayInSeoul } from '../../src/domain/membership.ts'
import { parseMemberListSearch } from '../../src/domain/memberManagement.ts'
import { readAdminBranchSession, type BranchAccessDependencies } from '../auth/branch-access.ts'
import { AuthError, authJson, readAuthBody, type AuthEnvironment } from '../auth/http.ts'
import {
  readAdminAttendance,
  readAdminAttendanceRange,
  readAdminAttendanceSummary,
  readAdminAttendanceMemberRange,
  readAdminAttendanceMembers,
  readAttendanceChanges,
} from './admin-queries.ts'

function attendanceMethods(memberId: string | undefined, target: string | undefined) {
  if (
    target === 'changes' ||
    target === 'summary' ||
    target === 'range' ||
    (target === 'members' && !memberId)
  )
    return ['GET']
  if (target) return ['PATCH']
  if (memberId) return ['GET', 'POST']
  return ['GET']
}

/** 인증 환경의 기간별 전체 출석과 회원별 전체 출석을 현재 허용 지점에서 조회한다. */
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
      /^\/api\/admin\/dojos\/([A-Za-z0-9_-]{1,100})\/(?:members\/([A-Za-z0-9_-]{1,100})\/)?attendances(?:\/([A-Za-z0-9_-]{1,100}))?$/.exec(
        url.pathname,
      )
    if (!match) return authJson({ code: 'NOT_FOUND', message: '경로를 찾을 수 없습니다.' }, 404)
    const memberId = match[2]
    const target = match[3]
    if (
      (target && !memberId && target !== 'summary' && target !== 'members') ||
      (target === 'summary' && memberId)
    )
      return authJson({ code: 'NOT_FOUND', message: '경로를 찾을 수 없습니다.' }, 404)
    const methods = attendanceMethods(memberId, target)
    if (!methods.includes(request.method))
      return authJson({ code: 'METHOD_NOT_ALLOWED', message: '지원하지 않는 요청입니다.' }, 405, {
        Allow: methods.join(', '),
      })
    if (request.method !== 'GET' && [...url.searchParams].length)
      throw new AuthError('INVALID_INPUT', '출석 요청 조건을 확인해주세요.')
    const current = await readAdminBranchSession(request, environment, match[1], dependencies)
    if (!environment.DB)
      throw new AuthError('AUTH_NOT_CONFIGURED', '출석 DB 설정을 확인해주세요.', 503)
    const now = (dependencies.now ?? (() => new Date()))().toISOString()
    const today =
      environment.APP_ENV === 'test' && environment.TEST_TODAY
        ? addDays(environment.TEST_TODAY, 0)
        : todayInSeoul(new Date(now))
    const actor = {
      adminId: current.session.admin.id,
      version: current.session.admin.version,
      credential: current.credential,
    }
    if (target === 'members' && !memberId) {
      const supported = [
        'period',
        'startDate',
        'endDate',
        'date',
        'q',
        'includeExpired',
        'selectedMemberId',
        'productIds',
      ]
      if (
        [...url.searchParams.keys()].some(
          (key) => !supported.includes(key) || url.searchParams.getAll(key).length !== 1,
        )
      )
        throw new RangeError('출석 조회 조건을 확인해주세요.')
      const parameters = new URLSearchParams(url.searchParams)
      const q = parseMemberListSearch(new URLSearchParams({ q: parameters.get('q') ?? '' })).q
      const rawIncludeExpired = parameters.get('includeExpired') ?? 'true'
      if (rawIncludeExpired !== 'true' && rawIncludeExpired !== 'false')
        throw new RangeError('출석 조회 조건을 확인해주세요.')
      const selectedMemberId = parameters.get('selectedMemberId')
      if (selectedMemberId !== null && !/^[A-Za-z0-9_-]{1,100}$/.test(selectedMemberId))
        throw new RangeError('출석 조회 조건을 확인해주세요.')
      parameters.delete('q')
      parameters.delete('includeExpired')
      parameters.delete('selectedMemberId')
      const productIds = parseAttendanceProductIds(parameters.get('productIds'))
      parameters.delete('productIds')
      const range = resolveAttendanceRange(parseAttendanceRangeSearch(parameters, today), today)
      return authJson(
        await readAdminAttendanceMembers(
          environment.DB,
          actor,
          match[1],
          range,
          q,
          rawIncludeExpired === 'true',
          today,
          now,
          selectedMemberId,
          productIds,
        ),
      )
    }
    if (target === 'summary' || target === 'range') {
      const selection = parseAttendanceRangeSearch(url.searchParams, today)
      const range = resolveAttendanceRange(selection, today)
      if (memberId)
        return authJson(
          await readAdminAttendanceMemberRange(
            environment.DB,
            actor,
            match[1],
            memberId,
            range,
            today,
            now,
          ),
        )
      return authJson(
        await readAdminAttendanceSummary(environment.DB, actor, match[1], range, today, now),
      )
    }
    if (request.method !== 'GET' && memberId) {
      await assertSessionCsrf(request, current.credential)
      const store = createAdminAttendanceStore(
        environment.DB,
        mutationDayCondition({
          expectedToday: today,
          ...(environment.APP_ENV === 'test' && (dependencies.now || environment.TEST_TODAY)
            ? { testToday: today }
            : {}),
        }),
      )
      const body = await readAuthBody(request),
        key = request.headers.get('Idempotency-Key') ?? ''
      if (target)
        return authJson(
          await store.correct(
            actor,
            match[1],
            memberId,
            target,
            parseAttendanceCorrection(body),
            key,
            now,
          ),
        )
      return authJson(
        await store.checkIn(
          actor,
          match[1],
          memberId,
          parseManualAttendance(body),
          key,
          today,
          now,
        ),
      )
    }
    if (!memberId) {
      const selection = parseAttendanceRangeSearch(url.searchParams, today)
      return authJson(
        await readAdminAttendanceRange(
          environment.DB,
          actor,
          match[1],
          resolveAttendanceRange(selection, today),
          today,
          now,
        ),
      )
    }
    const search = parseAttendanceSearch(url.searchParams, memberId, today)
    if (target === 'changes' && memberId)
      return authJson(await readAttendanceChanges(environment.DB, actor, match[1], memberId, now))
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
