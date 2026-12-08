import type { D1Database } from '@cloudflare/workers-types'
import { UNLIMITED_WEEKLY_ATTENDANCE_DAYS } from '../../src/domain/membershipProductTerms.ts'
import { planMembershipPurchase, seoulDateAt } from '../../src/domain/membership.ts'
import {
  createPurchaseSalesTerms,
  parsePurchaseInput,
  type PurchaseInput,
} from '../../src/domain/membershipPurchase.ts'
import { AuthError, credentialHash } from '../auth/http.ts'
import { CURRENT_MEMBER_ACTOR, type MemberActor } from '../members/registration.ts'
import { commitBusinessMutation, OWN_MUTATION } from '../business/mutation.ts'

const PURCHASE_OPERATION = 'membership_purchase'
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
  productId?: string
  productName?: string
  durationMonths?: number
  productVersion?: number
  productType?: string
  weeklyAttendanceDays?: number | null
  isActive?: number
  salesTerms?: string
}

/** 회원·기간·상품 최신 버전에 예약을 묶고 구매·결제·변경·감사·멱등을 원자적으로 확정한다. */
export function createMembershipPurchaseStore(database: D1Database) {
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
          p.id AS periodId, p.version AS periodVersion, p.start_date AS startDate, p.end_date AS endDate, p.status
          FROM members m LEFT JOIN membership_periods p ON p.dojo_id = m.dojo_id AND p.member_id = m.id AND p.id = m.current_period_id
          WHERE m.dojo_id = ? AND m.id = ? AND ${CURRENT_MEMBER_ACTOR}`,
          )
          .bind(dojoId, memberId, ...authority),
        session
          .prepare(
            `SELECT id AS productId, name AS productName, duration_months AS durationMonths,
          is_active AS isActive, version AS productVersion, sales_terms AS salesTerms,
          membership_type AS productType, weekly_attendance_days AS weeklyAttendanceDays FROM membership_products WHERE dojo_id = ? AND id = ? AND ${CURRENT_MEMBER_ACTOR}`,
          )
          .bind(dojoId, validated.productId, ...authority),
      ])
      if (results[0].results[0]?.allowed !== 1)
        throw new AuthError('FORBIDDEN', '현재 회원권 변경 권한이 없습니다.', 403)
      if (results[1].results[0]?.replayId)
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
      const member = results[2].results[0]
      const product = results[3].results[0]
      if (!member || member.memberId !== memberId)
        throw new AuthError('MEMBER_NOT_FOUND', '회원을 찾을 수 없습니다.', 404)
      if (member.withdrawnAt !== null)
        throw new AuthError('MEMBER_WITHDRAWN', '탈퇴 회원은 구매할 수 없습니다.', 409)
      if (!product || product.isActive !== 1)
        throw new AuthError('INVALID_INPUT', '판매 중인 이 지점 상품을 선택해주세요.')
      // 제한 계약의 구매 저장은 후속 계약 단위에서 원자적으로 연결한다.
      if (
        product.productType !== 'months' ||
        product.weeklyAttendanceDays !== UNLIMITED_WEEKLY_ATTENDANCE_DAYS
      )
        throw new AuthError('INVALID_INPUT', '이 상품은 현재 등록할 수 없습니다.')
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
      const today = seoulDateAt(new Date(now))
      if (today !== validated.expectedToday)
        throw new AuthError(
          'CONFLICT',
          '한국 날짜가 변경됐습니다. 구매 기간을 다시 확인해주세요.',
          409,
        )
      if (
        typeof product.durationMonths !== 'number' ||
        typeof product.productName !== 'string' ||
        typeof product.salesTerms !== 'string'
      )
        throw new Error('상품 조건을 확인할 수 없습니다.')
      const period =
        member.periodId && member.startDate && member.endDate && member.status
          ? { startDate: member.startDate, endDate: member.endDate, status: member.status }
          : undefined
      if (member.periodId && !period) throw new Error('현재 기간을 확인할 수 없습니다.')
      const plan = planMembershipPurchase(period, product.durationMonths, today)
      const periodId = plan.extending && member.periodId ? member.periodId : crypto.randomUUID()
      const purchaseId = crypto.randomUUID()
      const paymentId = crypto.randomUUID()
      const changeId = crypto.randomUUID()
      const termsJson = createPurchaseSalesTerms({
        durationMonths: product.durationMonths,
        salesTerms: product.salesTerms,
      })
      const condition = {
        sql: `EXISTS (SELECT 1 FROM members m LEFT JOIN membership_periods p ON p.dojo_id = m.dojo_id AND p.member_id = m.id AND p.id = m.current_period_id
          JOIN membership_products product ON product.dojo_id = m.dojo_id AND product.id = ?
          WHERE m.dojo_id = ? AND m.id = ? AND m.version = ? AND m.withdrawn_at IS NULL
            AND m.current_period_id IS ? AND p.version IS ? AND product.version = ? AND product.is_active = 1)`,
        bindings: [
          validated.productId,
          dojoId,
          memberId,
          validated.memberVersion,
          validated.periodId,
          validated.periodVersion,
          validated.productVersion,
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
          const periodStatement = plan.extending
            ? database
                .prepare(
                  `UPDATE membership_periods SET end_date = ?, version = version + 1, updated_at = ? WHERE dojo_id = ? AND member_id = ? AND id = ? AND version = ? AND ${OWN_MUTATION}`,
                )
                .bind(
                  plan.periodEndDate,
                  now,
                  dojoId,
                  memberId,
                  periodId,
                  validated.periodVersion,
                  operationId,
                )
            : database
                .prepare(
                  `INSERT INTO membership_periods (id, dojo_id, member_id, start_date, end_date, created_at, updated_at)
            SELECT ?, ?, ?, ?, ?, ?, ? WHERE ${OWN_MUTATION}`,
                )
                .bind(
                  periodId,
                  dojoId,
                  memberId,
                  plan.periodStartDate,
                  plan.periodEndDate,
                  now,
                  now,
                  operationId,
                )
          return [
            periodStatement,
            database
              .prepare(
                `UPDATE members SET current_period_id = ?, version = version + 1, updated_at = ? WHERE dojo_id = ? AND id = ? AND version = ? AND ${OWN_MUTATION}`,
              )
              .bind(periodId, now, dojoId, memberId, validated.memberVersion, operationId),
            database
              .prepare(
                `INSERT INTO membership_purchases (id, dojo_id, member_id, period_id, product_id, product_name_snapshot, duration_months_snapshot,
            sales_terms_snapshot_json, calculated_start_date, calculated_end_date, created_by_admin_id, purchased_at, created_at)
            SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${OWN_MUTATION}`,
              )
              .bind(
                purchaseId,
                dojoId,
                memberId,
                periodId,
                validated.productId,
                product.productName,
                product.durationMonths,
                termsJson,
                plan.calculatedStartDate,
                plan.calculatedEndDate,
                actor.adminId,
                now,
                now,
                operationId,
              ),
            database
              .prepare(
                `INSERT INTO payments (id, dojo_id, member_id, period_id, purchase_id, method, paid_at, notes, created_by_admin_id, created_at)
            SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${OWN_MUTATION}`,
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
                operationId,
              ),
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
                plan.extending ? 'extension' : 'registration',
                plan.extending && period ? period.startDate : null,
                plan.extending && period ? period.endDate : null,
                plan.periodStartDate,
                plan.periodEndDate,
                plan.extending && period ? period.status : null,
                product.durationMonths,
                plan.daysDelta,
                plan.extending ? '상품 추가 구매' : '새 이용기간 등록',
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
                }),
                JSON.stringify({
                  periodId,
                  purchaseId,
                  paymentId,
                  ...plan,
                  memberVersion: receipt.version,
                }),
                now,
                operationId,
              ),
          ]
        },
      )
    },
  }
}
