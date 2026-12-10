import { createHash } from 'node:crypto'
import type { D1Database, D1PreparedStatement } from '@cloudflare/workers-types'
import { seoulDateAt } from '../../src/domain/membership.ts'
import { planGwangjuMigration, type GwangjuMigrationPlan } from './plan.ts'

const DOJO_ID = 'rouge-gwangju'
const REASON = '광주점 데이터 이관으로 기존 잔여 횟수 반영'
const INITIAL_REASON = '광주점 데이터 이관으로 기존 잔여 횟수 반영'
const SALES_TERMS = JSON.stringify({
  version: 'gwangju-import-v1',
  description: '광주점 기존 계약의 확정 이용기간',
  startDayIncluded: true,
  weekendHolidayAutoExtension: null,
  minimumDaysGuaranteed: null,
})

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

function stableId(runId: string, category: string, sourceId: string): string {
  return `gwangju-${category}-${digest(JSON.stringify([runId, category, sourceId])).slice(0, 32)}`
}

/** 재실행에서는 마커만 신뢰하지 않고 원래 적재 결과가 온전한지 대조한다. */
async function verifyCompleted(
  session: ReturnType<D1Database['withSession']>,
  plan: GwangjuMigrationPlan,
  runId: string,
  actorAdminId: string,
  createdAt: string,
): Promise<void> {
  const [links, products, extras, adjustments] = await session.batch<Record<string, unknown>>([
    session
      .prepare(
        `SELECT l.source_id AS sourceId, l.member_id AS memberId, l.period_id AS periodId,
      l.product_id AS productId, l.purchase_id AS purchaseId, m.current_period_id AS currentPeriodId,
      m.name AS memberName, m.phone AS memberPhone, m.registered_date AS registeredDate, m.notes AS note,
      m.version AS memberVersion, p.version AS periodVersion,
      p.start_date AS startDate, p.end_date AS endDate, p.status AS status, p.membership_type AS periodType,
      p.weekly_attendance_days AS periodWeeklyDays, p.import_source AS importSource,
      p.import_total_sessions AS importTotal, p.import_initial_remaining_sessions AS importInitial,
      p.remaining_sessions AS remainingSessions,
      purchase.calculated_start_date AS purchaseStart, purchase.calculated_end_date AS purchaseEnd,
      purchase.purchase_date_unknown AS purchaseDateUnknown, purchase.product_id AS purchaseProductId,
      purchase.membership_type AS purchaseType, purchase.weekly_attendance_days AS purchaseWeeklyDays,
      purchase.total_sessions AS purchaseTotal, purchase.initial_remaining_sessions AS purchaseInitial,
      purchase.created_by_admin_id AS purchaseActor, purchase.created_at AS purchaseCreatedAt, purchase.purchased_at AS purchaseAt,
      purchase.product_name_snapshot AS purchaseName, purchase.duration_months_snapshot AS purchaseDuration,
      purchase.sales_terms_snapshot_json AS purchaseTerms, purchase.initial_remaining_reason AS purchaseInitialReason,
      purchase.id AS matchedPurchaseId
      FROM gwangju_import_contracts l
      JOIN members m ON m.dojo_id=l.dojo_id AND m.id=l.member_id
      JOIN membership_periods p ON p.dojo_id=l.dojo_id AND p.member_id=l.member_id AND p.id=l.period_id
      LEFT JOIN membership_purchases purchase ON purchase.dojo_id=l.dojo_id AND purchase.member_id=l.member_id
        AND purchase.period_id=l.period_id AND purchase.id=l.purchase_id
      WHERE l.run_id=?`,
      )
      .bind(runId),
    session
      .prepare(
        'SELECT id, name, membership_type AS type, duration_months AS durationMonths, weekly_attendance_days AS weeklyDays, total_sessions AS totalSessions, is_active AS active FROM membership_products WHERE dojo_id = ?',
      )
      .bind(DOJO_ID),
    session
      .prepare(
        `SELECT
      (SELECT count(*) FROM membership_purchases p JOIN gwangju_import_contracts l ON l.dojo_id=p.dojo_id AND l.member_id=p.member_id AND l.period_id=p.period_id WHERE l.run_id=?) AS purchases,
      (SELECT count(*) FROM payments p JOIN gwangju_import_contracts l ON l.dojo_id=p.dojo_id AND l.member_id=p.member_id AND l.period_id=p.period_id WHERE l.run_id=?) AS payments,
      (SELECT count(*) FROM audit_logs a JOIN gwangju_import_contracts l ON l.dojo_id=a.dojo_id AND l.member_id=a.member_id AND l.period_id=a.target_id WHERE l.run_id=? AND a.operation='membership_session_adjustment') AS adjustments`,
      )
      .bind(runId, runId, runId),
    session
      .prepare(
        `SELECT a.id, a.member_id AS memberId, a.target_id AS targetId,
      a.target_type AS targetType, a.actor_admin_id AS actorId, a.reason, a.created_at AS createdAt,
      json_extract(a.before_json, '$.remainingSessions') AS beforeRemaining,
      json_extract(a.after_json, '$.remainingSessions') AS afterRemaining
      FROM audit_logs a JOIN gwangju_import_contracts l ON l.dojo_id=a.dojo_id AND l.member_id=a.member_id AND l.period_id=a.target_id
      WHERE l.run_id=? AND a.operation='membership_session_adjustment'`,
      )
      .bind(runId),
  ])
  if (
    links.results.length !== 318 ||
    products.results.length !== 19 ||
    extras.results[0]?.purchases !== 306 ||
    extras.results[0]?.payments !== 0 ||
    extras.results[0]?.adjustments !== 2
  )
    throw new Error('이관 저장 상태가 불완전하여 재실행을 차단했습니다.')
  const bySource = new Map(links.results.map((row) => [row.sourceId, row]))
  const byProduct = new Map(products.results.map((row) => [row.id, row]))
  for (const product of plan.products) {
    const saved = byProduct.get(stableId(runId, 'product', product.sourceId))
    if (
      !saved ||
      saved.name !== product.name ||
      saved.type !== product.type ||
      saved.durationMonths !== product.durationMonths ||
      saved.weeklyDays !== product.weeklyAttendanceDays ||
      saved.totalSessions !== product.totalSessions ||
      saved.active !== 1
    )
      throw new Error('이관 상품 대조에 실패해 재실행을 차단했습니다.')
  }
  for (const contract of plan.contracts) {
    const saved = bySource.get(contract.sourceId)
    const product = plan.products.find((item) => item.sourceId === contract.productSourceId)
    if (!product) throw new Error('이관 상품 연결을 확인해주세요.')
    const initial =
      product.totalSessions === null || contract.remainingSessions === null
        ? null
        : Math.min(product.totalSessions, contract.remainingSessions)
    const adjusted =
      initial !== null &&
      contract.remainingSessions !== null &&
      contract.remainingSessions > initial
    const periodId = stableId(runId, 'period', contract.sourceId)
    const purchaseId = contract.withoutPurchase
      ? null
      : stableId(runId, 'purchase', contract.sourceId)
    if (
      !saved ||
      saved.memberId !== stableId(runId, 'member', contract.sourceId) ||
      saved.periodId !== periodId ||
      saved.currentPeriodId !== periodId ||
      saved.productId !== stableId(runId, 'product', contract.productSourceId) ||
      saved.purchaseId !== purchaseId ||
      saved.startDate !== contract.startDate ||
      saved.endDate !== contract.endDate ||
      saved.memberName !== contract.name ||
      saved.memberPhone !== contract.phone ||
      saved.registeredDate !== contract.registeredDate ||
      saved.note !== contract.note ||
      saved.memberVersion !== (adjusted ? 2 : 1) ||
      saved.periodVersion !== (adjusted ? 2 : 1) ||
      saved.status !== 'active' ||
      saved.periodType !== product.type ||
      saved.periodWeeklyDays !== product.weeklyAttendanceDays ||
      saved.importSource !== (contract.withoutPurchase ? 'gwangju-import' : null) ||
      saved.importTotal !== (contract.withoutPurchase ? product.totalSessions : null) ||
      saved.importInitial !== (contract.withoutPurchase ? initial : null) ||
      saved.remainingSessions !== contract.remainingSessions ||
      (purchaseId !== null &&
        (saved.purchaseStart !== contract.startDate ||
          saved.purchaseEnd !== contract.endDate ||
          saved.purchaseDateUnknown !== 1 ||
          saved.purchaseProductId !== saved.productId ||
          saved.purchaseType !== product.type ||
          saved.purchaseWeeklyDays !== product.weeklyAttendanceDays ||
          saved.purchaseTotal !== product.totalSessions ||
          saved.purchaseInitial !== initial ||
          saved.purchaseName !== product.name ||
          saved.purchaseDuration !== product.durationMonths ||
          saved.purchaseTerms !== SALES_TERMS ||
          saved.purchaseInitialReason !==
            (initial !== null && initial !== product.totalSessions ? INITIAL_REASON : '') ||
          saved.purchaseActor !== actorAdminId ||
          saved.purchaseCreatedAt !== createdAt ||
          saved.purchaseAt !== createdAt))
    )
      throw new Error('이관 계약 대조에 실패해 재실행을 차단했습니다.')
  }
  const expected = plan.contracts.filter((contract) => {
    const product = plan.products.find((item) => item.sourceId === contract.productSourceId)
    return (
      product?.totalSessions !== null &&
      product?.totalSessions !== undefined &&
      contract.remainingSessions !== null &&
      contract.remainingSessions > product.totalSessions
    )
  })
  for (const contract of expected) {
    const product = plan.products.find((item) => item.sourceId === contract.productSourceId)
    const saved = adjustments.results.find(
      (row) => row.id === stableId(runId, 'adjustment', contract.sourceId),
    )
    if (
      !saved ||
      saved.memberId !== stableId(runId, 'member', contract.sourceId) ||
      saved.targetId !== stableId(runId, 'period', contract.sourceId) ||
      saved.targetType !== 'membership_period' ||
      saved.actorId !== actorAdminId ||
      saved.createdAt !== createdAt ||
      saved.reason !== REASON ||
      saved.beforeRemaining !== product?.totalSessions ||
      saved.afterRemaining !== contract.remainingSessions
    )
      throw new Error('이관 조정 감사 대조에 실패해 재실행을 차단했습니다.')
  }
}

/** 외부에서 실제 DB를 열지 않는다. 지정된 격리 D1의 원자적 batch만 사용한다. */
export async function applyGwangjuMigration(
  database: D1Database,
  rawInput: unknown,
  runId: string,
  actorAdminId: string,
  now: string,
  approval: unknown,
): Promise<'applied' | 'already-applied'> {
  if (!/^[a-zA-Z0-9_-]{1,100}$/.test(runId) || !actorAdminId.trim())
    throw new Error('이관 회차 또는 기록자를 확인해주세요.')
  if (
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(now) ||
    !Number.isFinite(Date.parse(now))
  )
    throw new Error('이관 기록 시각을 확인해주세요.')
  const plan = planGwangjuMigration(rawInput, approval)
  const fingerprint = digest(JSON.stringify({ plan, actorAdminId }))
  const session = database.withSession('first-primary')
  const current = await session
    .prepare(
      'SELECT id, input_hash AS inputHash, created_at AS createdAt FROM gwangju_import_runs WHERE dojo_id = ?',
    )
    .bind(DOJO_ID)
    .first<{ id: string; inputHash: string; createdAt: string }>()
  if (current) {
    if (current.id === runId && current.inputHash === fingerprint) {
      await verifyCompleted(session, plan, runId, actorAdminId, current.createdAt)
      return 'already-applied'
    }
    throw new Error('기존 이관 회차 또는 입력이 일치하지 않습니다.')
  }

  if (plan.referenceDate !== seoulDateAt(new Date(now)))
    throw new Error('이관 기준일은 기록 시각의 한국 날짜와 일치해야 합니다.')

  const sql: D1PreparedStatement[] = [
    session
      .prepare(
        `INSERT INTO gwangju_import_runs (id, dojo_id, input_hash, actor_admin_id, excluded_source_id, created_at)
      VALUES (CASE WHEN EXISTS (SELECT 1 FROM dojos WHERE id = ? AND slug = 'gwangju')
        AND EXISTS (SELECT 1 FROM admins a WHERE a.id = ? AND a.disabled_at IS NULL AND
          (a.role = 'super_admin' OR EXISTS (SELECT 1 FROM admin_dojo_permissions ap WHERE ap.admin_id = a.id AND ap.dojo_id = ?)))
        AND NOT EXISTS (SELECT 1 FROM members WHERE dojo_id = ?)
        AND NOT EXISTS (SELECT 1 FROM membership_products WHERE dojo_id = ?)
        THEN ? ELSE NULL END, ?, ?, ?, ?, ?)`,
      )
      .bind(
        DOJO_ID,
        actorAdminId,
        DOJO_ID,
        DOJO_ID,
        DOJO_ID,
        runId,
        DOJO_ID,
        fingerprint,
        actorAdminId,
        plan.excludedSourceId,
        now,
      ),
  ]
  const assertions: D1PreparedStatement[] = []
  const productIds = new Map<string, string>()
  for (const product of plan.products) {
    const productId = stableId(runId, 'product', product.sourceId)
    productIds.set(product.sourceId, productId)
    sql.push(
      session
        .prepare(
          `INSERT INTO membership_products
      (id, dojo_id, name, duration_months, is_active, created_at, updated_at, membership_type, weekly_attendance_days, total_sessions)
      VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?)`,
        )
        .bind(
          productId,
          DOJO_ID,
          product.name,
          product.durationMonths,
          now,
          now,
          product.type,
          product.weeklyAttendanceDays,
          product.totalSessions,
        ),
    )
    assertions.push(
      session
        .prepare(
          `INSERT INTO gwangju_import_runs
      (id,dojo_id,input_hash,actor_admin_id,excluded_source_id,created_at)
      SELECT NULL, ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM membership_products
        WHERE dojo_id=? AND id=? AND name=? AND is_active=1 AND membership_type=?
          AND duration_months IS ? AND weekly_attendance_days IS ? AND total_sessions IS ?)`,
        )
        .bind(
          DOJO_ID,
          fingerprint,
          actorAdminId,
          plan.excludedSourceId,
          now,
          DOJO_ID,
          productId,
          product.name,
          product.type,
          product.durationMonths,
          product.weeklyAttendanceDays,
          product.totalSessions,
        ),
    )
  }
  for (const contract of plan.contracts) {
    const product = plan.products.find((item) => item.sourceId === contract.productSourceId)
    const productId = productIds.get(contract.productSourceId)
    if (!product || !productId) throw new Error('이관 상품 연결을 확인해주세요.')
    const memberId = stableId(runId, 'member', contract.sourceId)
    const periodId = stableId(runId, 'period', contract.sourceId)
    const purchaseId = contract.withoutPurchase
      ? null
      : stableId(runId, 'purchase', contract.sourceId)
    const initial =
      product.totalSessions === null || contract.remainingSessions === null
        ? null
        : Math.min(product.totalSessions, contract.remainingSessions)
    const importedOnly = contract.withoutPurchase && product.totalSessions !== null
    sql.push(
      session
        .prepare(
          `INSERT INTO members
        (id, dojo_id, name, phone, phone_last4, registered_date, notes, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          memberId,
          DOJO_ID,
          contract.name,
          contract.phone,
          contract.phone.slice(-4),
          contract.registeredDate,
          contract.note,
          now,
          now,
        ),
      session
        .prepare(
          `INSERT INTO membership_periods
        (id, dojo_id, member_id, start_date, end_date, created_at, updated_at, membership_type, weekly_attendance_days,
         import_source, import_total_sessions, import_initial_remaining_sessions, remaining_sessions)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          periodId,
          DOJO_ID,
          memberId,
          contract.startDate,
          contract.endDate,
          now,
          now,
          product.type,
          product.weeklyAttendanceDays,
          importedOnly ? 'gwangju-import' : null,
          importedOnly ? product.totalSessions : null,
          importedOnly ? initial : null,
          initial,
        ),
      session
        .prepare('UPDATE members SET current_period_id = ? WHERE dojo_id = ? AND id = ?')
        .bind(periodId, DOJO_ID, memberId),
    )
    if (purchaseId !== null) {
      sql.push(
        session
          .prepare(
            `INSERT INTO membership_purchases
        (id, dojo_id, member_id, period_id, product_id, product_name_snapshot, duration_months_snapshot,
         sales_terms_snapshot_json, calculated_start_date, calculated_end_date, created_by_admin_id, purchased_at,
         created_at, membership_type, weekly_attendance_days, total_sessions, initial_remaining_sessions, initial_remaining_reason, purchase_date_unknown)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
          )
          .bind(
            purchaseId,
            DOJO_ID,
            memberId,
            periodId,
            productId,
            product.name,
            product.durationMonths,
            SALES_TERMS,
            contract.startDate,
            contract.endDate,
            actorAdminId,
            now,
            now,
            product.type,
            product.weeklyAttendanceDays,
            product.totalSessions,
            initial,
            initial !== null && initial !== product.totalSessions ? INITIAL_REASON : '',
          ),
      )
    }
    sql.push(
      session
        .prepare(
          `INSERT INTO gwangju_import_contracts
      (run_id, source_id, dojo_id, member_id, period_id, product_id, purchase_id) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(runId, contract.sourceId, DOJO_ID, memberId, periodId, productId, purchaseId),
    )
    if (
      initial !== null &&
      contract.remainingSessions !== null &&
      contract.remainingSessions > initial
    ) {
      sql.push(
        session
          .prepare(
            `INSERT INTO audit_logs
          (id, dojo_id, member_id, actor_admin_id, operation, target_type, target_id, before_json, after_json, reason, created_at)
          VALUES (?, ?, ?, ?, 'membership_session_adjustment', 'membership_period', ?, ?, ?, ?, ?)`,
          )
          .bind(
            stableId(runId, 'adjustment', contract.sourceId),
            DOJO_ID,
            memberId,
            actorAdminId,
            periodId,
            JSON.stringify({ remainingSessions: initial }),
            JSON.stringify({ remainingSessions: contract.remainingSessions }),
            REASON,
            now,
          ),
        session
          .prepare(
            'UPDATE membership_periods SET remaining_sessions = ?, version = version + 1 WHERE dojo_id = ? AND member_id = ? AND id = ?',
          )
          .bind(contract.remainingSessions, DOJO_ID, memberId, periodId),
        session
          .prepare('UPDATE members SET version = version + 1 WHERE dojo_id = ? AND id = ?')
          .bind(DOJO_ID, memberId),
      )
    }
    const adjusted =
      initial !== null &&
      contract.remainingSessions !== null &&
      contract.remainingSessions > initial
    const initialReason =
      initial !== null && initial !== product.totalSessions ? INITIAL_REASON : ''
    assertions.push(
      session
        .prepare(
          `INSERT INTO gwangju_import_runs
      (id,dojo_id,input_hash,actor_admin_id,excluded_source_id,created_at)
      SELECT NULL, ?, ?, ?, ?, ? WHERE NOT EXISTS (
        SELECT 1 FROM gwangju_import_contracts l
        JOIN members m ON m.dojo_id=l.dojo_id AND m.id=l.member_id
        JOIN membership_periods p ON p.dojo_id=l.dojo_id AND p.member_id=l.member_id AND p.id=l.period_id
        JOIN membership_products product ON product.dojo_id=l.dojo_id AND product.id=l.product_id
        LEFT JOIN membership_purchases purchase ON purchase.dojo_id=l.dojo_id AND purchase.member_id=l.member_id AND purchase.period_id=l.period_id AND purchase.id=l.purchase_id
        WHERE l.run_id=? AND l.source_id=? AND l.dojo_id=? AND m.id=? AND m.name=? AND m.phone=?
          AND m.registered_date=? AND m.notes=? AND m.current_period_id=? AND m.version=?
          AND p.id=? AND p.start_date=? AND p.end_date=? AND p.status='active' AND p.version=?
          AND p.membership_type=? AND p.weekly_attendance_days IS ? AND p.remaining_sessions IS ?
          AND p.import_source IS ? AND p.import_total_sessions IS ? AND p.import_initial_remaining_sessions IS ?
          AND product.id=? AND product.name=? AND product.membership_type=? AND product.is_active=1
          AND product.duration_months IS ? AND product.weekly_attendance_days IS ? AND product.total_sessions IS ?
          AND l.purchase_id IS ? AND (? IS NULL OR (purchase.id=? AND purchase.product_id=?
            AND purchase.product_name_snapshot=? AND purchase.duration_months_snapshot IS ?
            AND purchase.sales_terms_snapshot_json=? AND purchase.calculated_start_date=? AND purchase.calculated_end_date=?
            AND purchase.created_by_admin_id=? AND purchase.purchased_at=? AND purchase.created_at=?
            AND purchase.membership_type=? AND purchase.weekly_attendance_days IS ? AND purchase.total_sessions IS ?
            AND purchase.initial_remaining_sessions IS ? AND purchase.initial_remaining_reason=? AND purchase.purchase_date_unknown=1))
          AND (?=0 OR EXISTS (SELECT 1 FROM audit_logs a WHERE a.id=? AND a.dojo_id=l.dojo_id AND a.member_id=l.member_id
            AND a.target_type='membership_period' AND a.target_id=l.period_id AND a.operation='membership_session_adjustment'
            AND a.actor_admin_id=? AND a.created_at=? AND a.reason=?
            AND json_extract(a.before_json,'$.remainingSessions') IS ? AND json_extract(a.after_json,'$.remainingSessions') IS ?))
      )`,
        )
        .bind(
          DOJO_ID,
          fingerprint,
          actorAdminId,
          plan.excludedSourceId,
          now,
          runId,
          contract.sourceId,
          DOJO_ID,
          memberId,
          contract.name,
          contract.phone,
          contract.registeredDate,
          contract.note,
          periodId,
          adjusted ? 2 : 1,
          periodId,
          contract.startDate,
          contract.endDate,
          adjusted ? 2 : 1,
          product.type,
          product.weeklyAttendanceDays,
          contract.remainingSessions,
          importedOnly ? 'gwangju-import' : null,
          importedOnly ? product.totalSessions : null,
          importedOnly ? initial : null,
          productId,
          product.name,
          product.type,
          product.durationMonths,
          product.weeklyAttendanceDays,
          product.totalSessions,
          purchaseId,
          purchaseId,
          purchaseId,
          productId,
          product.name,
          product.durationMonths,
          SALES_TERMS,
          contract.startDate,
          contract.endDate,
          actorAdminId,
          now,
          now,
          product.type,
          product.weeklyAttendanceDays,
          product.totalSessions,
          initial,
          initialReason,
          adjusted ? 1 : 0,
          stableId(runId, 'adjustment', contract.sourceId),
          actorAdminId,
          now,
          REASON,
          initial,
          contract.remainingSessions,
        ),
    )
  }
  // 모든 쓰기 후 검증하여 뒤쪽 트리거가 앞서 작성한 행을 바꾸는 경우도 차단한다.
  sql.push(...assertions)
  // 성공으로 처리된 0행 UPDATE나 트리거의 RAISE(IGNORE)도 같은 batch 안에서 실패시킨다.
  sql.push(
    session
      .prepare(
        `INSERT INTO gwangju_import_runs
    (id,dojo_id,input_hash,actor_admin_id,excluded_source_id,created_at)
    SELECT NULL, ?, ?, ?, ?, ? WHERE
      (SELECT count(*) FROM members WHERE dojo_id=?) <> 318 OR
      (SELECT count(*) FROM membership_periods WHERE dojo_id=?) <> 318 OR
      (SELECT count(*) FROM membership_products WHERE dojo_id=? AND is_active=1) <> 19 OR
      (SELECT count(*) FROM membership_purchases WHERE dojo_id=?) <> 306 OR
      (SELECT count(*) FROM gwangju_import_contracts WHERE run_id=? AND purchase_id IS NULL) <> 12 OR
      (SELECT count(*) FROM gwangju_import_contracts WHERE run_id=?) <> 318 OR
      (SELECT count(*) FROM payments WHERE dojo_id=?) <> 0 OR
      (SELECT count(*) FROM attendances WHERE dojo_id=?) <> 0 OR
      (SELECT count(*) FROM audit_logs WHERE dojo_id=? AND operation='membership_session_adjustment'
         AND actor_admin_id=? AND reason=? AND created_at=?) <> 2 OR
      EXISTS (SELECT 1 FROM gwangju_import_contracts l
        JOIN members m ON m.dojo_id=l.dojo_id AND m.id=l.member_id
        JOIN membership_periods p ON p.dojo_id=l.dojo_id AND p.member_id=l.member_id AND p.id=l.period_id
        JOIN membership_products product ON product.dojo_id=l.dojo_id AND product.id=l.product_id
        LEFT JOIN membership_purchases purchase ON purchase.dojo_id=l.dojo_id AND purchase.member_id=l.member_id
          AND purchase.period_id=l.period_id AND purchase.id=l.purchase_id
        WHERE l.run_id=? AND (m.current_period_id IS NOT p.id OR p.membership_type IS NOT product.membership_type
          OR p.weekly_attendance_days IS NOT product.weekly_attendance_days
          OR (l.purchase_id IS NOT NULL AND (purchase.id IS NULL OR purchase.product_id IS NOT l.product_id
            OR purchase.calculated_start_date IS NOT p.start_date OR purchase.calculated_end_date IS NOT p.end_date
            OR purchase.purchase_date_unknown IS NOT 1 OR p.import_source IS NOT NULL
            OR p.import_total_sessions IS NOT NULL OR p.import_initial_remaining_sessions IS NOT NULL))
          OR (l.purchase_id IS NULL AND (p.import_source IS NOT 'gwangju-import'
            OR p.import_total_sessions IS NOT product.total_sessions OR p.remaining_sessions IS NOT 0)))) OR
      EXISTS (SELECT 1 FROM audit_logs a JOIN membership_periods p ON p.dojo_id=a.dojo_id AND p.member_id=a.member_id AND p.id=a.target_id
        WHERE a.dojo_id=? AND a.operation='membership_session_adjustment'
          AND (json_extract(a.after_json,'$.remainingSessions') IS NOT p.remaining_sessions
            OR NOT ((json_extract(a.before_json,'$.remainingSessions')=5 AND p.remaining_sessions=6)
              OR (json_extract(a.before_json,'$.remainingSessions')=15 AND p.remaining_sessions=26))))`,
      )
      .bind(
        DOJO_ID,
        fingerprint,
        actorAdminId,
        plan.excludedSourceId,
        now,
        DOJO_ID,
        DOJO_ID,
        DOJO_ID,
        DOJO_ID,
        runId,
        runId,
        DOJO_ID,
        DOJO_ID,
        DOJO_ID,
        actorAdminId,
        REASON,
        now,
        runId,
        DOJO_ID,
      ),
  )
  try {
    await session.batch(sql)
  } catch (error) {
    const completed = await session
      .prepare(
        'SELECT id, input_hash AS inputHash, created_at AS createdAt FROM gwangju_import_runs WHERE dojo_id = ?',
      )
      .bind(DOJO_ID)
      .first<{ id: string; inputHash: string; createdAt: string }>()
    if (completed?.id === runId && completed.inputHash === fingerprint) {
      await verifyCompleted(session, plan, runId, actorAdminId, completed.createdAt)
      return 'already-applied'
    }
    throw new Error('격리 이관 batch에 실패했습니다.', {
      cause: error instanceof Error ? error.name : 'unknown',
    })
  }
  return 'applied'
}
