import type { D1Database } from '@cloudflare/workers-types'
import {
  NO_OPEN_PAUSE,
  readMembershipForMutation,
  reservationDay,
  type TestReservationClock,
} from './current.ts'
import { parseMembershipProductTerms } from '../../src/domain/membershipProductTerms.ts'
import {
  addDays,
  MembershipPurchaseStartOverlap,
  SessionAdvancePurchaseBlocked,
  SessionPurchaseEndDateInvalid,
  hasEndedForRepurchase,
  membershipPurchaseBaseForProduct,
  type MembershipPurchasePeriod,
  planMembershipPurchase,
  planMonthlyPurchaseDates,
  planPrepaidMonthlyMembership,
  planSessionReservation,
  defaultMembershipPurchaseStart,
  seoulDateAt,
} from '../../src/domain/membership.ts'
import {
  createPurchaseSalesTerms,
  createSessionPurchaseSalesTerms,
  parsePurchaseInput,
  PURCHASE_START_OVERLAP_CODE,
  type PurchaseInput,
} from '../../src/domain/membershipPurchase.ts'
import { AuthError, credentialHash } from '../auth/http.ts'
import { CURRENT_MEMBER_ACTOR, type MemberActor } from '../members/registration.ts'
import { commitBusinessMutation, OWN_MUTATION } from '../business/mutation.ts'
import { isCancelledPurchasePeriod } from './cancelled-period.ts'
import { monthlyHistoryClear } from './monthly-date-boundary.ts'
import { effectivePeriodId, hasPendingReservation, requireNoPendingReservation } from './prepaid.ts'
import { HAS_SCHEDULES, hasFutureMembershipSchedule, scheduleAt } from './schedules.ts'

const PURCHASE_OPERATION = 'membership_purchase'
const PURCHASE_DAY = 'observed.today'
const HAS_LEGACY_RESERVATION = hasFutureMembershipSchedule(PURCHASE_DAY)
const CURRENT_RESERVABLE_ACCESS = `(p.status='active'
  AND ((p.membership_type='sessions' AND p.sessions_ended_on IS NULL AND p.remaining_sessions>0)
    OR p.membership_type='months')
  AND ${PURCHASE_DAY} BETWEEN p.start_date AND p.end_date
  AND (NOT ${HAS_SCHEDULES} OR ${scheduleAt(PURCHASE_DAY, 'id')} IS NOT NULL))`
// 과거 기간과 출석은 현재 기간의 버전 변경 없이도 달라질 수 있으므로 조회와 예약에 같은 조건을 쓴다.
const PURCHASE_HISTORY_CLEAR = `NOT EXISTS (
  SELECT 1 FROM membership_periods previous
  WHERE previous.dojo_id=m.dojo_id AND previous.member_id=m.id AND (
    (previous.status='active' AND previous.end_date >= ? AND previous.id IS NOT ?
      AND NOT (${isCancelledPurchasePeriod('previous')}))
    OR (previous.sessions_ended_on IS NOT NULL AND previous.sessions_ended_on >= ? AND previous.id IS NOT ?)
    OR (?='sessions' AND previous.status='refunded' AND previous.membership_type='sessions'
      AND previous.sessions_ended_on IS NULL AND EXISTS (
        SELECT 1 FROM attendances a WHERE a.dojo_id=previous.dojo_id AND a.member_id=previous.member_id
          AND (a.contract_period_id=previous.id OR (a.contract_period_id IS NULL
            AND a.attendance_date BETWEEN previous.start_date AND previous.end_date))
          AND a.attendance_date >= ?))
  ))`
type PurchaseRow = {
  allowed?: number
  replayId?: string
  memberId?: string
  memberVersion?: number
  withdrawnAt?: string | null
  periodId?: string | null
  periodVersion?: number | null
  startDate?: string | null
  endDate?: string | null
  status?: 'active' | 'refunded' | null
  periodType?: 'months' | 'sessions' | null
  remainingSessions?: number | null
  sessionsEndedOn?: string | null
  paused?: number
  pending?: number
  legacyPending?: number
  canReserve?: number
  attendanceFloor?: string | null
  productId?: string
  productName?: string
  durationMonths?: number
  productVersion?: number
  productType?: string
  weeklyAttendanceDays?: number | null
  totalSessions?: number | null
  isActive?: number
  salesTerms?: string
}

/** 회원·기간·상품 최신 버전에 예약을 묶고 구매·결제·변경·감사·멱등을 원자적으로 확정한다. */
export function createMembershipPurchaseStore(database: D1Database, clock?: TestReservationClock) {
  return {
    async purchase(
      actor: MemberActor,
      dojoId: string,
      memberId: string,
      input: PurchaseInput,
      key: string,
      now: string,
    ) {
      const validated = parsePurchaseInput(input)
      const today = seoulDateAt(new Date(now))
      const session = database.withSession('first-primary')
      const authority = [
        dojoId,
        actor.adminId,
        actor.version,
        await credentialHash(actor.credential),
        now,
      ]
      const receipt = { branchId: dojoId, targetId: memberId, version: validated.memberVersion + 1 }
      const payload = { memberId, ...validated }
      const results = await session.batch<PurchaseRow>([
        session.prepare(`SELECT ${CURRENT_MEMBER_ACTOR} AS allowed`).bind(...authority),
        session
          .prepare(
            `SELECT id AS replayId FROM idempotency_requests WHERE requester_admin_id = ? AND idempotency_key = ? AND ${CURRENT_MEMBER_ACTOR}`,
          )
          .bind(actor.adminId, key, ...authority),
        session
          .prepare(
            `SELECT m.id AS memberId, m.version AS memberVersion, m.withdrawn_at AS withdrawnAt,
          p.id AS periodId, p.version AS periodVersion, p.start_date AS startDate, p.end_date AS endDate, p.status,
          p.membership_type AS periodType, p.weekly_attendance_floor AS attendanceFloor,
          p.remaining_sessions AS remainingSessions, p.sessions_ended_on AS sessionsEndedOn,
          (p.status = 'active' AND p.sessions_ended_on IS NULL AND p.end_date >= ${PURCHASE_DAY} AND NOT (${NO_OPEN_PAUSE})) AS paused,
          ${hasPendingReservation(PURCHASE_DAY)} AS pending, ${CURRENT_RESERVABLE_ACCESS} AS canReserve,
          ${HAS_LEGACY_RESERVATION} AS legacyPending
          FROM members m CROSS JOIN (SELECT ? AS today) observed
          LEFT JOIN membership_periods p ON p.dojo_id = m.dojo_id AND p.member_id = m.id AND p.id = ${effectivePeriodId(PURCHASE_DAY)}
          WHERE m.dojo_id = ? AND m.id = ? AND ${CURRENT_MEMBER_ACTOR}`,
          )
          .bind(today, today, dojoId, memberId, ...authority),
        session
          .prepare(
            `SELECT id AS productId, name AS productName, duration_months AS durationMonths,
          is_active AS isActive, version AS productVersion, sales_terms AS salesTerms,
          membership_type AS productType, weekly_attendance_days AS weeklyAttendanceDays, total_sessions AS totalSessions FROM membership_products WHERE dojo_id = ? AND id = ? AND ${CURRENT_MEMBER_ACTOR}`,
          )
          .bind(dojoId, validated.productId, ...authority),
      ])
      if (results.some((result) => !result.success))
        throw new Error('현재 구매 조건 조회에 실패했습니다.')
      if (results[0].results[0]?.allowed !== 1)
        throw new AuthError('FORBIDDEN', '현재 회원권 변경 권한이 없습니다.', 403)
      const replay = () =>
        commitBusinessMutation(
          database,
          actor,
          dojoId,
          key,
          now,
          PURCHASE_OPERATION,
          payload,
          receipt,
          { sql: '0', bindings: [] },
          () => [],
        )
      if (results[1].results[0]?.replayId) return replay()
      const member = results[2].results[0]
      const product = results[3].results[0]
      if (!member || member.memberId !== memberId)
        throw new AuthError('MEMBER_NOT_FOUND', '회원을 찾을 수 없습니다.', 404)
      if (member.withdrawnAt !== null)
        throw new AuthError('MEMBER_WITHDRAWN', '탈퇴 회원은 구매할 수 없습니다.', 409)
      if (!product || product.isActive !== 1)
        throw new AuthError('INVALID_INPUT', '판매 중인 이 지점 상품을 선택해주세요.')
      if (
        member.memberVersion !== validated.memberVersion ||
        member.periodId !== validated.periodId ||
        member.periodVersion !== validated.periodVersion ||
        product.productVersion !== validated.productVersion
      )
        throw new AuthError(
          'CONFLICT',
          '회원·기간·상품이 변경됐습니다. 최신 정보를 확인해주세요.',
          409,
        )
      if (today !== validated.expectedToday)
        throw new AuthError(
          'CONFLICT',
          '한국 날짜가 변경됐습니다. 구매 기간을 다시 확인해주세요.',
          409,
        )
      if (typeof product.productName !== 'string' || typeof product.salesTerms !== 'string')
        throw new Error('상품 조건을 확인할 수 없습니다.')
      const terms = parseMembershipProductTerms(
        product.productType === 'months'
          ? {
              type: product.productType,
              durationMonths: product.durationMonths,
              weeklyAttendanceDays: product.weeklyAttendanceDays,
            }
          : { type: product.productType, totalSessions: product.totalSessions },
      )
      const period: MembershipPurchasePeriod | undefined =
        member.periodId && member.startDate && member.endDate && member.status
          ? {
              startDate: member.startDate,
              endDate: member.endDate,
              status: member.status,
              sessionsEndedOn: member.sessionsEndedOn ?? undefined,
              ...(member.periodType === 'sessions' && typeof member.remainingSessions === 'number'
                ? { terms: { type: 'sessions', remainingSessions: member.remainingSessions } }
                : {}),
            }
          : undefined
      if (member.periodId && (!period || !member.periodType))
        throw new Error('현재 기간을 확인할 수 없습니다.')
      if (member.paused === 1)
        throw new AuthError(
          'MEMBERSHIP_PAUSED',
          '휴회가 예약돼 있거나 진행 중이면 회원권을 추가 구매할 수 없습니다.',
          409,
        )
      const reserveNext = validated.reserveNext === true
      requireNoPendingReservation(member.pending === 1)
      if (reserveNext && member.canReserve !== 1)
        throw new AuthError(
          'MEMBERSHIP_ADVANCE_PURCHASE_BLOCKED',
          '이용 중인 회원권에 다음 회원권을 예약할 수 있습니다.',
          409,
        )
      if (reserveNext && member.legacyPending === 1)
        throw new AuthError(
          PURCHASE_START_OVERLAP_CODE,
          '이미 시작 전 회원권 일정이 있습니다.',
          409,
        )
      const purchasedAfterExpiry = !reserveNext && hasEndedForRepurchase(period, today)
      if (!reserveNext && period?.status === 'active' && !purchasedAfterExpiry)
        throw new AuthError(
          'MEMBERSHIP_ADVANCE_PURCHASE_BLOCKED',
          '등록된 회원권의 이용이 종료된 뒤 새 회원권을 구매할 수 있습니다.',
          409,
        )
      const actualPaidDate = validated.actualPaidDate ?? (reserveNext ? today : undefined)
      if (!actualPaidDate || actualPaidDate > today)
        throw new AuthError('INVALID_INPUT', '실제 결제일을 확인해주세요.')
      const purchaseBase = membershipPurchaseBaseForProduct(period, terms.type, today)
      const sessionPurchase = validated.sessionPurchase
      const sessionReservation = validated.sessionReservation
      if (terms.type === 'sessions' && !(reserveNext ? sessionReservation : sessionPurchase))
        throw new AuthError('INVALID_INPUT', '횟수권 이용기간을 입력해주세요.')
      if (terms.type === 'months' && (sessionPurchase || sessionReservation))
        throw new AuthError('INVALID_INPUT', '개월권은 횟수권 이용기간과 횟수를 받지 않습니다.')
      if (reserveNext && (terms.type === 'sessions' || member.periodType === 'sessions')) {
        const schemaReady = await session
          .prepare(
            `SELECT 1 AS ready FROM sqlite_master
             WHERE type='trigger' AND name='advance_reservation_on_session_end'`,
          )
          .first<number>('ready')
        if (schemaReady !== 1)
          throw new AuthError(
            'MEMBERSHIP_RESERVATION_NOT_READY',
            '횟수권 예약을 사용할 수 있는 상태인지 확인해주세요.',
            503,
          )
      }
      const totalSessions = terms.type === 'sessions' ? terms.totalSessions : null
      const initialRemainingSessions = sessionPurchase?.initialRemainingSessions ?? totalSessions
      const initialRemainingReason = sessionPurchase?.initialRemainingReason ?? ''
      if (
        totalSessions !== null &&
        initialRemainingSessions !== null &&
        (initialRemainingSessions > totalSessions ||
          (initialRemainingSessions !== totalSessions && !initialRemainingReason))
      )
        throw new AuthError('INVALID_INPUT', '초기 남은 횟수와 변경 사유를 확인해주세요.')
      const durationMonths = terms.type === 'months' ? terms.durationMonths : null
      const reservationDates = (() => {
        if (!reserveNext) return undefined
        if (!member.endDate) throw new Error('현재 이용 종료일을 확인할 수 없습니다.')
        try {
          if (sessionReservation) return planSessionReservation(member.endDate, sessionReservation)
          if (durationMonths !== null)
            return planPrepaidMonthlyMembership(member.endDate, durationMonths)
        } catch (error) {
          if (error instanceof RangeError) throw new AuthError('INVALID_INPUT', error.message)
          throw error
        }
        throw new Error('예약 이용기간을 확인할 수 없습니다.')
      })()
      const startDate =
        reservationDates?.startDate ??
        validated.startDate ??
        defaultMembershipPurchaseStart(purchaseBase, today)
      const monthlyDates =
        durationMonths === null
          ? undefined
          : planMonthlyPurchaseDates(
              startDate,
              durationMonths,
              today,
              reservationDates?.endDate ?? validated.endDate,
            )
      const endDateReason =
        monthlyDates && monthlyDates.calculatedEndDate !== monthlyDates.defaultEndDate
          ? validated.endDateReason
          : undefined
      if (
        monthlyDates &&
        monthlyDates.calculatedEndDate !== monthlyDates.defaultEndDate &&
        !endDateReason
      )
        throw new AuthError('INVALID_INPUT', '마지막 이용일을 변경한 사유를 입력해주세요.')
      const plan = await (async () => {
        if (monthlyDates)
          return {
            extending: false,
            calculatedStartDate: startDate,
            calculatedEndDate: monthlyDates.calculatedEndDate,
            periodStartDate: startDate,
            periodEndDate: monthlyDates.calculatedEndDate,
            daysDelta: monthlyDates.daysDelta,
          }
        if (reservationDates)
          return {
            extending: false,
            calculatedStartDate: reservationDates.startDate,
            calculatedEndDate: reservationDates.endDate,
            periodStartDate: reservationDates.startDate,
            periodEndDate: reservationDates.endDate,
            daysDelta: 0,
          }
        if (!sessionPurchase) throw new Error('구매 기간을 확인할 수 없습니다.')
        try {
          return planMembershipPurchase(purchaseBase, sessionPurchase, today)
        } catch (error) {
          if (error instanceof SessionAdvancePurchaseBlocked) {
            const latest = await readMembershipForMutation(
              database,
              actor,
              dojoId,
              memberId,
              key,
              now,
            )
            if (latest.replay) return undefined
            throw new AuthError('MEMBERSHIP_ADVANCE_PURCHASE_BLOCKED', error.message, 409)
          }
          if (error instanceof MembershipPurchaseStartOverlap)
            throw new AuthError(PURCHASE_START_OVERLAP_CODE, error.message, 409)
          if (error instanceof SessionPurchaseEndDateInvalid)
            throw new AuthError('INVALID_INPUT', error.message)
          throw error
        }
      })()
      if (!plan) return replay()
      const sameDayException =
        terms.type === 'months' &&
        member.sessionsEndedOn === today &&
        plan.calculatedStartDate === today
          ? (member.periodId ?? null)
          : null
      const historyCondition = monthlyDates ? monthlyHistoryClear() : PURCHASE_HISTORY_CLEAR
      const overlapStart =
        reserveNext && member.periodType === 'sessions' ? addDays(today, 1) : startDate
      const historyBindings = monthlyDates
        ? [
            reserveNext ? member.periodId : null,
            overlapStart,
            today,
            sameDayException,
            member.periodId ?? null,
            overlapStart,
            overlapStart,
          ]
        : [
            reserveNext ? overlapStart : plan.calculatedStartDate,
            reserveNext ? member.periodId : null,
            reserveNext ? overlapStart : plan.calculatedStartDate,
            reserveNext ? member.periodId : null,
            terms.type,
            reserveNext ? overlapStart : plan.calculatedStartDate,
          ]
      const historyResults = await session.batch<PurchaseRow>([
        session.prepare(`SELECT ${CURRENT_MEMBER_ACTOR} AS allowed`).bind(...authority),
        session
          .prepare(
            `SELECT ${historyCondition} AS allowed FROM members m
          WHERE m.dojo_id=? AND m.id=? AND ${CURRENT_MEMBER_ACTOR}`,
          )
          .bind(...historyBindings, dojoId, memberId, ...authority),
        session
          .prepare(
            `SELECT id AS replayId FROM idempotency_requests WHERE requester_admin_id=? AND idempotency_key=? AND ${CURRENT_MEMBER_ACTOR}`,
          )
          .bind(actor.adminId, key, ...authority),
      ])
      if (historyResults.some((result) => !result.success))
        throw new Error('구매 이력 조회에 실패했습니다.')
      if (historyResults[0].results[0]?.allowed !== 1)
        throw new AuthError('FORBIDDEN', '현재 회원권 변경 권한이 없습니다.', 403)
      if (historyResults[1].results[0]?.allowed !== 1) {
        if (historyResults[2].results[0]?.replayId)
          return commitBusinessMutation(
            database,
            actor,
            dojoId,
            key,
            now,
            PURCHASE_OPERATION,
            payload,
            receipt,
            { sql: '0', bindings: [] },
            () => [],
          )
        throw new AuthError(
          PURCHASE_START_OVERLAP_CODE,
          '시작일이 이전 회원권 기간과 겹칩니다.',
          409,
        )
      }
      const productWeeklyDays = terms.type === 'months' ? terms.weeklyAttendanceDays : null
      const weeklyAttendanceDays = productWeeklyDays
      if (terms.type === 'months' && typeof weeklyAttendanceDays !== 'number')
        throw new Error('계약 주 출석 가능일을 확인할 수 없습니다.')
      const remainingSessions = initialRemainingSessions
      const periodId = crypto.randomUUID()
      const attendanceFloor =
        member.status === 'refunded' ? plan.periodStartDate : (member.attendanceFloor ?? null)
      const purchaseId = crypto.randomUUID()
      const paymentId = crypto.randomUUID()
      const changeId = crypto.randomUUID()
      const termsJson =
        durationMonths === null
          ? createSessionPurchaseSalesTerms(product.salesTerms, {
              reservationTerm: sessionReservation,
              purchasedAfterExpiry,
            })
          : createPurchaseSalesTerms({
              durationMonths,
              salesTerms: product.salesTerms,
              reserved: reserveNext,
            })
      const condition = {
        ...reservationDay(today, clock),
        sql: `EXISTS (SELECT 1 FROM members m CROSS JOIN (SELECT ? AS today) observed
          LEFT JOIN membership_periods p ON p.dojo_id = m.dojo_id AND p.member_id = m.id AND p.id = ${effectivePeriodId(PURCHASE_DAY)}
          JOIN membership_products product ON product.dojo_id = m.dojo_id AND product.id = ?
          WHERE m.dojo_id = ? AND m.id = ? AND m.version = ? AND m.withdrawn_at IS NULL
            AND p.id IS ? AND p.version IS ? AND product.version = ? AND product.is_active = 1
            AND NOT  ${hasPendingReservation(PURCHASE_DAY)}
            AND ${
              reserveNext
                ? `${CURRENT_RESERVABLE_ACCESS} AND NOT ${HAS_LEGACY_RESERVATION} AND ${NO_OPEN_PAUSE}`
                : `NOT (p.status IS 'active' AND p.sessions_ended_on IS NULL AND p.end_date >= ${PURCHASE_DAY})`
            }
            AND ${historyCondition})`,
        bindings: [
          today,
          validated.productId,
          dojoId,
          memberId,
          validated.memberVersion,
          validated.periodId,
          validated.periodVersion,
          validated.productVersion,
          ...(reserveNext ? [today] : []),
          ...historyBindings,
        ],
      }
      return commitBusinessMutation(
        database,
        actor,
        dojoId,
        key,
        now,
        PURCHASE_OPERATION,
        payload,
        receipt,
        condition,
        (operationId) => {
          const periodStatement = database
            .prepare(
              `INSERT INTO membership_periods (id, dojo_id, member_id, start_date, end_date, created_at, updated_at, membership_type, weekly_attendance_days, remaining_sessions, weekly_attendance_floor)
              SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${OWN_MUTATION}`,
            )
            .bind(
              periodId,
              dojoId,
              memberId,
              plan.periodStartDate,
              plan.periodEndDate,
              now,
              now,
              terms.type,
              weeklyAttendanceDays,
              remainingSessions,
              attendanceFloor,
              operationId,
            )
          return [
            periodStatement,
            database
              .prepare(
                `UPDATE members SET current_period_id = ?, reserved_period_id = ?, reserved_start_date = ?, version = version + 1, updated_at = ? WHERE dojo_id = ? AND id = ? AND version = ? AND ${OWN_MUTATION}`,
              )
              .bind(
                reserveNext ? validated.periodId : periodId,
                reserveNext ? periodId : null,
                reservationDates?.startDate ?? null,
                now,
                dojoId,
                memberId,
                validated.memberVersion,
                operationId,
              ),
            database
              .prepare(
                `INSERT INTO membership_purchases (id, dojo_id, member_id, period_id, product_id, product_name_snapshot, duration_months_snapshot,
            sales_terms_snapshot_json, calculated_start_date, calculated_end_date, created_by_admin_id, purchased_at, created_at,
            membership_type, weekly_attendance_days, total_sessions, initial_remaining_sessions, initial_remaining_reason, end_date_reason)
            SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${OWN_MUTATION}`,
              )
              .bind(
                purchaseId,
                dojoId,
                memberId,
                periodId,
                validated.productId,
                product.productName,
                durationMonths,
                termsJson,
                plan.calculatedStartDate,
                plan.calculatedEndDate,
                actor.adminId,
                now,
                now,
                terms.type,
                weeklyAttendanceDays,
                totalSessions,
                initialRemainingSessions,
                initialRemainingReason,
                endDateReason ?? null,
                operationId,
              ),
            database
              .prepare(
                `INSERT INTO payments (id, dojo_id, member_id, period_id, purchase_id, method, paid_at, notes, created_by_admin_id, created_at, actual_paid_date)
            SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${OWN_MUTATION}`,
              )
              .bind(
                paymentId,
                dojoId,
                memberId,
                periodId,
                purchaseId,
                validated.method,
                now,
                validated.note,
                actor.adminId,
                now,
                actualPaidDate,
                operationId,
              ),
            ...(terms.type === 'months'
              ? [
                  database
                    .prepare(
                      `INSERT INTO membership_schedules
                (id, dojo_id, member_id, period_id, purchase_id, start_date, end_date, protected_end_date, is_advance)
                SELECT ?,?,?,?,?,?,?,?,? WHERE ${OWN_MUTATION}`,
                    )
                    .bind(
                      purchaseId,
                      dojoId,
                      memberId,
                      periodId,
                      purchaseId,
                      plan.calculatedStartDate,
                      plan.calculatedEndDate,
                      plan.calculatedEndDate,
                      0,
                      operationId,
                    ),
                ]
              : []),
            database
              .prepare(
                `INSERT INTO membership_period_changes (id, dojo_id, member_id, period_id, purchase_id, kind, before_start_date, before_end_date, after_start_date, after_end_date,
            before_status, after_status, duration_months, days_delta, reason, created_by_admin_id, created_at)
            SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ? WHERE ${OWN_MUTATION}`,
              )
              .bind(
                changeId,
                dojoId,
                memberId,
                periodId,
                purchaseId,
                'registration',
                null,
                null,
                plan.periodStartDate,
                plan.periodEndDate,
                null,
                durationMonths,
                plan.daysDelta,
                endDateReason ?? (reserveNext ? '예약 회원권 등록' : '새 이용기간 등록'),
                actor.adminId,
                now,
                operationId,
              ),
            database
              .prepare(
                `INSERT INTO audit_logs (id, dojo_id, member_id, actor_admin_id, operation, target_type, target_id, before_json, after_json, created_at)
            SELECT ?, ?, ?, ?, ?, 'membership_period', ?, ?, ?, ? WHERE ${OWN_MUTATION}`,
              )
              .bind(
                operationId,
                dojoId,
                memberId,
                actor.adminId,
                PURCHASE_OPERATION,
                periodId,
                JSON.stringify({
                  periodId: member.periodId,
                  periodVersion: member.periodVersion,
                  startDate: member.startDate,
                  endDate: member.endDate,
                  status: member.status,
                  memberVersion: member.memberVersion,
                  remainingSessions: member.remainingSessions,
                }),
                JSON.stringify({
                  periodId,
                  purchaseId,
                  paymentId,
                  ...(reserveNext ? { reservedStartDate: plan.periodStartDate } : {}),
                  ...plan,
                  membershipType: terms.type,
                  weeklyAttendanceDays,
                  totalSessions,
                  initialRemainingSessions,
                  remainingSessions,
                  memberVersion: receipt.version,
                }),
                now,
                operationId,
              ),
            database
              .prepare(
                `UPDATE idempotency_requests SET response_status=CASE WHEN
                  EXISTS (SELECT 1 FROM membership_periods WHERE id=? AND dojo_id=? AND member_id=?)
                  AND EXISTS (SELECT 1 FROM membership_purchases WHERE id=? AND period_id=?)
                  AND EXISTS (SELECT 1 FROM payments WHERE id=? AND purchase_id=?)
                  AND (?='sessions' OR EXISTS (SELECT 1 FROM membership_schedules WHERE purchase_id=? AND period_id=?))
                  AND EXISTS (SELECT 1 FROM membership_period_changes WHERE id=? AND purchase_id=?)
                  AND EXISTS (SELECT 1 FROM audit_logs WHERE id=? AND target_id=?)
                  AND EXISTS (SELECT 1 FROM members WHERE dojo_id=? AND id=? AND version=?
                    AND current_period_id=? AND reserved_period_id IS ? AND reserved_start_date IS ?)
                  THEN response_status END WHERE id=?`,
              )
              .bind(
                periodId,
                dojoId,
                memberId,
                purchaseId,
                periodId,
                paymentId,
                purchaseId,
                terms.type,
                purchaseId,
                periodId,
                changeId,
                purchaseId,
                operationId,
                periodId,
                dojoId,
                memberId,
                receipt.version,
                reserveNext ? validated.periodId : periodId,
                reserveNext ? periodId : null,
                reservationDates?.startDate ?? null,
                operationId,
              ),
          ]
        },
      )
    },
  }
}
