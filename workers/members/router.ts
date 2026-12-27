import {
  COMPENSATION_CORRECTIONS_HEADER,
  parseMembershipCompensationCorrection,
} from '../../src/domain/membershipCompensationCorrection.ts'
import { replayRetiredMembershipWrite } from '../memberships/retired-writes.ts'
import { parsePurchaseCancellation } from '../../src/domain/purchaseCancellation.ts'
import { createPurchaseCancellationStore } from '../memberships/purchase-cancellations.ts'
import { createMembershipSessionAdjustmentStore } from '../memberships/session-adjustments.ts'
import { parseMembershipPauseResolution } from '../../src/domain/membershipPauseResolution.ts'
import { createMembershipPauseResolutionStore } from '../memberships/pause-resolutions.ts'
import { parseMembershipPause } from '../../src/domain/membershipPause.ts'
import { createMembershipPauseStore } from '../memberships/pauses.ts'
import {
  parseMembershipRefund,
  parseReservedMembershipRefund,
} from '../../src/domain/membershipRefund.ts'
import { createMembershipRefundStore } from '../memberships/refunds.ts'
import { parseMembershipCompensation } from '../../src/domain/membershipCompensation.ts'
import { parseMembershipAdjustment } from '../../src/domain/membershipAdjustment.ts'
import { createMembershipAdjustmentStore, ScheduleDateError } from '../memberships/adjustments.ts'
import { createMembershipPurchaseStore } from '../memberships/purchases.ts'
import { correctPaymentDate } from '../memberships/payment-dates.ts'
import { parsePurchaseInput } from '../../src/domain/membershipPurchase.ts'
import { parseMemberEdit, parseMemberWithdrawal } from '../../src/domain/memberChanges.ts'
import { createMemberChangeStore } from './changes.ts'
import {
  parseMemberListSearch,
  parseMemberRegistration,
  parseMemberSearch,
} from '../../src/domain/memberManagement.ts'
import { addDays, todayInSeoul } from '../../src/domain/membership.ts'
import { assertSessionCsrf } from '../auth/access.ts'
import { readAdminBranchSession, type BranchAccessDependencies } from '../auth/branch-access.ts'
import { AuthError, authJson, readAuthBody, type AuthEnvironment } from '../auth/http.ts'
import { createMemberRegistrationStore } from './registration.ts'
import { createMemberQueryStore } from './queries.ts'
import { PRODUCT_TERMS_HEADER } from '../../src/domain/productManagement.ts'
import {
  createMemberHistoryStore,
  legacyMembershipHistory,
  legacyCompensationHistory,
  requirePurchaseDateSupport,
} from './history.ts'
import { readCurrentBusinessInput } from '../business/input.ts'

type MemberDependencies = BranchAccessDependencies & {
  registration?: ReturnType<typeof createMemberRegistrationStore>
  queries?: ReturnType<typeof createMemberQueryStore>
  history?: ReturnType<typeof createMemberHistoryStore>
}

function allowedMemberMethods(memberId: string | undefined, withdrawal: boolean) {
  if (!memberId) return ['GET', 'POST']
  if (withdrawal) return ['POST']
  return ['GET', 'PATCH']
}

/** 현재 지점 권한으로 인증 회원을 검색하며 등록은 CSRF·원자적 저장까지 검사한다. */
export async function memberManagementResponse(
  request: Request,
  environment: AuthEnvironment & { TEST_TODAY?: string },
  dependencies: MemberDependencies = {},
): Promise<Response> {
  try {
    const url = new URL(request.url)
    const match =
      /^\/api\/admin\/dojos\/([A-Za-z0-9_-]{1,100})\/members(?:\/([A-Za-z0-9_-]{1,100})(?:\/(history|withdraw|changes|purchases|payments|membership-period|membership-schedule|compensations|compensation-corrections|refunds|reservation-refunds|pauses|session-adjustments)(?:\/([A-Za-z0-9_-]{1,100})\/(cancel|return|date))?)?)?$/.exec(
        url.pathname,
      )
    if (!match) return authJson({ code: 'NOT_FOUND', message: '경로를 찾을 수 없습니다.' }, 404)
    const cancellationPurchaseId =
      match[3] === 'purchases' && match[5] === 'cancel' ? match[4] : undefined
    const paymentId = match[3] === 'payments' && match[5] === 'date' ? match[4] : undefined
    if ((match[3] === 'payments' || match[5] === 'date') && !paymentId)
      return authJson({ code: 'NOT_FOUND', message: '경로를 찾을 수 없습니다.' }, 404)
    if (match[4] && match[3] !== 'pauses' && !cancellationPurchaseId && !paymentId)
      return authJson({ code: 'NOT_FOUND', message: '경로를 찾을 수 없습니다.' }, 404)
    const memberId = match[2]
    if (
      (match[3] === 'membership-period' || match[3] === 'membership-schedule') &&
      request.method !== 'PATCH'
    )
      return authJson({ code: 'METHOD_NOT_ALLOWED', message: '수정 전용입니다.' }, 405, {
        Allow: 'PATCH',
      })
    const historyRequest = match[3] === 'history' || match[3] === 'changes'
    const withdrawalRequest =
      match[3] === 'withdraw' ||
      match[3] === 'purchases' ||
      match[3] === 'payments' ||
      match[3] === 'session-adjustments' ||
      match[3] === 'compensations' ||
      match[3] === 'compensation-corrections' ||
      match[3] === 'refunds' ||
      match[3] === 'reservation-refunds' ||
      match[3] === 'pauses'
    const methods = cancellationPurchaseId
      ? ['GET', 'POST']
      : allowedMemberMethods(memberId, withdrawalRequest)
    if (historyRequest && request.method !== 'GET')
      return authJson({ code: 'METHOD_NOT_ALLOWED', message: '조회 전용입니다.' }, 405)
    if (!methods.includes(request.method))
      return authJson({ code: 'METHOD_NOT_ALLOWED', message: '지원하지 않는 요청입니다.' }, 405, {
        Allow: methods.join(', '),
      })
    if (
      (request.method === 'POST' || (memberId && !historyRequest)) &&
      [...url.searchParams].length
    )
      throw new AuthError('INVALID_INPUT', '지원하지 않는 요청 조건입니다.')
    const branchId = match[1]
    const environmentName = environment.APP_ENV
    if (
      environmentName !== 'development' &&
      environmentName !== 'test' &&
      environmentName !== 'production'
    )
      throw new AuthError('AUTH_NOT_CONFIGURED', '회원 관리 환경을 확인해주세요.', 503)
    const current = await readAdminBranchSession(request, environment, branchId, dependencies)
    const now = (dependencies.now ?? (() => new Date()))().toISOString()
    const reservationClock =
      environment.APP_ENV === 'test' && dependencies.now ? 'request' : undefined
    const actor = {
      adminId: current.session.admin.id,
      version: current.session.admin.version,
      credential: current.credential,
    }
    if (cancellationPurchaseId && memberId) {
      if (!environment.DB)
        throw new AuthError('AUTH_NOT_CONFIGURED', '회원 데이터베이스 설정을 확인해주세요.', 503)
      const today =
        environment.APP_ENV === 'test' && environment.TEST_TODAY
          ? addDays(environment.TEST_TODAY, 0)
          : todayInSeoul(new Date(now))
      const cancellations = createPurchaseCancellationStore(environment.DB)
      if (request.method === 'GET')
        return authJson(
          await cancellations.eligibility(
            actor,
            branchId,
            memberId,
            cancellationPurchaseId,
            today,
            now,
          ),
        )
      await assertSessionCsrf(request, current.credential)
      return authJson(
        await cancellations.cancel(
          actor,
          branchId,
          memberId,
          cancellationPurchaseId,
          parsePurchaseCancellation(await readCurrentBusinessInput(request)),
          request.headers.get('Idempotency-Key') ?? '',
          today,
          now,
        ),
      )
    }
    if (request.method === 'GET') {
      if (historyRequest && memberId) {
        if ([...url.searchParams.keys()].some((key) => key !== 'page'))
          throw new AuthError('INVALID_INPUT', '이력 페이지 조건을 확인해주세요.')
        const { page } = parseMemberSearch(url.searchParams)
        if (match[3] === 'changes') {
          if (!environment.DB)
            throw new AuthError(
              'AUTH_NOT_CONFIGURED',
              '회원 데이터베이스 설정을 확인해주세요.',
              503,
            )
          return authJson(
            await createMemberChangeStore(environment.DB).history(
              actor,
              branchId,
              memberId,
              page,
              now,
            ),
          )
        }
        const historyStore =
          dependencies.history ??
          (environment.DB ? createMemberHistoryStore(environment.DB) : undefined)
        if (!historyStore)
          throw new AuthError('AUTH_NOT_CONFIGURED', '회원 데이터베이스 설정을 확인해주세요.', 503)
        const history = await historyStore.read(actor, branchId, memberId, page, now)
        if (!history) throw new AuthError('MEMBER_NOT_FOUND', '회원을 찾을 수 없습니다.', 404)
        requirePurchaseDateSupport(request, history)
        const supportedHistory =
          request.headers.get(COMPENSATION_CORRECTIONS_HEADER) === '1'
            ? history
            : legacyCompensationHistory(history)
        return authJson(
          request.headers.get(PRODUCT_TERMS_HEADER) === '1'
            ? supportedHistory
            : legacyMembershipHistory(supportedHistory),
        )
      }
      const queries =
        dependencies.queries ??
        (environment.DB ? createMemberQueryStore(environment.DB) : undefined)
      if (!queries)
        throw new AuthError('AUTH_NOT_CONFIGURED', '회원 데이터베이스 설정을 확인해주세요.', 503)
      const today =
        environment.APP_ENV === 'test' && environment.TEST_TODAY
          ? addDays(environment.TEST_TODAY, 0)
          : todayInSeoul(new Date(now))
      if (memberId) {
        const member = await queries.find(actor, branchId, memberId, today, now)
        if (!member) throw new AuthError('MEMBER_NOT_FOUND', '회원을 찾을 수 없습니다.', 404)
        return authJson({ branchId, member, today, environment: environmentName })
      }
      let search
      let invalidSearch = false
      try {
        search = parseMemberListSearch(url.searchParams)
      } catch (error) {
        if (!(error instanceof RangeError)) throw error
        invalidSearch = true
        search = { q: '', status: 'all' as const }
      }
      return authJson({
        ...(await queries.list(actor, branchId, search, today, now, invalidSearch)),
        environment: environmentName,
      })
    }
    await assertSessionCsrf(request, current.credential)
    if (memberId) {
      if (!environment.DB)
        throw new AuthError('AUTH_NOT_CONFIGURED', '회원 데이터베이스 설정을 확인해주세요.', 503)
      if (match[3] === 'pauses' && match[4] && (match[5] === 'cancel' || match[5] === 'return'))
        return authJson(
          await createMembershipPauseResolutionStore(environment.DB, reservationClock).resolve(
            actor,
            branchId,
            memberId,
            match[4],
            match[5],
            parseMembershipPauseResolution(await readAuthBody(request)),
            request.headers.get('Idempotency-Key') ?? '',
            now,
          ),
        )
      if (match[3] === 'pauses')
        return authJson(
          await createMembershipPauseStore(environment.DB, reservationClock).register(
            actor,
            branchId,
            memberId,
            parseMembershipPause(await readAuthBody(request)),
            request.headers.get('Idempotency-Key') ?? '',
            now,
          ),
        )
      if (match[3] === 'reservation-refunds')
        return authJson(
          await createMembershipRefundStore(environment.DB, reservationClock).refund(
            actor,
            branchId,
            memberId,
            parseReservedMembershipRefund(await readCurrentBusinessInput(request)),
            request.headers.get('Idempotency-Key') ?? '',
            now,
            true,
          ),
        )
      if (match[3] === 'refunds')
        return authJson(
          await createMembershipRefundStore(environment.DB, reservationClock).refund(
            actor,
            branchId,
            memberId,
            parseMembershipRefund(await readCurrentBusinessInput(request)),
            request.headers.get('Idempotency-Key') ?? '',
            now,
          ),
        )
      if (match[3] === 'compensation-corrections')
        return authJson(
          await replayRetiredMembershipWrite(
            environment.DB,
            actor,
            branchId,
            memberId,
            request.headers.get('Idempotency-Key') ?? '',
            now,
            'membership_compensation_correction',
            parseMembershipCompensationCorrection(await readAuthBody(request)),
          ),
        )
      if (match[3] === 'compensations')
        return authJson(
          await replayRetiredMembershipWrite(
            environment.DB,
            actor,
            branchId,
            memberId,
            request.headers.get('Idempotency-Key') ?? '',
            now,
            'membership_compensation',
            parseMembershipCompensation(await readAuthBody(request)),
          ),
        )
      if (match[3] === 'membership-period' || match[3] === 'membership-schedule')
        return authJson(
          await createMembershipAdjustmentStore(environment.DB, reservationClock).adjust(
            actor,
            branchId,
            memberId,
            parseMembershipAdjustment(await readAuthBody(request)),
            request.headers.get('Idempotency-Key') ?? '',
            now,
            match[3] === 'membership-period',
          ),
        )
      if (match[3] === 'session-adjustments')
        return authJson(
          await createMembershipSessionAdjustmentStore(environment.DB, reservationClock).adjust(
            actor,
            branchId,
            memberId,
            await readAuthBody(request),
            request.headers.get('Idempotency-Key') ?? '',
            now,
          ),
        )
      if (paymentId)
        return authJson(
          await correctPaymentDate(
            environment.DB,
            actor,
            branchId,
            memberId,
            paymentId,
            await readCurrentBusinessInput(request),
            request.headers.get('Idempotency-Key') ?? '',
            now,
          ),
        )
      if (match[3] === 'purchases')
        return authJson(
          await createMembershipPurchaseStore(environment.DB, reservationClock).purchase(
            actor,
            branchId,
            memberId,
            parsePurchaseInput(await readCurrentBusinessInput(request)),
            request.headers.get('Idempotency-Key') ?? '',
            now,
          ),
        )
      const changes = createMemberChangeStore(environment.DB, reservationClock)
      const body = await readAuthBody(request)
      const key = request.headers.get('Idempotency-Key') ?? ''
      if (withdrawalRequest)
        return authJson(
          await changes.withdraw(actor, branchId, memberId, parseMemberWithdrawal(body), key, now),
        )
      return authJson(
        await changes.edit(actor, branchId, memberId, parseMemberEdit(body), key, now),
      )
    }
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
    if (error instanceof ScheduleDateError)
      return authJson(
        { code: error.code, message: error.message, field: error.field },
        error.status,
      )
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
