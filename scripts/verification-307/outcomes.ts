import { todayInSeoul } from '../../src/domain/membership.ts'
import { builtinRequirements } from './weekly-preparation.ts'

export type Scope = 'operating' | 'isolated'
export type Status = '성공' | '실패' | '미실시'
export type Value = boolean | number | string | null

export type Check = { label: string; expected: Value; confirmsEvidence?: true }
export type Fact = { actual?: Value; source: string; unavailable?: string }
export type Facts = Record<string, Fact>
export type Case = {
  id: string
  date: string | null
  condition: string
  expected: string
  archive?: { version?: string; recordedAt: string; actual: string; source: string }
}
export type Policy = { basis: string; conflict: string; resolved: boolean }
export type Requirements = {
  preparation: Record<string, Check>
  evidence: Record<string, Check>
  policy?: Policy
}
export type Run = { scope: Scope; version: string; startedAt: string }
export type PlanRow = Case & {
  requirements?: Requirements
  readiness: Facts
  blockers: string[]
}
export type Attempt = Run & {
  id: string
  date: string | null
  checkedAt: string
  status: Status
  reason: string
  preparation: Facts
  observations: Facts
  requirements?: Requirements
  policy?: Policy
}

export function caseKey(entry: Pick<Case, 'id' | 'date'>) {
  return entry.date ? `${entry.id}@${entry.date}` : entry.id
}

function onOperatingDate(run: Run, date: Case['date'], instant: string) {
  if (run.scope !== 'operating' || !date) return true
  const [first, last = first] = date.split('~')
  const today = todayInSeoul(new Date(instant))
  return first <= today && today <= last
}

function ownFact(facts: Facts, key: string) {
  return Object.hasOwn(facts, key) ? facts[key] : undefined
}

function checkResult(check: Check, fact?: Fact) {
  if (fact?.unavailable) return `${check.label}: ${fact.unavailable}`
  if (!fact?.source.trim() || fact.actual === undefined) return `${check.label}: 확인 근거 없음`
  return fact.actual === check.expected
    ? null
    : `${check.label}: 기대 ${JSON.stringify(check.expected)}, 확인 ${JSON.stringify(fact.actual)}`
}

/** 상태·자료·일자와 기대 근거를 검토한 뒤에만 실행 대상으로 표시한다. */
export function prepareCase(
  run: Run,
  entry: Case,
  readiness: Facts,
  requirements?: Requirements,
): PlanRow {
  const builtin = builtinRequirements(entry, run.scope)
  if (builtin) requirements = { ...builtin, policy: requirements?.policy }
  const blockers: string[] = []
  if (!requirements || !Object.keys(requirements.preparation).length) {
    blockers.push('준비 조건 정의 없음')
  }
  if (!requirements || !Object.keys(requirements.evidence).length)
    blockers.push('필요 근거 정의 없음')
  if (requirements?.policy && !requirements.policy.resolved) blockers.push('판정 기준 확인 필요')
  if (!onOperatingDate(run, entry.date, run.startedAt)) {
    blockers.push(`운영 검증일 ${entry.date}에 실제 확인 필요`)
  }
  for (const [id, check] of Object.entries(requirements?.preparation ?? {})) {
    const reason = checkResult(check, ownFact(readiness, id))
    if (reason) blockers.push(reason)
  }
  return { ...entry, requirements, readiness, blockers }
}

/** 준비 실패와 결과 확인 불가는 실제 동작 불일치와 구분한다. */
export function recordCase(
  run: Run,
  row: PlanRow,
  observations: Facts,
  checkedAt: string,
): Attempt {
  const attempt = {
    scope: run.scope,
    version: run.version,
    startedAt: run.startedAt,
    id: row.id,
    date: row.date,
    checkedAt,
    preparation: row.readiness,
    observations,
    requirements: row.requirements,
    policy: row.requirements?.policy,
  }
  if (row.blockers.length || !row.requirements) {
    return {
      ...attempt,
      status: '미실시',
      reason: row.blockers.join(' · ') || '준비 조건 정의 없음',
    }
  }
  const completionDate = row.date?.split('~').at(-1) ?? null
  if (!onOperatingDate(run, completionDate, checkedAt)) {
    return { ...attempt, status: '미실시', reason: `운영 검증일 ${row.date}에 실제 확인 필요` }
  }
  const checks = Object.entries(row.requirements.evidence)
  const missing = checks.flatMap(([id, check]) => {
    const fact = ownFact(observations, id)
    if (
      !fact?.source.trim() ||
      fact.actual === undefined ||
      fact.unavailable ||
      check.confirmsEvidence
    )
      return checkResult(check, fact) ?? []
    return []
  })
  if (missing.length) {
    return {
      ...attempt,
      status: '미실시',
      reason: missing.join(' · '),
    }
  }
  const differences = checks.flatMap(
    ([id, check]) => checkResult(check, ownFact(observations, id)) ?? [],
  )
  if (differences.length) return { ...attempt, status: '실패', reason: differences.join(' · ') }
  return { ...attempt, status: '성공', reason: '필수 관찰 결과 일치' }
}

/** 준비를 통과한 케이스만 실행하며 런타임 오류는 근거 확인 불가로 기록한다. */
export async function executeCase(
  run: Run,
  row: PlanRow,
  execute: () => Promise<Facts>,
  now: () => string = () => new Date().toISOString(),
): Promise<Attempt> {
  const prepared = recordCase(run, row, {}, now())
  const timingChanged = !onOperatingDate(run, row.date, prepared.checkedAt)
  if (row.blockers.length || timingChanged || !row.requirements) return prepared
  try {
    return recordCase(run, row, await execute(), now())
  } catch {
    const missing = Object.fromEntries(
      Object.keys(row.requirements.evidence).map((key) => [
        key,
        { actual: null, source: '', unavailable: '실행 오류로 확인하지 못했습니다.' },
      ]),
    )
    return recordCase(run, row, missing, now())
  }
}

export function buildReport(cases: Case[], attempts: Attempt[], versions: Record<Scope, string>) {
  const grouped = new Map<string, Attempt[]>()
  const seen = new Map<string, string>()
  const keys = new Set(cases.map(caseKey))
  for (const attempt of attempts) {
    const key = caseKey(attempt)
    if (!keys.has(key)) throw new Error(`기준 목록에 없는 케이스 ${key}`)
    const identity = JSON.stringify([
      key,
      attempt.scope,
      attempt.version,
      attempt.startedAt,
      attempt.checkedAt,
    ])
    const serialized = JSON.stringify(attempt)
    const previous = seen.get(identity)
    if (previous === serialized) continue
    if (previous) throw new Error(`동일 시도의 결과가 충돌합니다. ${key}`)
    seen.set(identity, serialized)
    const group = grouped.get(key) ?? []
    group.push(attempt)
    grouped.set(key, group)
  }
  const rows = cases.map((entry) => {
    const history = (grouped.get(caseKey(entry)) ?? []).sort(
      (a, b) => b.checkedAt.localeCompare(a.checkedAt) || b.startedAt.localeCompare(a.startedAt),
    )
    const archivedOperating = entry.archive && {
      scope: 'operating' as const,
      version: entry.archive.version,
      checkedAt: entry.archive.recordedAt,
      status: '성공' as const,
      reason: entry.archive.version
        ? '원본 엑셀의 운영 성공 및 근거 보존 · 시각은 원본 집계 기준'
        : '원본 엑셀의 운영 성공 보존 · 실제 동작 당시 배포 버전 미확인',

      observations: { original: { actual: entry.archive.actual, source: entry.archive.source } },
      preparation: {},
    }
    const outcome = (scope: Scope) => {
      const matching = history.filter(
        (attempt) => attempt.scope === scope && attempt.version === versions[scope],
      )
      const match =
        matching.find(
          (attempt) =>
            attempt.policy?.resolved === false || Object.keys(attempt.observations).length,
        ) ?? matching[0]
      if (
        scope === 'operating' &&
        archivedOperating?.version &&
        versions.operating === archivedOperating.version &&
        (!match || (!match.policy && !Object.keys(match.observations).length))
      )
        return archivedOperating
      if (match) return match
      return {
        scope,
        version: versions[scope],
        checkedAt: null,
        status: '미실시' as const,
        reason: '해당 배포 버전의 확인 기록 없음',
        preparation: {},
        observations: {},
      }
    }
    return {
      ...entry,
      operating: outcome('operating'),
      isolated: outcome('isolated'),
      history,
      archivedOperating,
    }
  })
  const counts = (scope: Scope, batch = rows) => {
    const result = { 성공: 0, 실패: 0, 미실시: 0 }
    for (const row of batch) result[row[scope].status] += 1
    return result
  }
  const dates = new Map<string | null, typeof rows>()
  for (const row of rows) {
    const batch = dates.get(row.date) ?? []
    batch.push(row)
    dates.set(row.date, batch)
  }
  const byDate = [...dates].map(([date, batch]) => ({
    date,
    operating: counts('operating', batch),
    isolated: counts('isolated', batch),
  }))
  return { versions, rows, operating: counts('operating'), isolated: counts('isolated'), byDate }
}
