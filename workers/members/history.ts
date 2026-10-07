import type { D1Database } from '@cloudflare/workers-types'
import type {
  MemberHistory,
  MembershipPeriodHistory,
  MembershipPurchaseHistory,
  PaymentHistory,
  MembershipRefundHistory,
  MembershipPauseHistory,
  MembershipChangeHistory,
} from '../../src/domain/types.ts'
import { MEMBER_PAGE_SIZE } from '../../src/domain/memberManagement.ts'
import { AuthError, credentialHash } from '../auth/http.ts'
import { CURRENT_MEMBER_ACTOR, type MemberActor } from './registration.ts'

type HistoryRow =
  | { rowType: 'access'; allowed: number }
  | { rowType: 'member'; id: string }
  | ({ rowType: 'period' } & MembershipPeriodHistory)
  | ({ rowType: 'purchase' } & MembershipPurchaseHistory)
  | ({ rowType: 'payment' } & PaymentHistory)
  | ({ rowType: 'refund' } & MembershipRefundHistory)
  | ({ rowType: 'pause' } & MembershipPauseHistory)
  | ({ rowType: 'change' } & MembershipChangeHistory)

const RECORDING_COLUMNS = `h.created_by_admin_id AS recordedById,
  (SELECT COALESCE(NULLIF(trim(display_name), ''), id) FROM admins WHERE id = h.created_by_admin_id) AS recordedBy,
  h.created_at AS recordedAt`

/** 지점·회원·현재 권한을 하나의 읽기 batch에 묶고 종류별 20건의 보존 이력을 반환한다. */
export function createMemberHistoryStore(database: D1Database) {
  return {
    async read(
      actor: MemberActor,
      dojoId: string,
      memberId: string,
      page: number,
      now: string,
    ): Promise<MemberHistory | undefined> {
      const session = database.withSession('first-primary')
      const authority = [
        dojoId,
        actor.adminId,
        actor.version,
        await credentialHash(actor.credential),
        now,
      ]
      const statement = (rowType: string, columns: string, table: string, order: string) =>
        session
          .prepare(
            `SELECT '${rowType}' AS rowType, ${columns}
        FROM ${table} h WHERE h.dojo_id = ? AND h.member_id = ? AND ${CURRENT_MEMBER_ACTOR}
        ORDER BY ${order} DESC, h.id DESC LIMIT ? OFFSET ?`,
          )
          .bind(dojoId, memberId, ...authority, MEMBER_PAGE_SIZE + 1, (page - 1) * MEMBER_PAGE_SIZE)
      const results = await session.batch<HistoryRow>([
        session
          .prepare(`SELECT 'access' AS rowType, ${CURRENT_MEMBER_ACTOR} AS allowed`)
          .bind(...authority),
        session
          .prepare(
            `SELECT 'member' AS rowType, id FROM members WHERE dojo_id = ? AND id = ? AND ${CURRENT_MEMBER_ACTOR}`,
          )
          .bind(dojoId, memberId, ...authority),
        statement(
          'period',
          'h.id, h.start_date AS startDate, h.end_date AS endDate, h.status',
          'membership_periods',
          'h.created_at',
        ),
        statement(
          'purchase',
          `h.id, h.period_id AS periodId, h.product_name_snapshot AS productName, h.duration_months_snapshot AS durationMonths,
          h.amount_krw AS amount, h.calculated_start_date AS calculatedStartDate, h.calculated_end_date AS calculatedEndDate,
          CAST(COALESCE(json_extract(h.sales_terms_snapshot_json, '$.description'), '') AS TEXT) AS salesTerms,
          h.sales_terms_snapshot_json AS salesTermsSnapshotJson, h.purchased_at AS purchasedAt, ${RECORDING_COLUMNS}`,
          'membership_purchases',
          'h.purchased_at',
        ),
        statement(
          'payment',
          `h.id, h.purchase_id AS purchaseId, h.amount_krw AS amount, h.method, h.paid_at AS paidAt, h.notes AS note, ${RECORDING_COLUMNS}`,
          'payments',
          'h.paid_at',
        ),
        statement(
          'refund',
          `h.id, h.period_id AS periodId, h.amount_krw AS amount, h.refund_date AS refundDate, h.reason, ${RECORDING_COLUMNS}`,
          'membership_refunds',
          'h.created_at',
        ),
        statement(
          'pause',
          `h.id, h.period_id AS periodId, h.requested_start_date AS requestedStartDate, h.requested_end_date AS requestedEndDate,
          h.actual_start_date AS actualStartDate, h.actual_end_date AS actualEndDate, h.granted_days AS grantedDays, h.recovered_days AS recoveredDays,
          h.reason, h.status, h.registered_purchase_count AS registeredPurchaseCount,
          (SELECT count(*) FROM membership_purchases purchase WHERE purchase.dojo_id=h.dojo_id AND purchase.member_id=h.member_id AND purchase.period_id=h.period_id) AS currentPurchaseCount,
          h.resolved_by_admin_id AS resolvedById,
          (SELECT COALESCE(NULLIF(trim(display_name), ''), id) FROM admins WHERE id = h.resolved_by_admin_id) AS resolvedBy, h.resolved_at AS resolvedAt, ${RECORDING_COLUMNS}`,
          'membership_pauses',
          'h.created_at',
        ),
        statement(
          'change',
          `h.id, h.period_id AS periodId, h.kind, h.before_start_date AS beforeStartDate, h.before_end_date AS beforeEndDate,
          h.after_start_date AS afterStartDate, h.after_end_date AS afterEndDate, h.before_status AS beforeStatus, h.after_status AS afterStatus,
          h.duration_months AS durationMonths, h.days_delta AS daysDelta, h.reason, h.created_at AS createdAt, ${RECORDING_COLUMNS}`,
          'membership_period_changes',
          'h.created_at',
        ),
      ])
      if (results.some((result) => !result.success))
        throw new Error('회원 이력 조회에 실패했습니다.')
      const access = results[0].results[0]
      if (access?.rowType !== 'access' || access.allowed !== 1)
        throw new AuthError('FORBIDDEN', '현재 이력 조회 권한이 없습니다.', 403)
      if (results[1].results[0]?.rowType !== 'member') return undefined
      const bounded = results
        .slice(2)
        .flatMap((result) => result.results.slice(0, MEMBER_PAGE_SIZE))
      return {
        branchId: dojoId,
        memberId,
        periods: bounded
          .filter((row) => row.rowType === 'period')
          .map(({ rowType: _type, ...entry }) => entry),
        purchases: bounded
          .filter((row) => row.rowType === 'purchase')
          .map(({ rowType: _type, ...entry }) => entry),
        payments: bounded
          .filter((row) => row.rowType === 'payment')
          .map(({ rowType: _type, ...entry }) => entry),
        refunds: bounded
          .filter((row) => row.rowType === 'refund')
          .map(({ rowType: _type, ...entry }) => entry),
        pauses: bounded
          .filter((row) => row.rowType === 'pause')
          .map(({ rowType: _type, ...entry }) => entry),
        changes: bounded
          .filter((row) => row.rowType === 'change')
          .map(({ rowType: _type, ...entry }) => entry),
        pagination: {
          page,
          pageSize: MEMBER_PAGE_SIZE,
          hasMore: results.slice(2).some((result) => result.results.length > MEMBER_PAGE_SIZE),
        },
      }
    },
  }
}
