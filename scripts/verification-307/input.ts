import { readFile, writeFile } from 'node:fs/promises'
import {
  caseKey,
  prepareCase,
  recordCase,
  type Attempt,
  type Case,
  type Check,
  type Facts,
  type Policy,
  type Requirements,
  type Run,
  type Scope,
  type Status,
  type Value,
} from './outcomes.ts'

export function object(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw new Error('JSON 객체가 필요합니다.')
  return value as Record<string, unknown>
}

export function array(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new Error('JSON 배열이 필요합니다.')
  return value
}

export function nonemptyText(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error('빈 문자열을 사용할 수 없습니다.')
  return value.trim()
}

function valueOf(value: unknown): Value {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return value
  if (typeof value === 'number' && Number.isFinite(value)) return value
  throw new Error('확인 값은 문자열·숫자·참거짓·null이어야 합니다.')
}

function date(value: unknown) {
  if (value === null) return value
  const valueText = nonemptyText(value)
  const days = valueText.split('~')
  if (
    days.length > 2 ||
    (days.length === 2 && days[0] >= days[1]) ||
    days.some(
      (day) => !/^\d{4}-\d{2}-\d{2}$/.test(day) || new Date(day).toISOString().slice(0, 10) !== day,
    )
  )
    throw new Error(`잘못된 날짜 ${valueText}`)
  return valueText
}

export function instant(value: unknown) {
  const raw = nonemptyText(value)
  const t = new Date(raw).toISOString()
  if (t !== raw) throw new Error('검증 시각은 ISO UTC 형식이어야 합니다.')
  return t
}

export function scope(value: unknown): Scope {
  if (value === 'operating' || value === 'isolated') return value
  throw new Error('검증 환경은 operating 또는 isolated여야 합니다.')
}

function status(value: unknown): Status {
  if (value === '성공' || value === '실패' || value === '미실시') return value
  throw new Error('승인된 검증 판정이 필요합니다.')
}

export function facts(value: unknown): Facts {
  return Object.fromEntries(
    Object.entries(object(value)).map(([key, raw]) => {
      const item = object(raw)
      if (item.unavailable !== undefined) {
        return [
          key,
          {
            ...(item.actual === undefined ? {} : { actual: valueOf(item.actual) }),
            source:
              item.source === undefined || item.source === '' ? '' : nonemptyText(item.source),
            unavailable: nonemptyText(item.unavailable),
          },
        ]
      }
      return [key, { actual: valueOf(item.actual), source: nonemptyText(item.source) }]
    }),
  )
}

const asChecks = (value: unknown): Record<string, Check> =>
  Object.fromEntries(
    Object.entries(object(value)).map(([key, raw]) => {
      const item = object(raw)
      if (
        item.confirmsEvidence !== undefined &&
        (item.confirmsEvidence !== true || item.expected !== true)
      )
        throw new Error('필수 근거 확인은 참일 때 충족됩니다.')
      return [
        key,
        {
          label: nonemptyText(item.label),
          expected: valueOf(item.expected),
          confirmsEvidence: item.confirmsEvidence,
        },
      ]
    }),
  )

function policy(value: unknown): Policy | undefined {
  if (value === undefined) return undefined
  const raw = object(value)
  if (typeof raw.resolved !== 'boolean') throw new Error('정책 확정 여부가 필요합니다.')
  return {
    basis: nonemptyText(raw.basis),
    conflict: nonemptyText(raw.conflict),
    resolved: raw.resolved,
  }
}

export function requirements(value: unknown): Requirements {
  const raw = object(value)
  return {
    preparation: asChecks(raw.preparation),
    evidence: asChecks(raw.evidence),
    policy: policy(raw.policy),
  }
}

function parseArchive(value: unknown): Case['archive'] {
  if (value === undefined) return undefined
  const item = object(value)
  const version = item.version === undefined ? undefined : nonemptyText(item.version)
  if (version && !/^[a-f0-9]{7,40}$/.test(version)) throw new Error('원본 운영 버전 확인 필요')
  return {
    version,
    recordedAt: instant(item.recordedAt),
    actual: nonemptyText(item.actual),
    source: nonemptyText(item.source),
  }
}

export function catalog(value: unknown): Case[] {
  const cases = array(value).map((raw) => {
    const item = object(raw)
    return {
      id: nonemptyText(item.id),
      date: date(item.date),
      condition: nonemptyText(item.condition),
      expected: nonemptyText(item.expected),
      archive: parseArchive(item.archive),
    }
  })
  if (!cases.length || new Set(cases.map(caseKey)).size !== cases.length)
    throw new Error('케이스 목록이 비었거나 같은 케이스·날짜가 중복됐습니다.')
  return cases
}

export function parseRun(value: unknown): Run {
  const r = object(value)
  return {
    scope: scope(r.scope),
    version: nonemptyText(r.version),
    startedAt: instant(r.startedAt),
  }
}

export function parseAttempt(value: unknown): Attempt {
  const row = object(value)
  const run = parseRun(row)
  const checkedAt = instant(row.checkedAt)
  if (checkedAt < run.startedAt) throw new Error('검증 결과 확인 시각이 준비 시각보다 앞섭니다.')
  const definition = row.requirements === undefined ? undefined : requirements(row.requirements)
  const prepared = prepareCase(
    run,
    { id: nonemptyText(row.id), date: date(row.date), condition: '', expected: '' },
    facts(row.preparation),
    definition,
  )
  const result = recordCase(run, prepared, facts(row.observations), checkedAt)
  if (result.status !== status(row.status) || result.reason !== nonemptyText(row.reason)) {
    throw new Error(`기록된 판정과 확인 근거가 다릅니다. ${caseKey(result)}`)
  }
  return result
}

export async function readJson(path: string): Promise<unknown> {
  return JSON.parse(await readFile(path, 'utf8'))
}

export async function saveJson(path: string, data: unknown) {
  await writeFile(path, JSON.stringify(data, null, 2) + '\n', { flag: 'wx' })
}
