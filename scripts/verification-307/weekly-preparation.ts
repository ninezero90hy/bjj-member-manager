import type { Case, Facts, Requirements, Scope } from './outcomes.ts'

export const t004Requirements: Requirements = {
  preparation: {
    contract: { label: '12/22~24 주 7일권과 시작 전 추가 구매 0건', expected: true },
    priorVisits: { label: '12/22~24 실제 키오스크 출석 일수', expected: 3 },
    priorRows: { label: '12/25 이전의 해당 주 출석 행', expected: 3 },
    sameDayRows: { label: '전환 검증 전 12/25 출석 행', expected: 0 },
  },
  evidence: {
    renewed: { label: '자연 만료 후 주 3일권 구매', expected: true },
    kioskCode: { label: '키오스크 차단 코드', expected: 'MEMBERSHIP_WEEKLY_LIMIT' },
    weekCount: { label: '이번 주 실제 출석 누적', expected: 3 },
    newRows: { label: '신규 출석 행', expected: 0 },
  },
}

export const w017Requirements: Requirements = {
  preparation: {
    mondayVisits: { label: '12/21 실제 키오스크 출석 행', expected: 1 },
  },
  evidence: {
    mondayPreserved: { label: '이전 실제 출석 1건 보존', expected: true },
  },
}

export function builtinRequirements(entry: Pick<Case, 'id' | 'date'>, scope: Scope) {
  if (entry.id === 'W017' && scope === 'operating') return w017Requirements
  if (entry.id === 'T004' && entry.date === '2026-12-25') return t004Requirements
  if (entry.id === 'E001' && entry.date === '2026-12-21~2026-12-22') {
    return {
      preparation: {
        beforeMidnight: { label: '자정 전 관찰한 한국 날짜', expected: '2026-12-21' },
        contractEnd: { label: '계약 종료일', expected: '2026-12-21' },
        remaining: { label: '자정 경계에서 잔여 횟수 존재', expected: true },
      },
      evidence: {
        beforeStatus: { label: '12/21 종료일의 이용 상태', expected: '이용 중' },
        afterMidnight: { label: '12/22 자정 후 관찰한 한국 날짜', expected: '2026-12-22' },
        afterStatus: { label: '12/22 자정 후 이용 상태', expected: '만료' },
        denied: { label: '자정 후 키오스크 출석 차단', expected: true },
        newRows: { label: '출석 차단 이후 저장 행 증가', expected: 0 },
      },
    } satisfies Requirements
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('D1 결과에서 객체가 필요합니다.')
  return { ...value }
}

function isCalendarDay(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const parsed = new Date(value)
  return Number.isFinite(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value
}

/** 검증 전용 회원의 읽기 결과로 T004 준비 조건을 확인한다. */
export function t004Readiness(input: unknown, source: string): Facts {
  const snapshot = asRecord(input)
  const raw: unknown =
    typeof snapshot.attendances === 'string'
      ? JSON.parse(snapshot.attendances)
      : snapshot.attendances
  if (!Array.isArray(raw)) throw new Error('D1 출석 목록이 필요합니다.')
  const rows = raw.map(asRecord)
  if (rows.some((row) => !isCalendarDay(row.day))) {
    throw new Error('출석 기록의 날짜를 확인할 수 없습니다.')
  }
  const visits = ['2026-12-22', '2026-12-23', '2026-12-24']
  const priorVisits = visits.filter((day, index) => {
    const saved = rows.filter((row) => row.day === day)
    return (
      saved.length === 1 &&
      saved[0].source === 'kiosk' &&
      saved[0].weekly_limit === 7 &&
      saved[0].week_total === index + 1
    )
  }).length
  const priorRows = rows.filter(
    (row) => typeof row.day === 'string' && row.day >= '2026-12-21' && row.day < '2026-12-25',
  ).length
  return {
    contract: {
      actual:
        isCalendarDay(snapshot.start_date) &&
        snapshot.start_date <= '2026-12-22' &&
        snapshot.end_date === '2026-12-24' &&
        snapshot.weekly_attendance_days === 7 &&
        snapshot.future_advance === 0,
      source,
    },
    priorVisits: { actual: priorVisits, source },
    priorRows: { actual: priorRows, source },
    sameDayRows: { actual: rows.filter((row) => row.day === '2026-12-25').length, source },
  }
}
