import {
  array,
  catalog,
  facts,
  instant,
  nonemptyText,
  object,
  parseAttempt,
  parseRun,
  readJson,
  requirements,
  saveJson,
  scope,
} from './verification-307/input.ts'
import {
  buildReport,
  caseKey,
  prepareCase,
  recordCase,
  type Case,
  type Facts,
  type Requirements,
} from './verification-307/outcomes.ts'
import { t004Readiness } from './verification-307/weekly-preparation.ts'

const now = () => new Date().toISOString()

function caseInputs(cases: Case[], input: unknown) {
  const entries = object(input ?? {})
  const keys = new Set(cases.map(caseKey))
  const unknown = Object.keys(entries).find((key) => !keys.has(key))
  if (unknown) throw new Error(`기준 목록에 없는 케이스 ${unknown}`)
  return entries
}

function preparation(raw: unknown, entry: Case): { readiness: Facts; definition?: Requirements } {
  const item = object(raw ?? {})
  const readiness = facts(item.readiness ?? {})
  const definition = item.requirements === undefined ? undefined : requirements(item.requirements)
  if (entry.id !== 'T004' || entry.date !== '2026-12-25') return { readiness, definition }
  if (item.t004Snapshot === undefined) return { readiness: {}, definition }
  try {
    const snapshot = object(item.t004Snapshot)
    const source = nonemptyText(snapshot.source)
    return { readiness: t004Readiness(snapshot.data, source), definition }
  } catch {
    const unavailable = 'T004 D1 조회 근거 또는 조회 결과 확인 불가'
    return { readiness: { contract: { actual: null, source: '', unavailable } }, definition }
  }
}

async function prepare(paths: string[]) {
  const [catalogPath, requestPath, target] = paths
  const cases = catalog(await readJson(catalogPath))
  const request = object(await readJson(requestPath))
  const input = caseInputs(cases, request.cases)
  const selected =
    request.selected === undefined
      ? cases
      : array(request.selected).map((key) => {
          const entry = cases.find((item) => caseKey(item) === key)
          if (!entry) throw new Error(`기준 목록에 없는 선택 ${String(key)}`)
          return entry
        })
  if (new Set(selected.map(caseKey)).size !== selected.length)
    throw new Error('선택한 케이스가 중복됐습니다.')
  if (!selected.length) throw new Error('검증할 케이스를 선택해주세요.')
  const startedAt = now()
  const run = parseRun({ scope: scope(request.scope), version: request.version, startedAt })
  const rows = selected.map((entry) => {
    const { readiness, definition } = preparation(
      Object.hasOwn(input, caseKey(entry)) ? input[caseKey(entry)] : undefined,
      entry,
    )
    return prepareCase(run, entry, readiness, definition)
  })
  await saveJson(target, {
    ...run,
    rows: rows.map((row) => ({
      ...row,
      status: row.blockers.length ? '미실시' : '실행 가능',
      reason: row.blockers.join(' · '),
    })),
  })
  console.log(
    JSON.stringify({
      실행가능: rows.filter((row) => !row.blockers.length).length,
      미실시: rows.filter((row) => row.blockers.length > 0).length,
    }),
  )
}

async function readPlan(planPath: string) {
  const plan = object(await readJson(planPath))
  const run = parseRun(plan)
  const saved = array(plan.rows).map(object)
  const cases = catalog(saved)
  const rows = cases.map((entry, index) => {
    const row = saved[index]
    const definition = row.requirements === undefined ? undefined : requirements(row.requirements)
    return prepareCase(run, entry, facts(row.readiness), definition)
  })
  return { run, cases, rows }
}

async function record(paths: string[]) {
  const [planPath, evidencePath, output] = paths
  const { run, cases, rows } = await readPlan(planPath)
  const evidence = object(await readJson(evidencePath))
  if (scope(evidence.scope) !== run.scope || nonemptyText(evidence.version) !== run.version) {
    throw new Error(
      '검증 환경 또는 배포 버전이 준비 시점과 다릅니다. 현재 버전에서 준비부터 다시 확인하세요.',
    )
  }
  const observations = caseInputs(cases, evidence.cases)
  const recordedAt = now()
  const attempts = rows.map((row) => {
    const raw = Object.hasOwn(observations, caseKey(row)) ? observations[caseKey(row)] : {}
    const value = object(raw)
    const checkedAt = value.checkedAt === undefined ? recordedAt : instant(value.checkedAt)
    if (checkedAt < run.startedAt || checkedAt > recordedAt)
      throw new Error(`검증 확인 시각이 준비와 기록 사이에 있어야 합니다. ${caseKey(row)}`)
    const proof = Object.hasOwn(value, 'checkedAt') ? facts(value.facts) : facts(value)
    return recordCase(run, row, proof, checkedAt)
  })
  await saveJson(output, attempts)
}

async function report(paths: string[]) {
  const [catalogPath, operatingVersion, isolatedVersion, target, ...sources] = paths
  const cases = catalog(await readJson(catalogPath))
  const batches = await Promise.all(sources.map(readJson))
  const attempts = batches.flatMap((batch) => array(batch).map(parseAttempt))
  await saveJson(
    target,
    buildReport(cases, attempts, {
      operating: nonemptyText(operatingVersion),
      isolated: nonemptyText(isolatedVersion),
    }),
  )
}

async function main(action: string | undefined, paths: string[]) {
  if (action === 'prepare' && paths.length === 3) return prepare(paths)
  if (action === 'record' && paths.length === 3) return record(paths)
  if (action === 'report' && paths.length >= 4) return report(paths)
  throw new Error('사용법과 입력 형식은 docs/operational-verification-307.md를 확인하세요.')
}

const [action, ...paths] = process.argv.slice(2)
await main(action, paths)
