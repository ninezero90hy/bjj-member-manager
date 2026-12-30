import { describe, expect, it } from 'vitest'
import type { MemberHistory } from '../domain/types'
import { parseManagedHistory, readSalesTermsSnapshot } from './memberHistory'

const recording = {
  recordedBy: '가상 관리자',
  recordedById: 'synthetic-admin',
  recordedAt: '2026-10-07T00:00:00.000Z',
}
const termsFields = {
  version: 'calendar-months-v1',
  startDayIncluded: true,
  weekendHolidayAutoExtension: false,
  minimumDaysGuaranteed: false,
  description: '달력 개월 계산',
  additionalCondition: '원문 보존 검사',
}
const terms = JSON.stringify(termsFields)
const cancellation = {
  cancelledAt: '2026-10-07T02:00:00.000Z',
  reason: '문의 중 오등록',
  cancelledBy: '가상 취소 관리자',
}
const history: MemberHistory = {
  branchId: 'rouge-suwon',
  memberId: 'synthetic-member',
  periods: [{ id: 'period', startDate: '2026-10-01', endDate: '2026-10-31', status: 'refunded' }],
  purchases: [
    {
      id: 'purchase',
      periodId: 'period',
      productName: '가상 당시 상품',
      durationMonths: 1,
      calculatedStartDate: '2026-10-01',
      calculatedEndDate: '2026-10-31',
      salesTerms: '달력 개월 계산',
      salesTermsSnapshotJson: terms,
      purchasedAt: recording.recordedAt,
      ...recording,
    },
  ],
  payments: [
    {
      id: 'payment',
      purchaseId: 'purchase',
      method: 'cash',
      paidAt: recording.recordedAt,
      note: '가상 수기 결제 메모',
      ...recording,
    },
  ],
  refunds: [
    {
      id: 'refund',
      periodId: 'period',
      refundDate: '2026-10-07',
      reason: '가상 환불 사유',
      ...recording,
    },
  ],
  pauses: [
    {
      id: 'pause',
      periodId: 'period',
      requestedStartDate: '2026-10-02',
      requestedEndDate: '2026-10-04',
      actualStartDate: '2026-10-02',
      actualEndDate: '2026-10-02',
      grantedDays: 3,
      recoveredDays: 2,
      reason: '가상 조기 복귀',
      status: 'returned',
      resolvedBy: recording.recordedBy,
      resolvedById: recording.recordedById,
      resolvedAt: recording.recordedAt,
      ...recording,
    },
  ],
  changes: [
    {
      id: 'change',
      periodId: 'period',
      kind: 'refund',
      beforeStartDate: '2026-10-01',
      beforeEndDate: '2026-10-31',
      afterStartDate: '2026-10-01',
      afterEndDate: '2026-10-31',
      beforeStatus: 'active',
      afterStatus: 'refunded',
      durationMonths: null,
      daysDelta: 0,
      reason: '가상 환불',
      createdAt: recording.recordedAt,
      ...recording,
    },
  ],
}

describe('횟수권 구매 당시 처리 구분', () => {
  const snapshot = (fields: Record<string, unknown>) =>
    readSalesTermsSnapshot(
      JSON.stringify({ ...termsFields, version: 'calendar-sessions-v1', ...fields }),
    )

  it('기존 기록과 잘못된 표시는 만료 후 구매로 추정하지 않는다', () => {
    expect(snapshot({}).purchaseOrigin).toBeUndefined()
    expect(snapshot({ purchasedAfterExpiry: 'true' }).purchaseOrigin).toBeUndefined()
    expect(snapshot({ purchasedAfterExpiry: true }).purchaseOrigin).toEqual({ kind: 'afterExpiry' })
  })

  it('예약 약정은 검증한 값만 사용한다', () => {
    const term = { mode: 'months', value: 12 }
    expect(snapshot({ reservationTerm: term }).purchaseOrigin).toEqual({
      kind: 'reservedSessions',
      term,
    })
    expect(snapshot({ reservationTerm: { ...term, value: 13 } }).purchaseOrigin).toBeUndefined()
    expect(
      readSalesTermsSnapshot(JSON.stringify({ ...termsFields, reserved: true })).purchaseOrigin,
    ).toEqual({ kind: 'reservedMonths' })
  })
})

describe('인증된 회원 이력 검증', () => {
  it('이관 구매의 미확인 구매일과 기록 시각 및 확인되지 않은 판매 조건을 구분한다', () => {
    const imported = {
      ...history,
      purchases: [
        {
          ...history.purchases[0],
          purchasedAt: null,
          salesTermsSnapshotJson: JSON.stringify({
            version: 'gwangju-import-v1',
            description: '확정 기간 보존',
            startDayIncluded: true,
            weekendHolidayAutoExtension: null,
            minimumDaysGuaranteed: null,
          }),
        },
      ],
    }
    const parsed = parseManagedHistory(imported, history.branchId, history.memberId)
    expect(parsed.purchases[0].purchasedAt).toBeNull()
    expect(parsed.purchases[0].recordedAt).toBe(recording.recordedAt)
    expect(parsed.purchases[0].salesTermsSnapshotJson).toBe(
      imported.purchases[0].salesTermsSnapshotJson,
    )
  })

  it('환불과 원구매 날짜·메모·원문 조건·처리자·휴회 복귀·변경 상태를 그대로 보존한다', () => {
    expect(parseManagedHistory(history, history.branchId, history.memberId)).toEqual(history)
    expect(
      parseManagedHistory(history, history.branchId, history.memberId).purchases[0]
        .salesTermsSnapshotJson,
    ).toBe(terms)
  })
  it('원구매와 결제를 보존하며 취소 시각·사유·관리자를 별도로 읽는다', () => {
    const cancelledHistory: MemberHistory = {
      ...history,
      purchases: [{ ...history.purchases[0], cancellation }],
    }
    expect(parseManagedHistory(cancelledHistory, history.branchId, history.memberId)).toEqual(
      cancelledHistory,
    )
  })
  it('횟수권 종료 원인에 따라 마지막 출석과 관리자 조정 기록을 구분한다', () => {
    const endedHistory: MemberHistory = {
      ...history,
      sessionEnds: [
        {
          id: 'attendance-period',
          periodId: 'attendance-period',
          source: 'attendance',
          attendanceId: 'attendance',
          beforeEndDate: '2026-10-31',
          endedOn: '2026-10-07',
          beforeRemainingSessions: 1,
          reason: '마지막 출석으로 남은 횟수를 모두 사용했습니다.',
          recordedAt: recording.recordedAt,
          recordedBy: '시스템',
        },
        {
          id: 'adjustment-period',
          periodId: 'adjustment-period',
          source: 'adjustment',
          adjustmentId: 'adjustment',
          beforeEndDate: '2026-10-31',
          endedOn: '2026-10-07',
          beforeRemainingSessions: 3,
          reason: '가상 잔여 조정 사유',
          ...recording,
        },
      ],
    }
    expect(parseManagedHistory(endedHistory, history.branchId, history.memberId)).toEqual(
      endedHistory,
    )
  })
  it.each([
    null,
    { ...cancellation, cancelledAt: '2026-02-30T00:00:00.000Z' },
    { ...cancellation, reason: '' },
    { ...cancellation, cancelledBy: 1 },
  ])('취소 기록이 유효하지 않은 인증 이력을 표시하지 않는다', (metadata: unknown) => {
    const response = {
      ...history,
      purchases: [{ ...history.purchases[0], cancellation: metadata }],
    }
    expect(() => parseManagedHistory(response, history.branchId, history.memberId)).toThrow()
  })
  it.each(['periods', 'purchases', 'payments', 'refunds', 'pauses', 'changes'] as const)(
    '%s 전체 21건을 검증하고 보존한다',
    (group) => {
      const entries = Array.from({ length: 21 }, (_, index) => ({
        ...history[group][0],
        id: `id-${index}`,
      }))
      const parsed = parseManagedHistory(
        { ...history, [group]: entries },
        history.branchId,
        history.memberId,
      )
      expect(parsed[group].map((entry) => entry.id)).toEqual(entries.map((entry) => entry.id))
    },
  )
  it.each([
    { ...history, payments: [{ ...history.payments[0], note: null }] },
    { ...history, payments: [{ ...history.payments[0], note: 12 }] },
    { ...history, branchId: 'foreign' },
    { ...history, memberId: 'foreign' },
    { ...history, refunds: [{ ...history.refunds[0], recordedById: undefined }] },
    { ...history, refunds: [{ ...history.refunds[0], recordedAt: '2026-02-30T00:00:00.000Z' }] },
    { ...history, refunds: [{ ...history.refunds[0], amount: -1 }] },
    { ...history, purchases: [{ ...history.purchases[0], salesTermsSnapshotJson: '{}' }] },
    {
      ...history,
      purchases: [
        {
          ...history.purchases[0],
          salesTermsSnapshotJson: JSON.stringify({ ...termsFields, priceKrw: 0 }),
        },
      ],
    },
    {
      ...history,
      purchases: [{ ...history.purchases[0], salesTermsSnapshotJson: 'invalid json' }],
    },
    { ...history, pauses: [{ ...history.pauses[0], resolvedById: null }] },
    { ...history, changes: [{ ...history.changes[0], daysDelta: 0.5 }] },
    { ...history, changes: [{ ...history.changes[0], beforeStatus: null }] },
    { ...history, changes: [{ ...history.changes[0], afterStatus: 'unknown' }] },
    { ...history, pagination: { page: 1, pageSize: 20, hasMore: false } },
    { ...history, page: 1 },
    { ...history, pageSize: 20 },
    { ...history, hasMore: false },
  ])('잘못된 범위·기록·조건·금액·상태·페이지 응답을 표시하지 않는다', (response) => {
    expect(() => parseManagedHistory(response, history.branchId, history.memberId)).toThrow()
  })
})

it.each([
  { registeredPurchaseCount: -1, currentPurchaseCount: 1 },
  { registeredPurchaseCount: 1, currentPurchaseCount: '1' },
  { registeredPurchaseCount: 1.5, currentPurchaseCount: 2 },
  { registeredPurchaseCount: 1 },
])('권한 있는 휴회 이력의 구매 표식도 검증한다', (metadata) =>
  expect(() =>
    parseManagedHistory(
      { ...history, pauses: [{ ...history.pauses[0], ...metadata }] },
      history.branchId,
      history.memberId,
    ),
  ).toThrow(),
)
