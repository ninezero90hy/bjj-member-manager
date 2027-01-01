import { addDays } from '../domain/membership'
import { parseSessionReservationTerm } from '../domain/membershipPurchase'
import type {
  HistoryRecording,
  AttendanceSessionHistory,
  MemberHistory,
  MembershipPauseHistory,
  MembershipPurchaseHistory,
  MembershipChangeHistory,
  MembershipSessionAdjustmentHistory,
  MembershipSessionEndHistory,
} from '../domain/types'
import { parseHistory } from './memberRepository'

const INVALID_HISTORY = '저장된 이력 응답을 확인할 수 없습니다.'

function record(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    throw new Error(INVALID_HISTORY)
  return Object.fromEntries(Object.entries(value))
}

function text(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(INVALID_HISTORY)
  return value
}

function instant(value: unknown): string {
  const timestamp = text(value)
  if (
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(timestamp) ||
    !Number.isFinite(Date.parse(timestamp))
  )
    throw new Error(INVALID_HISTORY)
  addDays(timestamp.slice(0, 10), 0)
  return timestamp
}

function recording(value: unknown): HistoryRecording {
  const entry = record(value)
  return {
    recordedBy: text(entry.recordedBy),
    recordedById: text(entry.recordedById),
    recordedAt: instant(entry.recordedAt),
  }
}

function purchaseOrigin(
  terms: Record<string, unknown>,
): MembershipPurchaseHistory['purchaseOrigin'] {
  if (terms.version === 'calendar-months-v1' && terms.reserved === true)
    return { kind: 'reservedMonths' }
  if (terms.version !== 'calendar-sessions-v1') return undefined
  if ('reservationTerm' in terms) {
    try {
      return { kind: 'reservedSessions', term: parseSessionReservationTerm(terms.reservationTerm) }
    } catch {
      return undefined
    }
  }
  if (terms.purchasedAfterExpiry === true) return { kind: 'afterExpiry' }
}

/** 구매 당시 판매 조건의 원문을 보존하면서 화면에서 쓰는 달력 기준 필드를 검증한다. */
export function readSalesTermsSnapshot(value: unknown) {
  const serialized = text(value)
  const decoded: unknown = JSON.parse(serialized)
  const terms = record(decoded)
  if (terms.version === 'gwangju-import-v1') {
    if (
      typeof terms.description !== 'string' ||
      terms.startDayIncluded !== true ||
      terms.weekendHolidayAutoExtension !== null ||
      terms.minimumDaysGuaranteed !== null ||
      'priceKrw' in terms
    )
      throw new Error(INVALID_HISTORY)
    return {
      version: terms.version,
      description: terms.description,
      startDayIncluded: true,
      weekendHolidayAutoExtension: null,
      minimumDaysGuaranteed: null,
    }
  }
  if (
    'priceKrw' in terms ||
    typeof terms.startDayIncluded !== 'boolean' ||
    typeof terms.weekendHolidayAutoExtension !== 'boolean' ||
    typeof terms.minimumDaysGuaranteed !== 'boolean' ||
    typeof terms.description !== 'string'
  )
    throw new Error(INVALID_HISTORY)
  return {
    version: text(terms.version),
    purchaseOrigin: purchaseOrigin(terms),
    description: terms.description,
    startDayIncluded: terms.startDayIncluded,
    weekendHolidayAutoExtension: terms.weekendHolidayAutoExtension,
    minimumDaysGuaranteed: terms.minimumDaysGuaranteed,
  }
}

function purchaseMetadata(
  value: unknown,
): Pick<
  MembershipPurchaseHistory,
  | 'salesTermsSnapshotJson'
  | 'purchaseOrigin'
  | 'cancellation'
  | 'weeklyAttendanceDays'
  | 'endDateReason'
> {
  const entry = record(value)
  const serialized = text(entry.salesTermsSnapshotJson)
  const snapshot = readSalesTermsSnapshot(serialized)
  const weeklyAttendanceDays =
    entry.weeklyAttendanceDays === undefined ? null : nullableInteger(entry.weeklyAttendanceDays, 1)
  if (weeklyAttendanceDays !== null && weeklyAttendanceDays > 7) throw new Error(INVALID_HISTORY)
  const metadata = {
    salesTermsSnapshotJson: serialized,
    ...('purchaseOrigin' in snapshot && snapshot.purchaseOrigin
      ? { purchaseOrigin: snapshot.purchaseOrigin }
      : {}),
    ...(entry.endDateReason ? { endDateReason: text(entry.endDateReason) } : {}),
    ...(weeklyAttendanceDays === null ? {} : { weeklyAttendanceDays }),
  }
  if (entry.cancellation === undefined) return metadata
  const cancellation = record(entry.cancellation)
  return {
    ...metadata,
    cancellation: {
      cancelledAt: instant(cancellation.cancelledAt),
      reason: text(cancellation.reason),
      cancelledBy: text(cancellation.cancelledBy),
    },
  }
}

function pauseMetadata(
  value: unknown,
): Pick<
  MembershipPauseHistory,
  | 'resolvedBy'
  | 'resolvedById'
  | 'resolvedAt'
  | 'refundResolution'
  | 'exhaustionCancelledAt'
  | 'exhaustionReason'
> {
  const entry = record(value)
  const { refundResolution, exhaustionCancelledAt } = entry
  if (exhaustionCancelledAt !== undefined || entry.exhaustionReason !== undefined) {
    if (
      entry.status !== 'cancelled' ||
      refundResolution !== undefined ||
      entry.resolvedBy !== null ||
      entry.resolvedById !== null ||
      entry.resolvedAt !== null
    )
      throw new Error(INVALID_HISTORY)
    const resolvedAt = instant(exhaustionCancelledAt)
    return {
      exhaustionCancelledAt: resolvedAt,
      exhaustionReason: text(entry.exhaustionReason),
      resolvedAt,
      resolvedBy: '시스템',
      resolvedById: null,
    }
  }
  if (
    refundResolution !== undefined &&
    refundResolution !== 'cancelled' &&
    refundResolution !== 'ended'
  )
    throw new Error(INVALID_HISTORY)
  if (entry.resolvedBy === null && entry.resolvedById === null && entry.resolvedAt === null) {
    if (refundResolution) throw new Error(INVALID_HISTORY)
    return { resolvedBy: null, resolvedById: null, resolvedAt: null }
  }
  return {
    resolvedBy: text(entry.resolvedBy),
    resolvedById: text(entry.resolvedById),
    resolvedAt: instant(entry.resolvedAt),
    ...(refundResolution ? { refundResolution } : {}),
  }
}

/** 이전 응답의 생략은 허용하되 실제 메모는 문자열로 검증해 관리자 이력에만 보존한다. */
function paymentMetadata(value: unknown) {
  const entry = record(value)
  if (entry.note !== undefined && (typeof entry.note !== 'string' || entry.note.includes('\0')))
    throw new Error(INVALID_HISTORY)
  if (entry.cancelled !== undefined && typeof entry.cancelled !== 'boolean')
    throw new Error(INVALID_HISTORY)
  return {
    ...(entry.note === undefined ? {} : { note: entry.note }),
    ...(entry.cancelled === undefined ? {} : { cancelled: entry.cancelled }),
    ...(entry.actualPaidDate === undefined
      ? {}
      : {
          actualPaidDate:
            entry.actualPaidDate === null ? null : addDays(text(entry.actualPaidDate), 0),
        }),
    ...(entry.dateChanges === undefined
      ? {}
      : {
          dateChanges: entries(entry.dateChanges).map((value) => {
            const change = record(value)
            const sequence = nullableInteger(change.sequence, 1)
            if (sequence === null) throw new Error(INVALID_HISTORY)
            return {
              sequence,
              beforeDate: change.beforeDate === null ? null : addDays(text(change.beforeDate), 0),
              afterDate: addDays(text(change.afterDate), 0),
              reason: text(change.reason),
              recordedBy: text(change.recordedBy),
              recordedById: text(change.recordedById),
              recordedAt: instant(change.recordedAt),
            }
          }),
        }),
  }
}

function periodState(value: unknown): 'active' | 'refunded' {
  if (value === 'active' || value === 'refunded') return value
  throw new Error(INVALID_HISTORY)
}

function nullableInteger(value: unknown, minimum?: number): number | null {
  if (value === null) return null
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    (minimum !== undefined && value < minimum)
  )
    throw new Error(INVALID_HISTORY)
  return value
}

function changeMetadata(
  value: unknown,
): Pick<
  MembershipChangeHistory,
  'beforeStatus' | 'afterStatus' | 'durationMonths' | 'daysDelta' | 'pauseId' | 'refundId'
> {
  const entry = record(value)
  const beforeStatus = entry.beforeStatus === null ? null : periodState(entry.beforeStatus)
  if ((entry.beforeStartDate === null) !== (beforeStatus === null)) throw new Error(INVALID_HISTORY)
  return {
    beforeStatus,
    afterStatus: periodState(entry.afterStatus),
    durationMonths: nullableInteger(entry.durationMonths, 1),
    daysDelta: nullableInteger(entry.daysDelta),
    ...(entry.pauseId === undefined ? {} : { pauseId: text(entry.pauseId) }),
    ...(entry.refundId === undefined ? {} : { refundId: text(entry.refundId) }),
  }
}

function correctionMetadata(value: unknown): Pick<MembershipChangeHistory, 'correction'> {
  const entry = record(value)
  if (entry.kind !== 'compensation_correction') return {}
  const correction = record(entry.correction)
  const beforeAppliedDays = nullableInteger(correction.beforeAppliedDays, 0)
  const afterAppliedDays = nullableInteger(correction.afterAppliedDays, 0)
  if (beforeAppliedDays === null || afterAppliedDays === null) throw new Error(INVALID_HISTORY)
  if (afterAppliedDays - beforeAppliedDays !== entry.daysDelta) throw new Error(INVALID_HISTORY)
  return {
    correction: {
      originalChangeId: text(correction.originalChangeId),
      beforeAppliedDays,
      afterAppliedDays,
    },
  }
}

function parseCorrectionCandidate(value: unknown): MemberHistory['correctionCandidate'] {
  if (value === undefined || value === null) return value
  const candidate = record(value)
  const originalDays = nullableInteger(candidate.originalDays, 1)
  const appliedDays = nullableInteger(candidate.appliedDays, 0)
  if (originalDays === null || appliedDays === null || appliedDays > originalDays)
    throw new Error(INVALID_HISTORY)
  return { originalChangeId: text(candidate.originalChangeId), originalDays, appliedDays }
}

/** 보상 회수의 구매 표식은 인증 이력에서만 검사하고 과거 응답의 부재를 허용한다. */
function pausePurchaseMetadata(
  value: unknown,
): Pick<MembershipPauseHistory, 'registeredPurchaseCount' | 'currentPurchaseCount'> {
  const entry = record(value)
  if (entry.registeredPurchaseCount === undefined && entry.currentPurchaseCount === undefined)
    return {}
  if (
    (entry.registeredPurchaseCount !== null &&
      (typeof entry.registeredPurchaseCount !== 'number' ||
        !Number.isSafeInteger(entry.registeredPurchaseCount) ||
        entry.registeredPurchaseCount < 0)) ||
    typeof entry.currentPurchaseCount !== 'number' ||
    !Number.isSafeInteger(entry.currentPurchaseCount) ||
    entry.currentPurchaseCount < 0
  )
    throw new Error(INVALID_HISTORY)
  return {
    registeredPurchaseCount: entry.registeredPurchaseCount,
    currentPurchaseCount: entry.currentPurchaseCount,
  }
}
function entries(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new Error(INVALID_HISTORY)
  return value
}

function sessionAdjustment(value: unknown): MembershipSessionAdjustmentHistory {
  const entry = record(value)
  const beforeRemainingSessions = nullableInteger(entry.beforeRemainingSessions, 0)
  const afterRemainingSessions = nullableInteger(entry.afterRemainingSessions, 0)
  if (beforeRemainingSessions === null || afterRemainingSessions === null)
    throw new Error(INVALID_HISTORY)
  return {
    id: text(entry.id),
    periodId: text(entry.periodId),
    reason: text(entry.reason),
    beforeRemainingSessions,
    afterRemainingSessions,
    ...recording(entry),
  }
}

function sessionAttendance(value: unknown): AttendanceSessionHistory {
  const entry = record(value)
  const remainingSessions = nullableInteger(entry.remainingSessions, 0)
  if (remainingSessions === null) throw new Error(INVALID_HISTORY)
  return {
    id: text(entry.id),
    periodId: text(entry.periodId),
    attendanceDate: addDays(text(entry.attendanceDate), 0),
    recordedAt: instant(entry.recordedAt),
    recordedBy: text(entry.recordedBy),
    remainingSessions,
  }
}

function sessionEnd(value: unknown): MembershipSessionEndHistory {
  const entry = record(value)
  const endedOn = addDays(text(entry.endedOn), 0)
  const beforeEndDate = addDays(text(entry.beforeEndDate), 0)
  const beforeRemainingSessions = nullableInteger(entry.beforeRemainingSessions, 1)
  if (endedOn > beforeEndDate || beforeRemainingSessions === null) throw new Error(INVALID_HISTORY)
  const end = {
    id: text(entry.id),
    periodId: text(entry.periodId),
    beforeEndDate,
    endedOn,
    beforeRemainingSessions,
    reason: text(entry.reason),
    recordedAt: instant(entry.recordedAt),
    recordedBy: text(entry.recordedBy),
  }
  const { source } = entry
  if (source === 'attendance' && beforeRemainingSessions === 1)
    return { ...end, source, attendanceId: text(entry.attendanceId) }
  if (source === 'adjustment')
    return {
      ...end,
      source,
      adjustmentId: text(entry.adjustmentId),
      recordedById: text(entry.recordedById),
    }
  throw new Error(INVALID_HISTORY)
}

/** 인증 이력은 날짜 검증에 처리자·시각·판매 조건·변경 상태 검증을 추가한다. */
export function parseManagedHistory(
  value: unknown,
  branchId: string,
  memberId: string,
): MemberHistory {
  const response = record(value)
  const history = parseHistory(value, branchId, memberId)
  entries(response.periods)
  const correctionCandidate = parseCorrectionCandidate(response.correctionCandidate)
  const changes = entries(response.changes).map((entry, index) => ({
    ...history.changes[index],
    ...recording(entry),
    ...changeMetadata(entry),
    ...correctionMetadata(entry),
  }))
  if (
    correctionCandidate &&
    !changes.some(
      (change) =>
        change.id === correctionCandidate.originalChangeId &&
        change.kind === 'compensation' &&
        change.daysDelta === correctionCandidate.originalDays,
    )
  )
    throw new Error(INVALID_HISTORY)
  return {
    ...history,
    ...(correctionCandidate === undefined ? {} : { correctionCandidate }),
    ...(response.sessionAttendances === undefined
      ? {}
      : { sessionAttendances: entries(response.sessionAttendances).map(sessionAttendance) }),
    ...(response.sessionAdjustments === undefined
      ? {}
      : { sessionAdjustments: entries(response.sessionAdjustments).map(sessionAdjustment) }),
    ...(response.sessionEnds === undefined
      ? {}
      : { sessionEnds: entries(response.sessionEnds).map(sessionEnd) }),
    purchases: entries(response.purchases).map((entry, index) => ({
      ...history.purchases[index],
      ...recording(entry),
      ...purchaseMetadata(entry),
    })),
    payments: entries(response.payments).map((entry, index) => ({
      ...history.payments[index],
      ...recording(entry),
      ...paymentMetadata(entry),
    })),
    refunds: entries(response.refunds).map((entry, index) => ({
      ...history.refunds[index],
      ...recording(entry),
    })),
    pauses: entries(response.pauses).map((entry, index) => ({
      ...history.pauses[index],
      ...recording(entry),
      ...pauseMetadata(entry),
      ...pausePurchaseMetadata(entry),
    })),
    changes,
  }
}
