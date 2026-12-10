import { createHash } from 'node:crypto'
import type { D1Database } from '@cloudflare/workers-types'

const DOJO = 'rouge-gwangju'
type Row = Record<string, unknown>
type Target = { id: string; rowHash: string }
export type ApprovedInventory = {
  snapshotHash: string
  members: Target[]
  products: Target[]
}
export type PreflightResult = {
  matches: boolean
  reason:
    | 'match'
    | 'invalid_inventory'
    | 'snapshot_changed'
    | 'target_changed'
    | 'protected_reference'
    | 'invalid_database'
}

function hash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}
function canonical(row: Row): string {
  return JSON.stringify(
    Object.fromEntries(Object.entries(row).sort(([a], [b]) => a.localeCompare(b))),
  )
}
function containsId(value: unknown, id: string, depth = 0): boolean {
  if (typeof value !== 'string') return false
  if (value.includes(id)) return true
  if (depth >= 64) return true
  let parsed: unknown
  try {
    parsed = JSON.parse(value)
  } catch {
    return false
  }
  const visit = (item: unknown, level: number): boolean => {
    if (level >= 64) return true
    if (typeof item === 'string') return containsId(item, id, level + 1)
    if (Array.isArray(item)) return item.some((child) => visit(child, level + 1))
    if (item && typeof item === 'object')
      return Object.entries(item).some(
        ([key, nested]) => key.includes(id) || visit(nested, level + 1),
      )
    return false
  }
  try {
    return visit(parsed, depth + 1)
  } catch {
    return true
  }
}

/**
 * 오프라인 합성 D1용 읽기 전용 관찰. 결과 해시는 인가나 삭제 근거가 아니다.
 * 전체 schema/행과 FK 상태를 한 D1 batch에서 읽어 보호 자료와 참조 변화를 감지한다.
 */
export async function observeGwangjuInventory(
  database: D1Database,
  memberIds: string[],
  productIds: string[],
) {
  const ids = [...memberIds, ...productIds]
  if (
    !ids.length ||
    ids.some(
      (id) => typeof id !== 'string' || !/^[A-Za-z0-9_-]{8,100}$/.test(id) || !/[A-Za-z]/.test(id),
    ) ||
    new Set(ids).size !== ids.length
  )
    return null
  const session = database.withSession('first-primary')
  const schemaSql =
    "SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' AND name NOT GLOB '_cf_*' ORDER BY type,name"
  const initial = await session.prepare(schemaSql).all<Row>()
  const tableNames = initial.results
    .filter((entry) => entry.type === 'table')
    .map((entry) => entry.name)
  if (tableNames.some((name) => typeof name !== 'string' || !/^[a-z_][a-z0-9_]*$/.test(name)))
    return null
  const required = [
    'd1_migrations',
    'dojos',
    'members',
    'membership_products',
    'membership_periods',
    'membership_purchases',
    'payments',
    'membership_refunds',
    'membership_pauses',
    'membership_period_changes',
    'attendances',
    'audit_logs',
    'idempotency_requests',
    'kiosk_devices',
    'kiosk_selection_tokens',
    'gwangju_import_runs',
    'gwangju_import_contracts',
  ]
  if (required.some((name) => !tableNames.includes(name))) return null
  const statements = [
    session.prepare(schemaSql),
    session.prepare('PRAGMA foreign_key_check'),
    ...tableNames.map((name) => session.prepare(`SELECT * FROM "${name}"`)),
    // 배치 안에서 핵심 관계 열의 존재도 확인한다.
    session.prepare('SELECT id, dojo_id, current_period_id FROM members LIMIT 0'),
    session.prepare('SELECT id, dojo_id FROM membership_products LIMIT 0'),
    session.prepare('SELECT id, dojo_id, member_id FROM membership_periods LIMIT 0'),
    session.prepare(
      'SELECT id, dojo_id, member_id, period_id, product_id, purchase_date_unknown FROM membership_purchases LIMIT 0',
    ),
    session.prepare(
      'SELECT id, dojo_id, member_id, contract_period_id, contract_product_id, contract_receipt_json FROM attendances LIMIT 0',
    ),
    session.prepare(
      'SELECT id, dojo_id, member_id, target_type, target_id, before_json, after_json FROM audit_logs LIMIT 0',
    ),
    session.prepare('SELECT id, dojo_id, response_json FROM idempotency_requests LIMIT 0'),
  ]
  const results = await session.batch<Row>(statements)
  if (
    results.some((result) => !result.success) ||
    JSON.stringify(initial.results) !== JSON.stringify(results[0].results)
  )
    return null
  const tables = new Map<string, Row[]>()
  tableNames.forEach((name, index) => tables.set(name as string, results[index + 2].results))
  // 바이너리 등 해석하지 못하는 값이 있으면 부분 검사로 성공하지 않는다.
  if (
    [...tables.values()].some((rows) =>
      rows.some((row) =>
        Object.values(row).some(
          (value) => value !== null && typeof value !== 'string' && typeof value !== 'number',
        ),
      ),
    )
  )
    return null
  const dojo = tables.get('dojos')?.find((row) => row.id === DOJO && row.slug === 'gwangju')
  if (
    !dojo ||
    results[1].results.length ||
    !tables.get('d1_migrations')?.some((row) => row.name === '0016_import_purchase_date.sql')
  )
    return null
  const targets: ApprovedInventory = { snapshotHash: '', members: [], products: [] }
  for (const [table, wanted, output] of [
    ['members', memberIds, targets.members],
    ['membership_products', productIds, targets.products],
  ] as const) {
    for (const id of wanted) {
      const row = tables
        .get(table)
        ?.find((candidate) => candidate.id === id && candidate.dojo_id === DOJO)
      if (!row) return null
      output.push({ id, rowHash: hash(canonical(row)) })
    }
    output.sort((a, b) => a.id.localeCompare(b.id))
  }
  let references = 0
  for (const [table, rows] of tables) {
    for (const row of rows) {
      for (const [column, value] of Object.entries(row)) {
        for (const id of ids) {
          // 승인 대상 행의 기본키 자체만 허용한다. 모든 다른 참조는 보호 대상으로 취급한다.
          const isOwnPrimaryKey =
            column === 'id' &&
            value === id &&
            ((table === 'members' && memberIds.includes(id)) ||
              (table === 'membership_products' && productIds.includes(id)))
          if (!isOwnPrimaryKey && containsId(value, id)) references += 1
        }
      }
    }
  }
  targets.snapshotHash = hash({
    schema: results[0].results,
    tables: [...tables].map(([name, rows]) => ({ name, rows: rows.map(canonical).sort() })),
  })
  return { inventory: targets, hasProtectedReferences: references > 0 }
}

/** 외부에서 별도로 확인한 목록·전체 snapshot과 같아도 모든 참조가 분류될 때까지 지운다는 뜻이 아니다. */
export async function compareGwangjuInventory(
  database: D1Database,
  approved: ApprovedInventory,
): Promise<PreflightResult> {
  if (
    !approved ||
    !Array.isArray(approved.members) ||
    !Array.isArray(approved.products) ||
    approved.members.length + approved.products.length === 0 ||
    !/^[a-f0-9]{64}$/.test(approved.snapshotHash) ||
    [...approved.members, ...approved.products].some(
      (item) => !item || typeof item.id !== 'string' || !/^[a-f0-9]{64}$/.test(item.rowHash),
    )
  )
    return { matches: false, reason: 'invalid_inventory' }
  const actual = await observeGwangjuInventory(
    database,
    approved.members.map((item) => item.id),
    approved.products.map((item) => item.id),
  )
  if (!actual) return { matches: false, reason: 'invalid_database' }
  const normalized = (items: Target[]) => [...items].sort((a, b) => a.id.localeCompare(b.id))
  if (
    JSON.stringify(actual.inventory.members) !== JSON.stringify(normalized(approved.members)) ||
    JSON.stringify(actual.inventory.products) !== JSON.stringify(normalized(approved.products))
  )
    return { matches: false, reason: 'target_changed' }
  if (actual.hasProtectedReferences) return { matches: false, reason: 'protected_reference' }
  if (actual.inventory.snapshotHash !== approved.snapshotHash)
    return { matches: false, reason: 'snapshot_changed' }
  return { matches: true, reason: 'match' }
}
