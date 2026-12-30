import { effectivePeriodId, hasPendingReservation } from '../memberships/prepaid.ts'
import { WEEK_COUNT } from '../attendance/contract.ts'
import { CORRECTABLE_MONTHLY_START } from '../memberships/monthly-date-boundary.ts'
import type { D1Database } from '@cloudflare/workers-types'
import { parseMembershipContractTerms } from '../../src/domain/membershipProductTerms.ts'
import { addDays, membershipAttendanceWeek } from '../../src/domain/membership.ts'
import {
  getMemberState,
  parseMemberReservation,
  type ManagedMember,
  type MemberList,
  type MemberListSearch,
  type RegisteredMember,
} from '../../src/domain/memberManagement.ts'
import type { CurrentMembership } from '../../src/domain/types.ts'
import { AuthError, credentialHash, isRecord } from '../auth/http.ts'
import {
  HAS_SCHEDULES,
  nextSchedule,
  schedulePurchaseField,
  scheduleWeeklyDays,
} from '../memberships/schedules.ts'
import { refundEffectiveDateSql } from '../memberships/refund-effective-date.ts'
import { CURRENT_PERIOD_SESSION_TOTAL } from '../memberships/session-total.ts'
import { CURRENT_MEMBER_ACTOR, type MemberActor } from './registration.ts'

type MemberRow = Omit<RegisteredMember, 'membership'> & {
  periodVersion: number | null
  periodId: string | null
  productName: string | null
  reservationJson: string | null
  startDate: string | null
  endDate: string | null
  periodType: 'months' | 'sessions' | null
  weeklyAttendanceDays: number | null
  remainingSessions: number | null
  sessionsEndedOn: string | null
  refundEndedOn?: string | null
  totalSessions: number | null
  attendedWeekDays?: number | null
  periodStatus: 'active' | 'refunded' | null
  pausesJson: string
  schedulesJson: string
  hasSchedules: number
}
type QueryRow = MemberRow | { allowed: number; unknownProducts?: number }

const CURRENT_PURCHASE = `FROM membership_purchases purchase
  WHERE purchase.dojo_id = m.dojo_id AND purchase.member_id = m.id AND purchase.period_id = p.id
  ORDER BY purchased_at DESC, id DESC LIMIT 1`

const CURRENT_MEMBER_COLUMNS = `m.id, m.dojo_id AS branchId, m.name, m.phone,
  m.belt, m.stripes, m.notes AS note, m.registered_date AS registeredDate,
  m.withdrawn_at AS withdrawnAt, m.version,
  p.version AS periodVersion, p.id AS periodId, p.start_date AS startDate, p.end_date AS endDate, p.status AS periodStatus,
  p.membership_type AS periodType, ${scheduleWeeklyDays('observed.today')} AS weeklyAttendanceDays,
  p.remaining_sessions AS remainingSessions, p.sessions_ended_on AS sessionsEndedOn,
  CASE WHEN p.membership_type = 'sessions' THEN ${CURRENT_PERIOD_SESSION_TOTAL} END AS totalSessions,
  ${schedulePurchaseField('observed.today', 'product_name_snapshot', `SELECT product_name_snapshot ${CURRENT_PURCHASE}`)} AS productName,
  ${HAS_SCHEDULES} AS hasSchedules,
  CASE WHEN ${hasPendingReservation('observed.today')} THEN
    (SELECT json_object('type','membership','periodId',reserved.id,'periodVersion',reserved.version,
      'productName',purchase.product_name_snapshot,'startDate',reserved.start_date,'endDate',reserved.end_date,
      'estimatedStart', CASE WHEN p.membership_type='sessions' AND p.sessions_ended_on IS NULL THEN 1 ELSE 0 END,
      'fixedEnd', CASE WHEN json_extract(purchase.sales_terms_snapshot_json,'$.reservationTerm.mode')='fixed' THEN 1 ELSE 0 END)
    FROM membership_periods reserved JOIN membership_purchases purchase
      ON purchase.dojo_id=reserved.dojo_id AND purchase.member_id=reserved.member_id AND purchase.period_id=reserved.id
    WHERE reserved.dojo_id=m.dojo_id AND reserved.member_id=m.id AND reserved.id=m.reserved_period_id
    ORDER BY purchase.purchased_at,purchase.id LIMIT 1)
  WHEN m.withdrawn_at IS NULL AND p.status='active' THEN
    (SELECT json_object('type','pause','startDate',upcoming.actual_start_date,'endDate',upcoming.actual_end_date)
    FROM membership_pauses upcoming WHERE upcoming.dojo_id=p.dojo_id AND upcoming.member_id=p.member_id
      AND upcoming.period_id=p.id AND upcoming.status='registered' AND upcoming.actual_start_date>observed.today
    ORDER BY upcoming.actual_start_date,upcoming.id LIMIT 1)
  END AS reservationJson,
  (SELECT json_group_array(json_object('id',s.id,'productName',q.product_name_snapshot,
      'durationMonths',q.duration_months_snapshot,'startDate',s.start_date,'endDate',s.end_date,
      'canCorrectStart',s.is_advance=0 AND s.purchase_id IS NOT NULL AND (${CORRECTABLE_MONTHLY_START}),
      'protectedEndDate',s.protected_end_date,'isAdvance',s.is_advance,'weeklyAttendanceDays',q.weekly_attendance_days))
    FROM membership_schedules s LEFT JOIN membership_purchases q ON q.id=s.purchase_id
    WHERE s.dojo_id=p.dojo_id AND s.member_id=p.member_id AND s.period_id=p.id AND s.end_date>=observed.today) AS schedulesJson,
  (SELECT json_group_array(json_object('startDate', actual_start_date, 'endDate', actual_end_date))
    FROM membership_pauses pause WHERE pause.dojo_id = m.dojo_id AND pause.member_id = m.id
      AND pause.period_id = p.id AND actual_start_date IS NOT NULL AND actual_end_date IS NOT NULL) AS pausesJson`
export const MEMBER_SORT_COLUMNS = `m.updated_at AS updatedAt,
  (SELECT MAX(a.attendance_date) FROM attendances a
    WHERE a.dojo_id=m.dojo_id AND a.member_id=m.id) AS lastAttendanceDate,
  (SELECT COUNT(*) FROM attendances a
    WHERE a.dojo_id=m.dojo_id AND a.member_id=m.id
      AND a.attendance_date BETWEEN date(?, '-29 days') AND ?) AS attendanceCount`
const CURRENT_MEMBER_JOIN = `CROSS JOIN (SELECT ? AS today) observed LEFT JOIN membership_periods p
  ON p.id = ${effectivePeriodId('observed.today')} AND p.dojo_id = m.dojo_id AND p.member_id = m.id`
export const CURRENT_PERIOD_SESSIONS_EXHAUSTED =
  "(p.membership_type = 'sessions' AND p.remaining_sessions = 0)"
// membership.ts와 같은 포함 경계이며 이력 재생 없이 현재 기간만 검색한다.
export const CURRENT_MEMBER_STATUS = `CASE
  WHEN m.withdrawn_at IS NOT NULL THEN 'withdrawn'
  WHEN p.id IS NULL THEN 'none'
  WHEN p.status = 'refunded' THEN 'refunded'
  WHEN (SELECT coalesce(${nextSchedule('reference.day', 'start_date')},p.start_date)>reference.day FROM (SELECT ? AS day) reference) THEN 'upcoming'
  WHEN p.end_date < ? THEN 'expired'
  WHEN ${CURRENT_PERIOD_SESSIONS_EXHAUSTED} THEN 'expired'
  WHEN EXISTS (SELECT 1 FROM membership_pauses pause
    WHERE pause.dojo_id = m.dojo_id AND pause.member_id = m.id AND pause.period_id = p.id
      AND pause.actual_start_date <= ? AND pause.actual_end_date >= ?) THEN 'paused'
  ELSE 'active' END`

function pausesFromJson(value: string): CurrentMembership['pauses'] {
  const decoded: unknown = JSON.parse(value)
  if (!Array.isArray(decoded)) throw new Error('회원 휴회 상태를 확인할 수 없습니다.')
  const entries: unknown[] = decoded
  return entries.map((pause) => {
    if (
      !isRecord(pause) ||
      typeof pause.startDate !== 'string' ||
      typeof pause.endDate !== 'string'
    )
      throw new Error('회원 휴회 상태를 확인할 수 없습니다.')
    const startDate = addDays(pause.startDate, 0)
    const endDate = addDays(pause.endDate, 0)
    if (startDate > endDate) throw new Error('회원 휴회 날짜를 확인할 수 없습니다.')
    return { startDate, endDate }
  })
}

function memberFromRow(row: MemberRow, today: string): ManagedMember {
  const {
    periodVersion,
    reservationJson,
    periodId,
    productName,
    startDate,
    endDate,
    periodStatus,
    periodType,
    weeklyAttendanceDays,
    remainingSessions,
    sessionsEndedOn,
    refundEndedOn,
    totalSessions,
    attendedWeekDays,
    pausesJson,
    schedulesJson,
    hasSchedules,
    ...member
  } = row
  if (periodId === null)
    return { ...member, currentPeriodVersion: null, status: getMemberState(member, today) }
  if (periodVersion === null || startDate === null || endDate === null || periodStatus === null)
    throw new Error('회원 이용기간을 확인할 수 없습니다.')
  const decoded: unknown = JSON.parse(schedulesJson)
  if (!Array.isArray(decoded)) throw new Error('회원 일정을 확인할 수 없습니다.')
  const schedules = decoded
    .map((item: unknown) => {
      if (
        !isRecord(item) ||
        typeof item.id !== 'string' ||
        typeof item.startDate !== 'string' ||
        typeof item.endDate !== 'string' ||
        typeof item.protectedEndDate !== 'string' ||
        (item.isAdvance !== 0 && item.isAdvance !== 1) ||
        (item.productName !== null && typeof item.productName !== 'string') ||
        (item.durationMonths !== null && typeof item.durationMonths !== 'number')
      )
        throw new Error('회원 일정을 확인할 수 없습니다.')
      return {
        id: item.id,
        productName: item.productName,
        durationMonths: item.durationMonths,
        startDate: addDays(item.startDate, 0),
        endDate: addDays(item.endDate, 0),
        protectedEndDate: addDays(item.protectedEndDate, 0),
        isAdvance: item.isAdvance === 1,
        ...(item.canCorrectStart === 1 ? { canCorrectStart: true } : {}),
        ...(typeof item.weeklyAttendanceDays === 'number'
          ? { weeklyAttendanceDays: item.weeklyAttendanceDays }
          : {}),
      }
    })
    .sort((a, b) => a.startDate.localeCompare(b.startDate))
  const membership: CurrentMembership = {
    id: periodId,
    productName,
    startDate,
    endDate,
    status: periodStatus,
    pauses: pausesFromJson(pausesJson),
    ...(hasSchedules ? { schedules } : {}),
    ...(sessionsEndedOn ? { sessionsEndedOn } : {}),
    ...(refundEndedOn ? { refundEndedOn: addDays(refundEndedOn, 0) } : {}),
    ...(typeof attendedWeekDays === 'number' ? { attendedWeekDays } : {}),
    terms: parseMembershipContractTerms({
      type: periodType,
      weeklyAttendanceDays,
      remainingSessions,
      totalSessions,
    }),
  }
  const reservation: unknown = reservationJson ? JSON.parse(reservationJson) : undefined
  const registered = {
    ...member,
    membership,
    currentPeriodVersion: periodVersion,
    ...(reservation ? { reservation: parseMemberReservation(reservation) } : {}),
  }
  return { ...registered, status: getMemberState(registered, today) }
}

/** 이름 부분 검색에서 SQL 와일드카드를 일반 문자로 처리하는 조건을 만든다. */
export function literalSearch(value: string) {
  return `%${value.replace(/[\\%_]/g, '\\$&')}%`
}

/** 최신 primary의 허용 지점을 조회한다. SQL 검색과 현재 상태 계산은 같은 날짜를 사용한다. */
export function createMemberQueryStore(database: D1Database) {
  return {
    async find(
      actor: MemberActor,
      dojoId: string,
      memberId: string,
      today: string,
      now: string,
    ): Promise<ManagedMember | undefined> {
      const week = membershipAttendanceWeek(today)
      const session = database.withSession('first-primary')
      const authority = [
        dojoId,
        actor.adminId,
        actor.version,
        await credentialHash(actor.credential),
        now,
      ]
      const results = await session.batch<QueryRow>([
        session.prepare(`SELECT ${CURRENT_MEMBER_ACTOR} AS allowed`).bind(...authority),
        session
          .prepare(
            `SELECT ${CURRENT_MEMBER_COLUMNS},
            CASE WHEN p.status = 'refunded' THEN
              (SELECT ${refundEffectiveDateSql('refund')} FROM membership_refunds refund
               WHERE refund.dojo_id=p.dojo_id AND refund.member_id=p.member_id AND refund.period_id=p.id)
            END AS refundEndedOn,
            CASE WHEN p.membership_type = 'months' THEN ${WEEK_COUNT} END AS attendedWeekDays
          FROM members m ${CURRENT_MEMBER_JOIN}
          WHERE m.dojo_id = ? AND m.id = ? AND ${CURRENT_MEMBER_ACTOR} LIMIT 1`,
          )
          .bind(week.startDate, week.endDate, today, dojoId, memberId, ...authority),
      ])
      if (results.some((result) => !result.success))
        throw new Error('회원 상세 조회가 실패했습니다.')
      const access = results[0].results[0]
      if (!access || !('allowed' in access) || access.allowed !== 1)
        throw new AuthError('FORBIDDEN', '현재 회원 조회 권한이 없습니다.', 403)
      const row = results[1].results[0]
      if (!row) return undefined
      if ('allowed' in row) throw new Error('회원 조회 형식이 잘못됐습니다.')
      return memberFromRow(row, today)
    },
    async list(
      actor: MemberActor,
      dojoId: string,
      search: MemberListSearch,
      today: string,
      now: string,
      invalidSearch = false,
    ): Promise<MemberList> {
      const session = database.withSession('first-primary')
      const authority = [
        dojoId,
        actor.adminId,
        actor.version,
        await credentialHash(actor.credential),
        now,
      ]
      const productIds = search.productIds ?? []
      const productsJson = JSON.stringify(productIds)
      const phoneQuery =
        /^[0-9 ()+-]+$/.test(search.q) && /\d/.test(search.q)
          ? search.q.replace(/\D/g, '')
          : search.q
      const statements = [
        session
          .prepare(
            `SELECT ${CURRENT_MEMBER_ACTOR} AS allowed,
            (SELECT count(*) FROM json_each(?) requested WHERE NOT EXISTS (
              SELECT 1 FROM membership_products product
              WHERE product.dojo_id = ? AND product.id = requested.value
            )) AS unknownProducts`,
          )
          .bind(...authority, productsJson, dojoId),
      ]
      if (!invalidSearch)
        statements.push(
          session
            .prepare(
              `SELECT ${CURRENT_MEMBER_COLUMNS}, ${MEMBER_SORT_COLUMNS} FROM members m ${CURRENT_MEMBER_JOIN}
          WHERE m.dojo_id = ? AND ${CURRENT_MEMBER_ACTOR}
            AND (m.name LIKE ? ESCAPE '\\' OR m.phone LIKE ? ESCAPE '\\')
            AND (? = 'all' OR (${CURRENT_MEMBER_STATUS}) = ?)
            AND (? = '[]' OR ${schedulePurchaseField('observed.today', 'product_id', `SELECT product_id ${CURRENT_PURCHASE}`)} IN (SELECT value FROM json_each(?)))
          ORDER BY m.name, m.id`,
            )
            .bind(
              today,
              today,
              today,
              dojoId,
              ...authority,
              literalSearch(search.q),
              literalSearch(phoneQuery),
              search.status,
              today,
              today,
              today,
              today,
              search.status,
              productsJson,
              productsJson,
            ),
        )
      const results = await session.batch<QueryRow>(statements)
      if (results.some((result) => !result.success)) throw new Error('회원 조회가 실패했습니다.')
      const access = results[0].results[0]
      if (!access || !('allowed' in access) || access.allowed !== 1)
        throw new AuthError('FORBIDDEN', '현재 회원 조회 권한이 없습니다.', 403)
      if (invalidSearch || access.unknownProducts !== 0)
        throw new AuthError('INVALID_INPUT', '회원 검색 조건을 확인해주세요.')
      const rows = results[1].results
      const members = rows.map((row) => {
        if ('allowed' in row) throw new Error('회원 조회 형식이 잘못됐습니다.')
        return memberFromRow(row, today)
      })
      return {
        branchId: dojoId,
        members,
        today,
        ...(productIds.length ? { productIds } : {}),
      }
    },
  }
}
