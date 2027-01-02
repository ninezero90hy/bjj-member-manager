import { mutationDayCondition } from '../business/mutation.ts'
import { isKioskAttendanceClosed, seoulDateAt } from '../../src/domain/membership.ts'
import { KIOSK_CLOSED_MESSAGE } from '../../src/domain/kioskAttendance.ts'
import {
  ATTENDANCE_CONTRACT_ALLOWED,
  ATTENDANCE_CONTRACT_COLUMNS,
  ATTENDANCE_CONTRACT_PRODUCT,
  ATTENDANCE_CONTRACT_VALUES,
  SAME_DAY_ATTENDANCE,
  recordAttendanceSessionUse,
} from './contract.ts'
import type { D1Database, D1DatabaseSession } from '@cloudflare/workers-types'
import { parseKioskAttendance, type KioskAttendance } from '../../src/domain/kioskAttendance.ts'
import { membershipAttendanceWeek, maskName } from '../../src/domain/membership.ts'
import { AuthError, credentialHash } from '../auth/http.ts'
import type { DeviceIdentity } from '../devices/access.ts'
import { CURRENT_DEVICE, reserveKioskRequest } from '../kiosk/lookups.ts'
import {
  ATTENDANCE_RETRY_WINDOW_MS,
  kioskAttendanceIntentHash,
} from '../kiosk/attendance-intent.ts'
import {
  ATTENDANCE_VERSION_ALLOWED,
  CURRENT_SELECTION,
  NO_CURRENT_PAUSE,
  attendanceVersionBindings,
  requireAttendanceEligibility,
  selectionBindings,
  type AttendanceEligibility,
} from './eligibility.ts'
const FULL_NAME_RESULT_PREFIX = 'kiosk-full-name-v1:'
const GENERATED_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u
type ConfirmedAttendance = KioskAttendance & { fullNameReceipt: boolean }
type KioskWriteBoundary = { requestDay?: string; retry: boolean; now: () => Date }

function requireOpenAttendance(instant: Date) {
  if (isKioskAttendanceClosed(instant))
    throw new AuthError('KIOSK_ATTENDANCE_CLOSED', KIOSK_CLOSED_MESSAGE, 409)
}
const RESULT_LIFETIME_MS = 86_400_000
const OWN_RESULT = 'EXISTS(SELECT 1 FROM idempotency_requests WHERE id=?)'
type StoredResult = { id: string; requestHash: string; responseJson: string }
async function readResult(
  session: D1DatabaseSession,
  identity: DeviceIdentity,
  key: string,
  now: string,
) {
  return session
    .prepare(
      `SELECT id,request_hash AS requestHash,response_json AS responseJson FROM idempotency_requests
    WHERE requester_kiosk_device_id=? AND dojo_id=? AND idempotency_key=? AND ${CURRENT_DEVICE}`,
    )
    .bind(
      identity.id,
      identity.branchId,
      key,
      identity.id,
      identity.branchId,
      identity.version,
      now,
    )
    .first<StoredResult>()
}
function confirmedResult(
  stored: StoredResult,
  hash: string,
  replayed: boolean,
): ConfirmedAttendance {
  if (stored.requestHash !== hash)
    throw new AuthError('IDEMPOTENCY_CONFLICT', '같은 요청 키의 본문이 다릅니다.', 409)
  const decoded: unknown = JSON.parse(stored.responseJson)
  // 기존 기기 요청 ID는 접두사 없는 UUID다. 최초 응답의 JSON 형식은 구 Worker도 읽을 수 있게 유지한다.
  const fullNameReceipt =
    stored.id.startsWith(FULL_NAME_RESULT_PREFIX) &&
    GENERATED_UUID.test(stored.id.slice(FULL_NAME_RESULT_PREFIX.length))
  return { ...parseKioskAttendance(decoded, replayed), replayed, fullNameReceipt }
}
/** 최신 조건을 batch 안에서 재검사하고 일일 출석·생성 감사·기기 멱등 결과를 함께 확정한다. */
export async function persistAttendance(
  database: D1Database,
  identity: DeviceIdentity,
  tokenHash: string,
  key: string,
  hash: string,
  eligible: AttendanceEligibility,
  today: string,
  now: string,
  checkedInAt = now,
  dateCondition = mutationDayCondition({}),
  selectionTime = now,
  writeBoundary?: KioskWriteBoundary,
): Promise<ConfirmedAttendance> {
  const session = database.withSession('first-primary')
  const issuedDay = writeBoundary?.requestDay ? seoulDateAt(new Date(now)) : null
  const week = membershipAttendanceWeek(today)
  const maskedName = maskName(eligible.displayName)
  const auditDisplayName = maskedName === eligible.displayName ? '회원 이름 숨김' : maskedName
  const operationId = FULL_NAME_RESULT_PREFIX + crypto.randomUUID(),
    attendanceId = crypto.randomUUID()
  const snapshot = JSON.stringify({
    displayName: eligible.displayName,
    productName: eligible.productName,
    startDate: eligible.startDate,
    endDate: eligible.endDate,
    remainingDays: eligible.remainingDays,
    attendanceDate: today,
  })
  await session.batch([
    session
      .prepare(
        `INSERT INTO idempotency_requests(id,dojo_id,requester_kiosk_device_id,idempotency_key,request_hash,response_status,response_json,created_at,expires_at)
      SELECT ?,?,?,?,?,200,'{}',?,? WHERE EXISTS(SELECT 1 ${CURRENT_SELECTION}
      AND m.id=? AND p.id=? AND ${ATTENDANCE_VERSION_ALLOWED} AND p.status='active' AND p.start_date<=? AND p.end_date>=?
      AND p.sessions_ended_on IS NULL AND ${NO_CURRENT_PAUSE} AND ${ATTENDANCE_CONTRACT_ALLOWED} AND ${dateCondition.sql}) ON CONFLICT DO NOTHING`,
      )
      .bind(
        operationId,
        identity.branchId,
        identity.id,
        key,
        hash,
        now,
        new Date(Date.parse(now) + RESULT_LIFETIME_MS).toISOString(),
        today,
        ...selectionBindings(identity, tokenHash, now, selectionTime, issuedDay),
        eligible.memberId,
        eligible.periodId,
        ...attendanceVersionBindings(eligible.memberVersion, eligible.periodVersion, today),
        today,
        today,
        today,
        today,
        today,
        today,
        week.startDate,
        week.endDate,
        ...dateCondition.bindings,
      ),
    session
      .prepare(
        `INSERT INTO attendances(id,dojo_id,member_id,attendance_date,checked_in_at,source,kiosk_device_id,created_at,${ATTENDANCE_CONTRACT_COLUMNS})
      SELECT ?,?,?,?,?,'kiosk',?,?,${ATTENDANCE_CONTRACT_VALUES}
      FROM membership_periods p CROSS JOIN (SELECT ? AS attendanceDay) observed ${ATTENDANCE_CONTRACT_PRODUCT} WHERE p.id = ? AND p.dojo_id = ? AND p.member_id = ? AND NOT ${SAME_DAY_ATTENDANCE} AND ${OWN_RESULT}
      ON CONFLICT(dojo_id,member_id,attendance_date) DO NOTHING`,
      )
      .bind(
        attendanceId,
        identity.branchId,
        eligible.memberId,
        today,
        checkedInAt,
        identity.id,
        now,
        week.startDate,
        week.endDate,
        today,
        eligible.periodId,
        identity.branchId,
        eligible.memberId,
        today,
        operationId,
      ),
    ...recordAttendanceSessionUse(
      session,
      identity.branchId,
      eligible.memberId,
      attendanceId,
      operationId,
      now,
    ),
    session
      .prepare(
        `UPDATE idempotency_requests SET response_json=(SELECT json_patch(json_set(
      json_patch(?,COALESCE(a.contract_receipt_json,'{}')),
      '$.productName',json_extract(COALESCE(a.contract_receipt_json,?), '$.productName'),
      '$.attendanceId',a.id,'$.checkedInAt',a.checked_in_at,'$.outcome',CASE WHEN a.id=? THEN 'created' ELSE 'already_checked_in' END,'$.replayed',json('false')),
      CASE WHEN a.contract_type='sessions' THEN json_object('remainingSessions',a.remaining_sessions_after) ELSE '{}' END)
      FROM attendances a WHERE a.dojo_id=? AND a.member_id=? AND a.attendance_date=?) WHERE id=?`,
      )
      .bind(
        snapshot,
        snapshot,
        attendanceId,
        identity.branchId,
        eligible.memberId,
        today,
        operationId,
      ),
    session
      .prepare(
        `INSERT INTO audit_logs(id,dojo_id,member_id,actor_kiosk_device_id,operation,target_type,target_id,after_json,created_at)
      SELECT ?,?,?,?,'attendance.created','attendance',?,json_set(response_json,'$.displayName',?),? FROM idempotency_requests
      WHERE id=? AND EXISTS(SELECT 1 FROM attendances WHERE id=?)`,
      )
      .bind(
        crypto.randomUUID(),
        identity.branchId,
        eligible.memberId,
        identity.id,
        attendanceId,
        auditDisplayName,
        now,
        operationId,
        attendanceId,
      ),
  ])
  const stored = await readResult(session, identity, key, now)
  if (stored) return confirmedResult(stored, hash, stored.id !== operationId)
  if (writeBoundary) requireOpenAttendance(writeBoundary.now())
  await requireAttendanceEligibility(
    session,
    identity,
    tokenHash,
    today,
    now,
    selectionTime,
    issuedDay,
  )
  throw new AuthError(
    'ATTENDANCE_CHANGED',
    '저장 전에 이용 상태가 변경됐습니다. 다시 확인해주세요.',
    409,
  )
}
/** 현재 기기와 동일 본문을 먼저 확인하므로 만료 토큰·자정·환불 이후에도 과거 저장 결과만 재확인한다. */
export async function checkInKiosk(
  database: D1Database,
  identity: DeviceIdentity,
  token: string,
  key: string,
  today: string,
  now: string,
  checkedInAt = now,
  dateCondition = mutationDayCondition({}),
  writeBoundary?: KioskWriteBoundary,
) {
  if (!/^[A-Za-z0-9_-]{16,100}$/.test(key))
    throw new AuthError('INVALID_INPUT', '요청 키를 확인해주세요.')
  const tokenHash = await credentialHash(token)
  const hash = await credentialHash(
    JSON.stringify({ operation: 'kiosk.attendance', branchId: identity.branchId, tokenHash }),
  )
  const session = database.withSession('first-primary')
  const stored = await readResult(session, identity, key, now)
  if (stored) return confirmedResult(stored, hash, true)
  if (writeBoundary) {
    requireOpenAttendance(new Date(now))
    if (writeBoundary.requestDay && writeBoundary.requestDay !== today)
      throw new AuthError('SELECTION_EXPIRED', '날짜가 바뀌었습니다. 다시 입력해주세요.', 409)
  }
  const intent = writeBoundary?.requestDay
  const selectionHash = intent ? await kioskAttendanceIntentHash(token, key, today) : tokenHash
  const selectionTime =
    intent && !writeBoundary?.retry
      ? new Date(Date.parse(now) + ATTENDANCE_RETRY_WINDOW_MS).toISOString()
      : now
  try {
    const { session: limited } = await reserveKioskRequest(database, identity, now)
    const eligible = await requireAttendanceEligibility(
      limited,
      identity,
      selectionHash,
      today,
      now,
      selectionTime,
      writeBoundary?.requestDay ? seoulDateAt(new Date(now)) : null,
    )
    return await persistAttendance(
      database,
      identity,
      selectionHash,
      key,
      hash,
      eligible,
      today,
      now,
      checkedInAt,
      dateCondition,
      selectionTime,
      writeBoundary,
    )
  } catch (error) {
    if (!(error instanceof AuthError)) throw error
    const latest = await readResult(database.withSession('first-primary'), identity, key, now)
    if (latest) return confirmedResult(latest, hash, true)
    throw error
  }
}
