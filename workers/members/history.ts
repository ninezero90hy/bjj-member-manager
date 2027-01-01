import { effectivePeriodId } from '../memberships/prepaid.ts'
import { PAYMENT_DATE_HEAD, PAYMENT_NOT_CANCELLED } from '../memberships/payment-dates.ts'
import {
  COMPENSATION_CANDIDATE_JSON,
  readCompensationCorrectionCandidate,
} from '../memberships/compensation-corrections.ts'
import { MEMBERSHIP_GENERAL_EDITABLE, NO_OPEN_PAUSE } from '../memberships/current.ts'
import { seoulDateAt } from '../../src/domain/membership.ts'
import { refundEffectiveDateSql } from '../memberships/refund-effective-date.ts'
import { exhaustionAuditValue } from '../memberships/exhausted-pauses.ts'
import { REFUND_PAUSE_HISTORY } from '../memberships/refund-pause-resolutions.ts'
import {
  PURCHASE_CANCELLED,
  PURCHASE_CANCELLATION_AUDIT_PREFIX,
} from '../memberships/purchase-cancellations.ts'
import { UNKNOWN_PURCHASE_DATE_HEADER } from '../../src/domain/productManagement.ts'
import { SESSION_ADJUSTMENT } from '../memberships/session-adjustments.ts'
import type { D1Database } from '@cloudflare/workers-types'
import type {
  MemberHistory,
  AttendanceSessionHistory,
  MembershipPeriodHistory,
  MembershipPurchaseHistory,
  PaymentHistory,
  PaymentDateChange,
  MembershipRefundHistory,
  MembershipPauseHistory,
  MembershipChangeHistory,
  ScheduleHistoryDates,
  MembershipSessionAdjustmentHistory,
  MembershipSessionEndHistory,
} from '../../src/domain/types.ts'
import { AuthError, credentialHash, isRecord } from '../auth/http.ts'
import { CURRENT_MEMBER_ACTOR, type MemberActor } from './registration.ts'

type PurchaseHistoryRow = MembershipPurchaseHistory & {
  cancelledAt: string | null
  cancellationReason: string | null
  cancelledBy: string | null
  weeklyAttendanceDays: number | null
}

type SessionEndRow = Omit<MembershipSessionEndHistory, 'source'> & {
  source: MembershipSessionEndHistory['source']
  attendanceId: string | null
  adjustmentId: string | null
  recordedById: string | null
}

type HistoryRow =
  | { rowType: 'access'; allowed: number }
  | { rowType: 'member'; id: string }
  | ({ rowType: 'period' } & MembershipPeriodHistory)
  | ({ rowType: 'purchase' } & PurchaseHistoryRow)
  | ({ rowType: 'payment'; dateChangesJson: string; cancelledFlag: number } & PaymentHistory)
  | ({ rowType: 'refund' } & MembershipRefundHistory)
  | ({ rowType: 'pause'; schedulesJson: string } & MembershipPauseHistory)
  | ({ rowType: 'change'; schedulesJson: string } & MembershipChangeHistory)
  | ({
      rowType: 'correction'
      originalChangeId: string
      beforeAppliedDays: number
      afterAppliedDays: number
      periodVersion: number
    } & MembershipChangeHistory)
  | { rowType: 'correctionCandidate'; candidate: string | null }
  | ({ rowType: 'sessionAdjustment' } & MembershipSessionAdjustmentHistory)
  | ({ rowType: 'sessionAttendance' } & AttendanceSessionHistory)
  | ({ rowType: 'sessionEnd' } & SessionEndRow)

function scheduleHistorySql(condition: string) {
  return `(SELECT json_group_array(json_object('id', schedule.id,
      'productName',purchase.product_name_snapshot,'beforeStartDate',changed.before_start_date,
      'beforeEndDate',changed.before_end_date,'afterStartDate',changed.after_start_date,'afterEndDate',changed.after_end_date))
    FROM membership_schedule_changes changed
    JOIN membership_schedules schedule ON schedule.id=changed.schedule_id
    LEFT JOIN membership_purchases purchase ON purchase.id=schedule.purchase_id
    WHERE schedule.dojo_id=h.dojo_id AND schedule.member_id=h.member_id AND schedule.period_id=h.period_id AND ${condition})`
}

function scheduledChanges(json: string): { scheduledChanges?: ScheduleHistoryDates[] } {
  const decoded: unknown = JSON.parse(json)
  if (!Array.isArray(decoded)) throw new Error('일정 변경 이력이 잘못되었습니다.')
  const changes = decoded.map((row: unknown) => {
    if (
      !isRecord(row) ||
      typeof row.id !== 'string' ||
      (row.productName !== null && typeof row.productName !== 'string') ||
      typeof row.beforeStartDate !== 'string' ||
      typeof row.beforeEndDate !== 'string' ||
      typeof row.afterStartDate !== 'string' ||
      typeof row.afterEndDate !== 'string'
    )
      throw new Error('일정 변경 이력이 잘못되었습니다.')
    return {
      id: row.id,
      productName: row.productName,
      beforeStartDate: row.beforeStartDate,
      beforeEndDate: row.beforeEndDate,
      afterStartDate: row.afterStartDate,
      afterEndDate: row.afterEndDate,
    }
  })
  return changes.length ? { scheduledChanges: changes } : {}
}

function paymentDateChanges(json: string): PaymentDateChange[] {
  const decoded: unknown = JSON.parse(json)
  if (!Array.isArray(decoded)) throw new Error('결제일 정정 이력을 확인할 수 없습니다.')
  return decoded.map((entry: unknown) => {
    if (
      !isRecord(entry) ||
      typeof entry.sequence !== 'number' ||
      (entry.beforeDate !== null && typeof entry.beforeDate !== 'string') ||
      typeof entry.afterDate !== 'string' ||
      typeof entry.reason !== 'string' ||
      typeof entry.recordedBy !== 'string' ||
      typeof entry.recordedById !== 'string' ||
      typeof entry.recordedAt !== 'string'
    )
      throw new Error('결제일 정정 이력을 확인할 수 없습니다.')
    return {
      sequence: entry.sequence,
      beforeDate: entry.beforeDate,
      afterDate: entry.afterDate,
      reason: entry.reason,
      recordedBy: entry.recordedBy,
      recordedById: entry.recordedById,
      recordedAt: entry.recordedAt,
    }
  })
}

function sessionEndFromRow(row: SessionEndRow): MembershipSessionEndHistory {
  const { source, attendanceId, adjustmentId, recordedById, ...entry } = row
  if (source === 'attendance' && attendanceId) return { ...entry, source, attendanceId }
  if (source === 'adjustment' && adjustmentId && recordedById)
    return { ...entry, source, adjustmentId, recordedById }
  throw new Error('횟수권 이용 종료 이력을 확인할 수 없습니다.')
}

/** 개월권의 기존 응답 형식을 보존하고 횟수권에만 구매 횟수를 전달한다. */
export function purchaseHistoryTerms(row: MembershipPurchaseHistory): MembershipPurchaseHistory {
  const { totalSessions, initialRemainingSessions, initialRemainingReason, ...purchase } = row
  if (purchase.durationMonths !== null) return purchase
  return { ...purchase, totalSessions, initialRemainingSessions, initialRemainingReason }
}

/** 구형 화면이 이관 시각을 구매일로 해석하지 않도록 갱신을 요구한다. */
export function requirePurchaseDateSupport(request: Request, history: MemberHistory): void {
  if (
    request.headers.get(UNKNOWN_PURCHASE_DATE_HEADER) !== '1' &&
    history.purchases.some((purchase) => purchase.purchasedAt === null)
  )
    throw new AuthError(
      'HISTORY_CLIENT_OUTDATED',
      '구매 이력을 확인하려면 화면을 새로고침해주세요.',
      409,
    )
}

/** 이전 SPA가 읽을 수 있는 개월권 이력과 결제의 형식을 보존한다. */
export function legacyMembershipHistory(history: MemberHistory): MemberHistory {
  const {
    sessionAdjustments: _sessionAdjustments,
    sessionAttendances: _sessionAttendances,
    sessionEnds: _sessionEnds,
    correctionCandidate: _correctionCandidate,
    ...common
  } = history
  const sessionPeriods = new Set(
    history.periods.filter((period) => period.type === 'sessions').map((period) => period.id),
  )
  const isMonthPeriod = (entry: { periodId: string }) => !sessionPeriods.has(entry.periodId)
  const purchases = history.purchases.filter((purchase) => purchase.durationMonths !== null)
  const excludedPurchases = new Set(
    history.purchases
      .filter((purchase) => purchase.durationMonths === null)
      .map((purchase) => purchase.id),
  )
  return {
    ...common,
    periods: history.periods.filter((period) => !sessionPeriods.has(period.id)),
    purchases,
    payments: history.payments.filter((payment) => !excludedPurchases.has(payment.purchaseId)),
    refunds: history.refunds.filter(isMonthPeriod),
    pauses: history.pauses.filter(isMonthPeriod),
    changes: history.changes.filter(isMonthPeriod),
  }
}

/** 구형 관리자 화면은 정정 이력을 기존 기간 변경 형식으로 읽는다. */
export function legacyCompensationHistory(history: MemberHistory): MemberHistory {
  const { correctionCandidate: _candidate, ...common } = history
  return {
    ...common,
    changes: history.changes.map((change) => {
      if (change.kind !== 'compensation_correction') return change
      const { correction: _correction, ...entry } = change
      return { ...entry, kind: 'adjustment' }
    }),
  }
}

const PURCHASE_CANCELLATION = `FROM audit_logs cancellation
  WHERE cancellation.id='${PURCHASE_CANCELLATION_AUDIT_PREFIX}' || h.id
    AND cancellation.dojo_id=h.dojo_id AND cancellation.member_id=h.member_id
    AND cancellation.operation='${PURCHASE_CANCELLED}' AND cancellation.target_type='membership_purchase'
    AND cancellation.target_id=h.id`

const RECORDING_COLUMNS = `h.created_by_admin_id AS recordedById,
  (SELECT COALESCE(NULLIF(trim(display_name), ''), id) FROM admins WHERE id = h.created_by_admin_id) AS recordedBy,
  h.created_at AS recordedAt`

/** 지점·회원·현재 권한을 하나의 읽기 batch에 묶고 종류별 전체 보존 이력을 반환한다. */
export function createMemberHistoryStore(database: D1Database) {
  return {
    async read(
      actor: MemberActor,
      dojoId: string,
      memberId: string,
      _page: number,
      now: string,
    ): Promise<MemberHistory | undefined> {
      const date = seoulDateAt(new Date(now))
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
        ORDER BY ${order} DESC, h.id DESC`,
          )
          .bind(dojoId, memberId, ...authority)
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
          "h.id, h.start_date AS startDate, h.end_date AS endDate, h.status, CASE WHEN h.membership_type = 'sessions' THEN 'sessions' END AS type",
          'membership_periods',
          'h.created_at',
        ),
        statement(
          'purchase',
          `h.id, h.period_id AS periodId, h.product_name_snapshot AS productName, h.duration_months_snapshot AS durationMonths,
          h.weekly_attendance_days AS weeklyAttendanceDays, h.total_sessions AS totalSessions, h.initial_remaining_sessions AS initialRemainingSessions,
          h.initial_remaining_reason AS initialRemainingReason,
          h.calculated_start_date AS calculatedStartDate, h.calculated_end_date AS calculatedEndDate, h.end_date_reason AS endDateReason,
          CAST(COALESCE(json_extract(h.sales_terms_snapshot_json, '$.description'), '') AS TEXT) AS salesTerms,
          h.sales_terms_snapshot_json AS salesTermsSnapshotJson,
          CASE WHEN h.purchase_date_unknown = 1 THEN NULL ELSE h.purchased_at END AS purchasedAt, ${RECORDING_COLUMNS},
          (SELECT cancellation.created_at ${PURCHASE_CANCELLATION}) AS cancelledAt,
          (SELECT cancellation.reason ${PURCHASE_CANCELLATION}) AS cancellationReason,
          (SELECT COALESCE((SELECT NULLIF(trim(display_name), '') FROM admins WHERE id=cancellation.actor_admin_id),
            cancellation.actor_admin_id) ${PURCHASE_CANCELLATION}) AS cancelledBy`,
          'membership_purchases',
          'h.purchased_at',
        ),
        statement(
          'payment',
          `h.id, h.purchase_id AS purchaseId, h.method, h.paid_at AS paidAt, h.notes AS note, ${RECORDING_COLUMNS},
          COALESCE((SELECT c.after_date ${PAYMENT_DATE_HEAD}),h.actual_paid_date) AS actualPaidDate,
          NOT (${PAYMENT_NOT_CANCELLED}) AS cancelledFlag,
          (SELECT json_group_array(json(change_entry)) FROM (
            SELECT json_object('sequence',c.sequence,'beforeDate',c.before_date,'afterDate',c.after_date,
              'reason',c.reason,'recordedAt',c.created_at,'recordedById',c.created_by_admin_id,'recordedBy',
              COALESCE((SELECT NULLIF(trim(display_name),'') FROM admins WHERE id=c.created_by_admin_id),c.created_by_admin_id)) AS change_entry
            FROM payment_date_corrections c WHERE c.dojo_id=h.dojo_id AND c.payment_id=h.id
            ORDER BY c.sequence DESC
          )) AS dateChangesJson`,
          'payments',
          'h.paid_at',
        ),
        statement(
          'refund',
          `h.id, h.period_id AS periodId, h.refund_date AS refundDate, CASE WHEN h.reservation_payment IS NULL THEN ${refundEffectiveDateSql('h')} END AS endedOn,
          h.reservation_payment AS reservationPayment, h.reason, ${RECORDING_COLUMNS}`,
          'membership_refunds',
          'h.created_at',
        ),
        statement(
          'pause',
          `h.id, h.period_id AS periodId, h.requested_start_date AS requestedStartDate, h.requested_end_date AS requestedEndDate,
          h.actual_start_date AS actualStartDate, h.actual_end_date AS actualEndDate, h.granted_days AS grantedDays, h.recovered_days AS recoveredDays,
          h.reason, h.status, h.registered_purchase_count AS registeredPurchaseCount,
          (SELECT count(*) FROM membership_purchases purchase WHERE purchase.dojo_id=h.dojo_id AND purchase.member_id=h.member_id AND purchase.period_id=h.period_id) AS currentPurchaseCount,
          ${REFUND_PAUSE_HISTORY} AS refundResolution,
          ${exhaustionAuditValue('created_at')} AS exhaustionCancelledAt,
          ${exhaustionAuditValue('reason')} AS exhaustionReason,
          ${scheduleHistorySql("changed.pause_id=h.id AND changed.operation='pause'")} AS schedulesJson,
          h.resolved_by_admin_id AS resolvedById,
          (SELECT COALESCE(NULLIF(trim(display_name), ''), id) FROM admins WHERE id = h.resolved_by_admin_id) AS resolvedBy, h.resolved_at AS resolvedAt, ${RECORDING_COLUMNS}`,
          'membership_pauses',
          'h.created_at',
        ),
        statement(
          'change',
          `h.id, h.period_id AS periodId, h.kind, h.before_start_date AS beforeStartDate, h.before_end_date AS beforeEndDate,
          h.after_start_date AS afterStartDate, h.after_end_date AS afterEndDate, h.before_status AS beforeStatus, h.after_status AS afterStatus,
          h.duration_months AS durationMonths, h.days_delta AS daysDelta, h.pause_id AS pauseId, h.refund_id AS refundId, h.reason, h.created_at AS createdAt, ${RECORDING_COLUMNS},
          ${scheduleHistorySql('changed.change_id=h.id')} AS schedulesJson`,
          'membership_period_changes',
          'h.created_at',
        ),
        statement(
          'correction',
          `h.id, h.period_id AS periodId, 'compensation_correction' AS kind,
          h.start_date AS beforeStartDate, h.before_end_date AS beforeEndDate,
          h.start_date AS afterStartDate, h.after_end_date AS afterEndDate, 'active' AS beforeStatus,
          'active' AS afterStatus, NULL AS durationMonths, h.after_days-h.before_days AS daysDelta,
          h.original_change_id AS originalChangeId, h.before_days AS beforeAppliedDays,
          h.after_days AS afterAppliedDays, h.period_version_before AS periodVersion,
          h.reason, h.created_at AS createdAt, ${RECORDING_COLUMNS}`,
          'membership_compensation_corrections',
          'h.period_version_before',
        ),
        session
          .prepare(
            `SELECT 'correctionCandidate' AS rowType, ${COMPENSATION_CANDIDATE_JSON} AS candidate
          FROM members m JOIN membership_periods p ON p.dojo_id=m.dojo_id AND p.member_id=m.id AND p.id=${effectivePeriodId('?')}
          WHERE m.dojo_id=? AND m.id=? AND m.withdrawn_at IS NULL AND ${MEMBERSHIP_GENERAL_EDITABLE}
            AND ${NO_OPEN_PAUSE} AND ${CURRENT_MEMBER_ACTOR}`,
          )
          .bind(date, dojoId, memberId, date, date, date, date, ...authority),
        statement(
          'sessionEnd',
          `h.id, h.period_id AS periodId, h.source, h.attendance_id AS attendanceId,
          h.adjustment_id AS adjustmentId, h.before_end_date AS beforeEndDate, h.ended_on AS endedOn,
          h.before_remaining_sessions AS beforeRemainingSessions, h.reason,
          h.admin_id AS recordedById, h.created_at AS recordedAt,
          CASE WHEN h.source = 'attendance' THEN '시스템'
            ELSE COALESCE((SELECT NULLIF(trim(display_name), '') FROM admins WHERE id=h.admin_id),
              h.admin_id) END AS recordedBy`,
          'membership_session_ends',
          'h.created_at',
        ),
        session
          .prepare(
            `SELECT 'sessionAdjustment' AS rowType, h.id, h.target_id AS periodId,
            json_extract(h.before_json, '$.remainingSessions') AS beforeRemainingSessions,
            json_extract(h.after_json, '$.remainingSessions') AS afterRemainingSessions, h.reason,
            h.actor_admin_id AS recordedById,
            (SELECT COALESCE(NULLIF(trim(display_name), ''), id) FROM admins WHERE id = h.actor_admin_id) AS recordedBy,
            h.created_at AS recordedAt
          FROM audit_logs h WHERE h.dojo_id = ? AND h.member_id = ? AND h.operation = ?
            AND ${CURRENT_MEMBER_ACTOR} ORDER BY h.created_at DESC, h.id DESC`,
          )
          .bind(dojoId, memberId, SESSION_ADJUSTMENT, ...authority),
        session
          .prepare(
            `SELECT 'sessionAttendance' AS rowType, attendance.id, attendance.contract_period_id AS periodId,
          attendance.attendance_date AS attendanceDate, attendance.created_at AS recordedAt,
          attendance.remaining_sessions_after AS remainingSessions,
          COALESCE(NULLIF(trim(admin.display_name),''),admin.id,device.name,'등록 기기') AS recordedBy
          FROM attendances attendance
          LEFT JOIN admins admin ON admin.id=attendance.created_by_admin_id
          LEFT JOIN kiosk_devices device ON device.dojo_id=attendance.dojo_id AND device.id=attendance.kiosk_device_id
          WHERE attendance.dojo_id = ? AND attendance.member_id = ? AND attendance.contract_type = 'sessions' AND ${CURRENT_MEMBER_ACTOR}
          ORDER BY attendance.attendance_date DESC,attendance.id DESC`,
          )
          .bind(dojoId, memberId, ...authority),
      ])
      if (results.some((result) => !result.success))
        throw new Error('회원 이력 조회에 실패했습니다.')
      const access = results[0].results[0]
      if (access?.rowType !== 'access' || access.allowed !== 1)
        throw new AuthError('FORBIDDEN', '현재 이력 조회 권한이 없습니다.', 403)
      if (results[1].results[0]?.rowType !== 'member') return undefined
      const rows = results.slice(2).flatMap((result) => result.results)
      const periods: MembershipPeriodHistory[] = rows
        .filter((row) => row.rowType === 'period')
        .map(({ rowType: _type, type, ...period }) =>
          type === 'sessions' ? { ...period, type } : period,
        )
      const sessionPeriodIds = new Set(
        periods.filter((period) => period.type === 'sessions').map((period) => period.id),
      )
      const sessionAdjustments = rows
        .filter((row) => row.rowType === 'sessionAdjustment')
        .map(({ rowType: _type, ...entry }) => entry)
      const sessionAttendances = rows
        .filter((row) => row.rowType === 'sessionAttendance')
        .map(({ rowType: _type, ...entry }) => entry)
      const sessionEnds = rows
        .filter((row) => row.rowType === 'sessionEnd')
        .map(({ rowType: _type, ...entry }) => sessionEndFromRow(entry))
      const correctionCandidate = readCompensationCorrectionCandidate(
        rows.find((row) => row.rowType === 'correctionCandidate')?.candidate,
      )
      const corrections = rows
        .filter((row) => row.rowType === 'correction')
        .map(
          ({
            rowType: _type,
            originalChangeId,
            beforeAppliedDays,
            afterAppliedDays,
            periodVersion: _version,
            ...entry
          }) => ({
            ...entry,
            correction: { originalChangeId, beforeAppliedDays, afterAppliedDays },
          }),
        )
      const changes = rows
        .filter((row) => row.rowType === 'change')
        .map(({ rowType: _type, pauseId, refundId, schedulesJson, ...entry }) => {
          if (!sessionPeriodIds.has(entry.periodId))
            return { ...entry, ...scheduledChanges(schedulesJson) }
          return { ...entry, ...(pauseId ? { pauseId } : {}), ...(refundId ? { refundId } : {}) }
        })
      return {
        branchId: dojoId,
        memberId,
        ...(sessionAdjustments.length ? { sessionAdjustments } : {}),
        ...(sessionAttendances.length ? { sessionAttendances } : {}),
        ...(sessionEnds.length ? { sessionEnds } : {}),
        periods,
        purchases: rows
          .filter((row) => row.rowType === 'purchase')
          .map(
            ({
              rowType: _type,
              endDateReason,
              cancelledAt,
              cancellationReason,
              cancelledBy,
              weeklyAttendanceDays,
              ...entry
            }) =>
              purchaseHistoryTerms({
                ...entry,
                ...(endDateReason ? { endDateReason } : {}),
                ...(weeklyAttendanceDays === null ? {} : { weeklyAttendanceDays }),
                ...(cancelledAt && cancellationReason && cancelledBy
                  ? { cancellation: { cancelledAt, reason: cancellationReason, cancelledBy } }
                  : {}),
              }),
          ),
        payments: rows
          .filter((row) => row.rowType === 'payment')
          .map(({ rowType: _type, dateChangesJson, cancelledFlag, ...entry }) => ({
            ...entry,
            cancelled: cancelledFlag === 1,
            dateChanges: paymentDateChanges(dateChangesJson),
          })),
        refunds: rows
          .filter((row) => row.rowType === 'refund')
          .map(({ rowType: _type, reservationPayment, endedOn, ...entry }) => ({
            ...entry,
            ...(reservationPayment ? { reservationPayment } : {}),
            ...(endedOn ? { endedOn } : {}),
          })),
        pauses: rows
          .filter((row) => row.rowType === 'pause')
          .map(
            ({
              rowType: _type,
              refundResolution,
              exhaustionCancelledAt,
              exhaustionReason,
              schedulesJson,
              ...entry
            }) => ({
              ...entry,
              ...scheduledChanges(schedulesJson),
              ...(exhaustionCancelledAt ? { exhaustionCancelledAt, exhaustionReason } : {}),
              ...(refundResolution ? { refundResolution } : {}),
            }),
          ),
        ...(correctionCandidate ? { correctionCandidate } : {}),
        changes: [...corrections, ...changes].sort((left, right) =>
          right.createdAt.localeCompare(left.createdAt),
        ),
      }
    },
  }
}
