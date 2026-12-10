/** 입력 fixture를 읽지 않고 합성 계약별 승인 기준을 독립적으로 구성한다. */
export function syntheticApproval() {
  return {
    excludedSourceId: 'contract-318',
    products: [
      ...Array.from({ length: 10 }, (_, i) => ({
        sourceId: `month-${i}`,
        name: `가상 개월 ${i}`,
        type: 'months',
        durationMonths: i === 6 ? 3 : 1,
        weeklyAttendanceDays: i < 5 ? 3 : 7,
        totalSessions: null,
      })),
      ...[5, 15, 10, 20, 30, 40, 50, 60, 70].map((n) => ({
        sourceId: `sessions-${n}`,
        name: `가상 횟수 ${n}`,
        type: 'sessions',
        durationMonths: null,
        weeklyAttendanceDays: null,
        totalSessions: n,
      })),
    ],
    contracts: Array.from({ length: 319 }, (_, index) => {
      const session = index < 21
      let productSourceId = 'month-7'
      let durationMonths: number | null = 1
      let weeklyAttendanceDays: number | null = 7
      let totalSessions: number | null = null
      let remainingSessions: number | null = null
      let weeklyEvidence: string | null = 'explicit'
      if (session) {
        productSourceId = 'sessions-10'
        durationMonths = null
        weeklyAttendanceDays = null
        totalSessions = 10
        remainingSessions = 10
        weeklyEvidence = null
        if (index < 12 || index === 16) remainingSessions = 0
        if (index === 12) {
          productSourceId = 'sessions-5'
          totalSessions = 5
          remainingSessions = 6
        }
        if (index === 13) {
          productSourceId = 'sessions-15'
          totalSessions = 15
          remainingSessions = 26
        }
        if (index === 14) remainingSessions = 1
      }
      if (!session) {
        if (index < 123) {
          productSourceId = 'month-0'
          weeklyAttendanceDays = 3
        }
        if (index >= 123 && index < 153) {
          productSourceId = 'month-5'
          weeklyEvidence = 'branch_unlimited'
        }
        if (index >= 153 && index < 171) {
          productSourceId = 'month-6'
          durationMonths = 3
          weeklyEvidence = 'branch_unlimited'
        }
      }
      return {
        sourceId: `contract-${index}`,
        status: index === 318 ? 'suspended' : 'eligible',
        productSourceId,
        startDate: '2026-01-01',
        endDate: index < 12 || index === 17 ? '2026-05-01' : '2027-01-01',
        productType: session ? 'sessions' : 'months',
        durationMonths,
        weeklyAttendanceDays,
        totalSessions,
        remainingSessions,
        withoutPurchase: index < 12,
        weeklyEvidence,
      }
    }),
  }
}
