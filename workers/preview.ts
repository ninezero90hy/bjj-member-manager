import { PRODUCT_TERMS_HEADER } from '../src/domain/productManagement.ts'
import {
  legacyMembershipHistory,
  purchaseHistoryTerms,
  requirePurchaseDateSupport,
} from './members/history.ts'
import type { D1Database, D1Meta, D1PreparedStatement } from '@cloudflare/workers-types'
import { addDays, todayInSeoul } from '../src/domain/membership.ts'
import { parseMembershipContractTerms } from '../src/domain/membershipProductTerms.ts'
import { MEMBER_SORT_COLUMNS } from './members/queries.ts'
import { CURRENT_PERIOD_SESSION_TOTAL } from './memberships/session-total.ts'
import { AuthError } from './auth/http.ts'
import type {
  BranchPreviewData,
  CurrentMembership,
  Member,
  MemberHistory,
  MembershipChangeHistory,
  MembershipPauseHistory,
  MembershipPeriodHistory,
  MembershipProduct,
  MembershipPurchaseHistory,
  MembershipRefundHistory,
  PaymentHistory,
} from '../src/domain/types.ts'

const FIXTURE_MARKER_ID = 'fixture-seed-v1'
const FIXTURE_OPERATION = 'development_fixture_seed'
const PREVIEW_BODY_LIMIT_BYTES = 4096
const MAX_HISTORY_PAGE = 1000
const FIRST_PRINTABLE_ASCII = 32
const ASCII_DELETE = 127

export type PreviewEnvironment = {
  APP_ENV?: string
  PREVIEW_ENABLED?: string
  PREVIEW_METRICS?: string
  AUTH_ENABLED?: string
  TEST_TODAY?: string
  DB?: D1Database
}

export type KioskPreviewMember = Pick<Member, 'id' | 'membership'> & {
  displayName: string
  today: string
}

export type PreviewReader = {
  context(branchId: string): Promise<{ referenceDate: string | undefined; branchExists: boolean }>
  members(branchId: string, today?: string): Promise<Member[]>
  products(branchId: string): Promise<MembershipProduct[]>
  kioskMembers(branchId: string, lastFour: string, today: string): Promise<KioskPreviewMember[]>
  history(branchId: string, memberId: string, page: number): Promise<MemberHistory | undefined>
}

export type PreviewQueryMetrics = Pick<D1Meta, 'rows_read' | 'rows_written' | 'duration'>
type PreviewQueryObserver = (metrics: PreviewQueryMetrics) => void

type PeriodColumns = {
  periodId: string | null
  productName: string | null
  startDate: string | null
  endDate: string | null
  status: CurrentMembership['status'] | null
  periodType: 'months' | 'sessions' | null
  remainingSessions: number | null
  totalSessions: number | null
  sessionsEndedOn: string | null
}

type MemberRow = Omit<Member, 'membership'> & PeriodColumns
type KioskRow = Pick<Member, 'id' | 'name'> & PeriodColumns
type PauseRow = { periodId: string; startDate: string; endDate: string }
type PreviewRoute = {
  branchId: string
  kind: 'branch' | 'kiosk' | 'history'
  memberId?: string
  page: number
}

const CURRENT_PERIOD_COLUMNS = `
  p.id AS periodId, p.start_date AS startDate, p.end_date AS endDate, p.status,
  p.membership_type AS periodType, p.remaining_sessions AS remainingSessions,
  CASE WHEN p.membership_type = 'sessions' THEN ${CURRENT_PERIOD_SESSION_TOTAL} END AS totalSessions,
  p.sessions_ended_on AS sessionsEndedOn,
  (SELECT purchase.product_name_snapshot FROM membership_purchases purchase
    WHERE purchase.dojo_id = m.dojo_id AND purchase.member_id = m.id AND purchase.period_id = p.id
    ORDER BY purchase.purchased_at DESC, purchase.id DESC LIMIT 1) AS productName`

const CURRENT_PERIOD_JOIN = `
  LEFT JOIN membership_periods p
    ON p.dojo_id = m.dojo_id AND p.member_id = m.id AND p.id = m.current_period_id`

class PreviewRequestError extends Error {
  readonly status: number
  readonly code: string

  constructor(status: number, code: string, message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return Response.json(body, {
    status,
    headers: { 'Cache-Control': 'no-store', ...headers },
  })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function invalidInput(message = '입력 형식을 확인해주세요.'): never {
  throw new PreviewRequestError(400, 'INVALID_INPUT', message)
}

function decodedIdentifier(value: string): string {
  let identifier: string
  try {
    identifier = decodeURIComponent(value)
  } catch {
    return invalidInput('조회 경로의 문자 형식을 확인해주세요.')
  }
  const hasControlCharacter = Array.from(identifier).some((character) => {
    const code = character.charCodeAt(0)
    return code < FIRST_PRINTABLE_ASCII || code === ASCII_DELETE
  })
  if (
    !identifier ||
    identifier.trim() !== identifier ||
    /[/\\]/u.test(identifier) ||
    hasControlCharacter
  )
    return invalidInput('조회 경로의 ID를 확인해주세요.')
  return identifier
}

function previewRoute(url: URL): PreviewRoute | undefined {
  const match =
    /^\/api\/preview\/branches\/([^/]+)(?:\/(kiosk)|\/members\/([^/]+)\/history)?$/.exec(
      url.pathname,
    )
  if (!match) return undefined
  const branchId = decodedIdentifier(match[1])
  const kind = match[2] ? 'kiosk' : 'branch'
  if (!match[3]) {
    if ([...url.searchParams].length) return invalidInput('지원하지 않는 조회 조건입니다.')
    return { branchId, kind, page: 1 }
  }
  if ([...url.searchParams.keys()].some((key) => key !== 'page'))
    return invalidInput('지원하지 않는 이력 조회 조건입니다.')
  const pages = url.searchParams.getAll('page')
  if (pages.length > 1) return invalidInput('이력 페이지는 하나만 지정해주세요.')
  const rawPage = pages[0] ?? '1'
  if (!/^[1-9]\d*$/.test(rawPage)) return invalidInput('올바른 이력 페이지를 지정해주세요.')
  const page = Number(rawPage)
  if (!Number.isSafeInteger(page) || page > MAX_HISTORY_PAGE)
    return invalidInput('이력 페이지 범위를 확인해주세요.')
  return { branchId, kind: 'history', memberId: decodedIdentifier(match[3]), page }
}

/** 헤더만 믿지 않고 실제 읽은 바이트를 제한한 뒤 키오스크 번호 입력을 검증한다. */
async function lastFourInput(request: Request): Promise<string> {
  const declaredLength = request.headers.get('content-length')
  if (declaredLength && Number(declaredLength) > PREVIEW_BODY_LIMIT_BYTES)
    throw new PreviewRequestError(413, 'PAYLOAD_TOO_LARGE', '조회 입력이 너무 큽니다.')
  if (!request.body) return invalidInput('번호 뒤 4자리를 입력해주세요.')
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let byteLength = 0
  try {
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) break
      byteLength += chunk.value.byteLength
      if (byteLength > PREVIEW_BODY_LIMIT_BYTES) {
        await reader.cancel().catch(() => undefined)
        throw new PreviewRequestError(413, 'PAYLOAD_TOO_LARGE', '조회 입력이 너무 큽니다.')
      }
      chunks.push(chunk.value)
    }
  } finally {
    reader.releaseLock()
  }
  const bytes = new Uint8Array(byteLength)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  let body: unknown
  try {
    body = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes))
  } catch {
    return invalidInput('JSON 입력 형식을 확인해주세요.')
  }
  if (
    !isRecord(body) ||
    Object.keys(body).some((key) => key !== 'lastFour') ||
    typeof body.lastFour !== 'string' ||
    !/^\d{4}$/.test(body.lastFour)
  )
    return invalidInput('번호 뒤 4자리를 입력해주세요.')
  return body.lastFour
}

function currentMembership(
  row: PeriodColumns,
  pauses: Map<string, CurrentMembership['pauses']>,
): CurrentMembership | undefined {
  if (row.periodId === null) return undefined
  if (row.startDate === null || row.endDate === null || row.status === null)
    throw new Error('현재 이용기간의 저장 상태를 확인해주세요.')
  return {
    id: row.periodId,
    productName: row.productName,
    startDate: row.startDate,
    endDate: row.endDate,
    status: row.status,
    pauses: pauses.get(row.periodId) ?? [],
    ...(row.periodType === 'sessions'
      ? {
          terms: parseMembershipContractTerms({
            type: row.periodType,
            totalSessions: row.totalSessions,
            remainingSessions: row.remainingSessions,
          }),
          ...(row.sessionsEndedOn ? { sessionsEndedOn: row.sessionsEndedOn } : {}),
        }
      : {}),
  }
}

function pauseIntervals(rows: PauseRow[]): Map<string, CurrentMembership['pauses']> {
  const intervals = new Map<string, CurrentMembership['pauses']>()
  for (const row of rows) {
    const interval = { startDate: row.startDate, endDate: row.endDate }
    const existing = intervals.get(row.periodId)
    if (existing) {
      existing.push(interval)
      continue
    }
    intervals.set(row.periodId, [interval])
  }
  return intervals
}

function memberSummary(row: MemberRow, pauses: Map<string, CurrentMembership['pauses']>): Member {
  const membership = currentMembership(row, pauses)
  return {
    registeredDate: row.registeredDate,
    updatedAt: row.updatedAt,
    lastAttendanceDate: row.lastAttendanceDate,
    attendanceCount: row.attendanceCount,
    id: row.id,
    branchId: row.branchId,
    name: row.name,
    phone: row.phone,
    belt: row.belt,
    stripes: row.stripes,
    note: row.note,
    ...(membership ? { membership } : {}),
  }
}

/** 매 요청의 D1 현재 상태를 읽고 선택한 observer에 성공 쿼리의 메타데이터를 전달한다. 캐시·쓰기는 사용하지 않는다. */
export function createD1PreviewReader(
  database: D1Database,
  observeQuery?: PreviewQueryObserver,
): PreviewReader {
  const queryRows = async <Row>(statement: D1PreparedStatement): Promise<Row[]> => {
    const result = await statement.all<Row>()
    if (!result.success) throw new Error('D1 조회에 실패했습니다.')
    observeQuery?.({
      rows_read: result.meta.rows_read,
      rows_written: result.meta.rows_written,
      duration: result.meta.duration,
    })
    return result.results
  }
  const readPauses = (branchId: string, lastFour?: string) => {
    const filter = lastFour === undefined ? '' : 'AND m.phone_last4 = ? AND m.withdrawn_at IS NULL'
    const statement = database.prepare(`
      SELECT pause.period_id AS periodId, pause.actual_start_date AS startDate, pause.actual_end_date AS endDate
      FROM membership_pauses pause
      JOIN members m ON m.dojo_id = pause.dojo_id AND m.id = pause.member_id AND m.current_period_id = pause.period_id
      WHERE pause.dojo_id = ? AND pause.actual_start_date IS NOT NULL AND pause.actual_end_date IS NOT NULL ${filter}
      ORDER BY pause.actual_start_date, pause.id`)
    const parameters = lastFour === undefined ? [branchId] : [branchId, lastFour]
    return queryRows<PauseRow>(statement.bind(...parameters))
  }
  return {
    /** 회원 조회 전에 가상 표식과 요청 지점의 존재를 같은 쿼리로 확인한다. */
    async context(branchId) {
      const markers = await queryRows<{
        operation: string
        afterJson: string | null
        branchId: string | null
      }>(
        database
          .prepare(
            `SELECT audit.operation, audit.after_json AS afterJson, dojo.id AS branchId
            FROM audit_logs audit LEFT JOIN dojos dojo ON dojo.id = ? WHERE audit.id = ?`,
          )
          .bind(branchId, FIXTURE_MARKER_ID),
      )
      const marker = markers[0]
      const context = {
        referenceDate: undefined,
        branchExists: marker?.branchId === branchId,
      }
      if (marker?.operation !== FIXTURE_OPERATION || !marker.afterJson) return context
      try {
        const details: unknown = JSON.parse(marker.afterJson)
        if (
          !isRecord(details) ||
          details.synthetic !== true ||
          typeof details.referenceDate !== 'string'
        )
          return context
        return { ...context, referenceDate: addDays(details.referenceDate, 0) }
      } catch {
        return context
      }
    },
    async members(branchId, today = todayInSeoul()) {
      const [members, pauseRows] = await Promise.all([
        queryRows<MemberRow>(
          database
            .prepare(
              `SELECT m.id, m.dojo_id AS branchId, m.name, m.phone, m.belt, m.stripes, m.notes AS note, m.registered_date AS registeredDate,
              ${MEMBER_SORT_COLUMNS}, ${CURRENT_PERIOD_COLUMNS} FROM members m ${CURRENT_PERIOD_JOIN}
              WHERE m.dojo_id = ? ORDER BY m.name, m.id`,
            )
            .bind(today, today, branchId),
        ),
        readPauses(branchId),
      ])
      const pauses = pauseIntervals(pauseRows)
      return members.map((member) => memberSummary(member, pauses))
    },
    products(branchId) {
      return queryRows<MembershipProduct>(
        database
          .prepare(
            `SELECT id, name, duration_months AS durationMonths
            FROM membership_products WHERE dojo_id = ? AND is_active = 1 AND membership_type = 'months'
            ORDER BY duration_months, id`,
          )
          .bind(branchId),
      )
    },
    async kioskMembers(branchId, lastFour, today) {
      const [members, pauseRows] = await Promise.all([
        queryRows<KioskRow>(
          database
            .prepare(
              `SELECT m.id, m.name, ${CURRENT_PERIOD_COLUMNS}
              FROM members m ${CURRENT_PERIOD_JOIN}
              WHERE m.dojo_id = ? AND m.phone_last4 = ? AND m.withdrawn_at IS NULL ORDER BY m.id`,
            )
            .bind(branchId, lastFour),
        ),
        readPauses(branchId, lastFour),
      ])
      const pauses = pauseIntervals(pauseRows)
      return members.map((member) => {
        const membership = currentMembership(member, pauses)
        return {
          id: member.id,
          displayName: member.name,
          today,
          ...(membership ? { membership } : {}),
        }
      })
    },
    async history(branchId, memberId) {
      const members = await queryRows<{ id: string }>(
        database
          .prepare('SELECT id FROM members WHERE dojo_id = ? AND id = ?')
          .bind(branchId, memberId),
      )
      if (members.length === 0) return undefined
      const historyRows = <Row>(columns: string, table: string, order: string) =>
        queryRows<Row>(
          database
            .prepare(
              `SELECT ${columns} FROM ${table} WHERE dojo_id = ? AND member_id = ?
              ORDER BY ${order}, id DESC`,
            )
            .bind(branchId, memberId),
        )
      const [periods, purchases, payments, refunds, pauses, changes] = await Promise.all([
        historyRows<MembershipPeriodHistory>(
          'id, start_date AS startDate, end_date AS endDate, status',
          'membership_periods',
          'created_at DESC',
        ),
        historyRows<MembershipPurchaseHistory>(
          `id, period_id AS periodId, product_name_snapshot AS productName, duration_months_snapshot AS durationMonths,
            total_sessions AS totalSessions, initial_remaining_sessions AS initialRemainingSessions,
            initial_remaining_reason AS initialRemainingReason,
            calculated_start_date AS calculatedStartDate, calculated_end_date AS calculatedEndDate,
            CAST(COALESCE(json_extract(sales_terms_snapshot_json, '$.description'), '') AS TEXT) AS salesTerms,
            CASE WHEN purchase_date_unknown = 1 THEN NULL ELSE purchased_at END AS purchasedAt`,
          'membership_purchases',
          'purchased_at DESC',
        ),
        historyRows<PaymentHistory>(
          'id, purchase_id AS purchaseId, method, paid_at AS paidAt',
          'payments',
          'paid_at DESC',
        ),
        historyRows<MembershipRefundHistory>(
          'id, period_id AS periodId, refund_date AS refundDate, reason',
          'membership_refunds',
          'created_at DESC',
        ),
        historyRows<MembershipPauseHistory>(
          `id, period_id AS periodId, requested_start_date AS requestedStartDate, requested_end_date AS requestedEndDate,
            actual_start_date AS actualStartDate, actual_end_date AS actualEndDate, granted_days AS grantedDays,
            recovered_days AS recoveredDays, reason, status`,
          'membership_pauses',
          'created_at DESC',
        ),
        historyRows<MembershipChangeHistory>(
          `id, period_id AS periodId, kind, before_start_date AS beforeStartDate, before_end_date AS beforeEndDate,
            after_start_date AS afterStartDate, after_end_date AS afterEndDate, reason, created_at AS createdAt`,
          'membership_period_changes',
          'created_at DESC',
        ),
      ])
      return {
        branchId,
        memberId,
        periods,
        purchases: purchases.map(purchaseHistoryTerms),
        payments,
        refunds,
        pauses,
        changes,
      }
    },
  }
}

function previewToday(environment: Pick<PreviewEnvironment, 'APP_ENV' | 'TEST_TODAY'>): string {
  if (environment.APP_ENV !== 'test' || environment.TEST_TODAY === undefined) return todayInSeoul()
  try {
    return addDays(environment.TEST_TODAY, 0)
  } catch {
    throw new PreviewRequestError(
      503,
      'PREVIEW_NOT_CONFIGURED',
      '테스트 기준 날짜 설정을 확인해주세요.',
    )
  }
}

/** 명시적으로 허용한 개발·테스트 가상 DB만 읽으며 운영 인증 없는 조회로 사용하지 않는다. */
export async function previewResponse(
  request: Request,
  environment: Pick<
    PreviewEnvironment,
    'APP_ENV' | 'PREVIEW_ENABLED' | 'TEST_TODAY' | 'AUTH_ENABLED'
  >,
  reader?: PreviewReader,
  authorizeBranch?: (branchId: string) => Promise<void>,
): Promise<Response> {
  if (
    (environment.APP_ENV !== 'development' && environment.APP_ENV !== 'test') ||
    environment.PREVIEW_ENABLED !== 'true' ||
    !reader
  )
    return jsonResponse(
      {
        code: 'PREVIEW_NOT_CONFIGURED',
        message: '로컬 개발의 D1·가상 데이터 설정을 확인해주세요.',
      },
      503,
    )
  try {
    const today = previewToday(environment)
    const route = previewRoute(new URL(request.url))
    if (!route) return jsonResponse({ code: 'NOT_FOUND', message: '경로를 찾을 수 없습니다.' }, 404)
    const method = route.kind === 'kiosk' ? 'POST' : 'GET'
    if (request.method !== method)
      return jsonResponse(
        { code: 'METHOD_NOT_ALLOWED', message: '지원하지 않는 요청입니다.' },
        405,
        {
          Allow: method,
        },
      )
    if (environment.AUTH_ENABLED === 'true' && route.kind === 'kiosk')
      return jsonResponse(
        { code: 'NOT_FOUND', message: '등록 기기의 조회는 전용 API에서 제공합니다.' },
        404,
      )
    if (environment.AUTH_ENABLED === 'true') {
      if (!authorizeBranch)
        throw new AuthError('AUTH_NOT_CONFIGURED', '관리자 지점 권한 설정을 확인해주세요.', 503)
      await authorizeBranch(route.branchId)
    }
    const lastFour = route.kind === 'kiosk' ? await lastFourInput(request) : undefined
    const { referenceDate, branchExists } = await reader.context(route.branchId)
    if (!referenceDate)
      return jsonResponse(
        {
          code: 'PREVIEW_NOT_CONFIGURED',
          message: '로컬 D1에 가상 데이터 seed를 먼저 적용해주세요.',
        },
        503,
      )
    if (!branchExists)
      return jsonResponse({ code: 'NOT_FOUND', message: '등록되지 않은 지점입니다.' }, 404)
    if (route.kind === 'kiosk' && lastFour !== undefined)
      return jsonResponse(await reader.kioskMembers(route.branchId, lastFour, today))
    if (route.kind === 'history' && route.memberId) {
      const history = await reader.history(route.branchId, route.memberId, route.page)
      if (!history)
        return jsonResponse({ code: 'NOT_FOUND', message: '회원을 찾을 수 없습니다.' }, 404)
      requirePurchaseDateSupport(request, history)
      return jsonResponse(
        request.headers.get(PRODUCT_TERMS_HEADER) === '1'
          ? history
          : legacyMembershipHistory(history),
      )
    }
    const [members, products] = await Promise.all([
      reader.members(route.branchId, today),
      reader.products(route.branchId),
    ])
    const branch: BranchPreviewData = {
      branchId: route.branchId,
      members,
      products,
      metadata: {
        source: 'd1',
        environment: environment.APP_ENV,
        dataset: 'synthetic-v1',
        loadedAt: new Date().toISOString(),
        referenceDate,
        today,
      },
    }
    return jsonResponse(branch)
  } catch (error) {
    if (error instanceof PreviewRequestError || error instanceof AuthError)
      return jsonResponse({ code: error.code, message: error.message }, error.status)
    return jsonResponse(
      { code: 'DATABASE_UNAVAILABLE', message: 'D1 미리보기 데이터를 조회하지 못했습니다.' },
      503,
    )
  }
}
