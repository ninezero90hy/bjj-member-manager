/** 격리 이관·출석 검증에서 실제 자료 대신 사용하는 합성 원본을 만든다. */
export function syntheticInput() {
  const products = [
    ...Array.from({ length: 10 }, (_, index) => ({
      sourceId: `month-${index}`,
      name: `가상 개월 ${index}`,
      type: 'months',
      durationMonths: index === 6 ? 3 : 1,
      weeklyAttendanceDays: index < 5 ? 3 : 7,
      totalSessions: null,
    })),
    ...[5, 15, 10, 20, 30, 40, 50, 60, 70].map((totalSessions) => ({
      sourceId: `sessions-${totalSessions}`,
      name: `가상 횟수 ${totalSessions}`,
      type: 'sessions',
      durationMonths: null,
      weeklyAttendanceDays: null,
      totalSessions,
    })),
  ]
  const contracts = Array.from({ length: 319 }, (_, index) => ({
    sourceId: `contract-${index}`,
    name: `가상 회원 ${index}`,
    phone: `010${String(index).padStart(8, '0')}`,
    registeredDate: '2026-01-01',
    note: '',
    productSourceId: 'month-0',
    startDate: '2026-01-01',
    endDate: '2027-01-01',
    excluded: index === 318,
    remainingSessions: null as number | null,
    withoutPurchase: false,
    weeklyEvidence: 'explicit' as 'explicit' | 'branch_unlimited' | null,
  }))
  for (const item of contracts.slice(0, 21)) {
    item.productSourceId = 'sessions-10'
    item.remainingSessions = 10
    item.weeklyEvidence = null
  }
  for (const item of contracts.slice(123, 153)) {
    item.productSourceId = 'month-5'
    item.weeklyEvidence = 'branch_unlimited'
  }
  for (const item of contracts.slice(153, 171)) {
    item.productSourceId = 'month-6'
    item.weeklyEvidence = 'branch_unlimited'
  }
  for (const item of contracts.slice(171)) item.productSourceId = 'month-7'
  for (const item of contracts.slice(0, 12)) {
    item.productSourceId = 'sessions-10'
    item.remainingSessions = 0
    item.endDate = '2026-05-01'
    item.withoutPurchase = true
  }
  contracts[12].productSourceId = 'sessions-5'
  contracts[12].remainingSessions = 6
  contracts[13].productSourceId = 'sessions-15'
  contracts[13].remainingSessions = 26
  contracts[14].remainingSessions = 1
  contracts[16].remainingSessions = 0
  contracts[17].endDate = '2026-05-01'
  return { referenceDate: '2026-10-07', products, contracts }
}
