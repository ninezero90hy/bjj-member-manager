import { effectivePeriodId, hasPendingReservation } from '../memberships/prepaid.ts'
import { HAS_SCHEDULES, scheduleAt, schedulePurchaseField } from '../memberships/schedules.ts'
import type { D1Database } from '@cloudflare/workers-types'
import {
  parseAdminDashboard,
  type ExpiringMember,
  type RecentlyExpiredMember,
} from '../../src/domain/adminDashboard.ts'
import { dashboardExpiryThrough, dashboardRecentExpiryRange } from '../../src/domain/membership.ts'
import { AuthError, credentialHash } from '../auth/http.ts'
import { CURRENT_PERIOD_SESSIONS_EXHAUSTED, MEMBER_SORT_COLUMNS } from '../members/queries.ts'
import { CURRENT_MEMBER_ACTOR, type MemberActor } from '../members/registration.ts'
import { readDashboardExpiryDays } from './expiry-settings.ts'

// 현재 기간·실제 휴회만 판정하며 membership.ts의 포함 경계를 따른다.
const ACTIVE_MEMBERS = `SELECT m.id, m.name, p.id AS periodId, p.end_date AS endDate,
  ${hasPendingReservation('observed.today')} AS pendingReservation, ${scheduleAt('observed.today', 'purchase_id')} AS purchaseId
  FROM members m CROSS JOIN (SELECT ? AS today) observed JOIN membership_periods p
    ON p.id=${effectivePeriodId('observed.today')} AND p.member_id=m.id AND p.dojo_id=m.dojo_id
  WHERE m.dojo_id=? AND m.withdrawn_at IS NULL AND p.status='active'
    AND p.start_date<=? AND p.end_date>=? AND NOT ${CURRENT_PERIOD_SESSIONS_EXHAUSTED}
    AND (NOT ${HAS_SCHEDULES} OR ${scheduleAt('observed.today', 'id')} IS NOT NULL)
    AND NOT EXISTS (SELECT 1 FROM membership_pauses pause
      WHERE pause.dojo_id=m.dojo_id AND pause.member_id=m.id AND pause.period_id=p.id
        AND pause.actual_start_date<=? AND pause.actual_end_date>=?)`
// 소진 저장은 end_date를 당일로 변경한다. 구매는 시작일과 무관하게 현재 기간 연결을 바꾼다.
const RECENT_EXPIRY = `SELECT m.id,m.name,p.end_date AS endDate,p.membership_type AS membershipType,
  m.phone,m.phone_last4 AS phoneLast4,m.registered_date AS registeredDate,
  ${schedulePurchaseField(
    'p.end_date',
    'product_name_snapshot',
    `SELECT q.product_name_snapshot
    FROM membership_purchases q WHERE q.dojo_id=p.dojo_id AND q.member_id=p.member_id
      AND q.period_id=p.id ORDER BY q.purchased_at DESC,q.id DESC LIMIT 1`,
  )} AS productName
  FROM membership_periods p JOIN members m
    ON ${effectivePeriodId('?')}=p.id AND m.id=p.member_id AND m.dojo_id=p.dojo_id
  WHERE p.dojo_id=? AND p.end_date BETWEEN ? AND ?
    AND m.withdrawn_at IS NULL AND p.status='active' AND ${CURRENT_MEMBER_ACTOR}
  ORDER BY p.end_date DESC,m.name,m.id`

type DashboardRow =
  | ExpiringMember
  | RecentlyExpiredMember
  | { allowed: number }
  | { attendanceCount: number; activeCount: number; expiringCount: number }

/** 권한·전체 수·만료 목록을 하나의 primary 배치에서 같은 한국 날짜로 읽는다. */
export async function readAdminDashboard(
  database: D1Database,
  actor: MemberActor,
  dojoId: string,
  today: string,
  now: string,
) {
  const session = database.withSession('first-primary')
  const authority = [
    dojoId,
    actor.adminId,
    actor.version,
    await credentialHash(actor.credential),
    now,
  ]
  const activeBindings = [today, dojoId, today, today, today, today]
  const expiryDays = await readDashboardExpiryDays(session, actor, dojoId, now)
  const expiryThrough = dashboardExpiryThrough(today, expiryDays)
  const { from, through } = dashboardRecentExpiryRange(today)
  const results = await session.batch<DashboardRow>([
    session.prepare(`SELECT ${CURRENT_MEMBER_ACTOR} AS allowed`).bind(...authority),
    session
      .prepare(
        `WITH active AS (${ACTIVE_MEMBERS}) SELECT
      (SELECT COUNT(*) FROM attendances WHERE dojo_id=? AND attendance_date=?) AS attendanceCount,
      (SELECT COUNT(*) FROM active) AS activeCount,
      (SELECT COUNT(*) FROM active WHERE endDate<=? AND NOT pendingReservation) AS expiringCount
      WHERE ${CURRENT_MEMBER_ACTOR}`,
      )
      .bind(...activeBindings, dojoId, today, expiryThrough, ...authority),
    session
      .prepare(
        `WITH active AS (${ACTIVE_MEMBERS}) SELECT active.id,active.name,active.endDate,
        m.phone, m.phone_last4 AS phoneLast4, m.registered_date AS registeredDate, ${MEMBER_SORT_COLUMNS},
        coalesce((SELECT q.product_name_snapshot FROM membership_purchases q WHERE q.id=active.purchaseId),
        (SELECT purchase.product_name_snapshot FROM membership_purchases purchase
          WHERE purchase.dojo_id=m.dojo_id AND purchase.member_id=m.id
            AND purchase.period_id=active.periodId
          ORDER BY purchase.purchased_at DESC,purchase.id DESC LIMIT 1)) AS productName
      FROM active JOIN members m ON m.id=active.id AND m.dojo_id=?
      WHERE active.endDate<=? AND NOT active.pendingReservation AND ${CURRENT_MEMBER_ACTOR}
      ORDER BY active.endDate,active.name,active.id`,
      )
      .bind(...activeBindings, today, today, dojoId, expiryThrough, ...authority),
    session.prepare(RECENT_EXPIRY).bind(today, dojoId, from, through, ...authority),
  ])
  if (results.some((result) => !result.success)) throw new Error('홈 조회가 실패했습니다.')
  const access = results[0].results[0]
  if (!access || !('allowed' in access) || access.allowed !== 1)
    throw new AuthError('FORBIDDEN', '현재 홈 조회 권한이 없습니다.', 403)
  const totals = results[1].results[0]
  if (!totals || !('attendanceCount' in totals)) throw new Error('홈 집계를 확인할 수 없습니다.')
  try {
    return parseAdminDashboard(
      {
        branchId: dojoId,
        today,
        expiryThrough,
        ...totals,
        members: results[2].results,
        recentlyExpiredMembers: results[3].results,
      },
      dojoId,
    )
  } catch {
    throw new Error('홈 집계 결과가 일치하지 않습니다.')
  }
}
