import { createHash } from 'node:crypto'
import type { D1Database } from '@cloudflare/workers-types'

type Row = Record<string, unknown>
const DOJO = 'rouge-gwangju'
const tables = [
  'members',
  'membership_products',
  'membership_periods',
  'membership_purchases',
  'payments',
  'membership_period_changes',
  'attendances',
] as const
type Table = (typeof tables)[number]
type Entry = { id: string; rowHash: string }
export type CleanupInventory = {
  snapshotHash: string
  rows: Record<Table, Entry[]>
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
  if (depth >= 64) return true
  if (typeof value === 'string') {
    if (value.includes(id)) return true
    try {
      return containsId(JSON.parse(value), id, depth + 1)
    } catch {
      return false
    }
  }
  if (Array.isArray(value)) return value.some((item) => containsId(item, id, depth + 1))
  if (value && typeof value === 'object')
    return Object.entries(value).some(
      ([key, item]) => key.includes(id) || containsId(item, id, depth + 1),
    )
  return false
}

/** 합성 정리 전에 대상과 보호 참조를 읽기 전용으로 확인한다. */
export async function observeCleanupInventory(
  db: D1Database,
  requested: Record<Table, string[]>,
  expectedSchemaHash: string,
): Promise<{ inventory: CleanupInventory; safe: boolean } | null> {
  const ids = tables.flatMap((table) => requested[table])
  if (
    !requested.members.length ||
    !requested.membership_products.length ||
    ids.some(
      (id) => typeof id !== 'string' || !/^[A-Za-z0-9_-]{8,100}$/.test(id) || !/[A-Za-z]/.test(id),
    ) ||
    new Set(ids).size !== ids.length
  )
    return null
  const session = db.withSession('first-primary')
  const schemaSql =
    "SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' AND name NOT GLOB '_cf_*' ORDER BY type,name"
  const initial = await session.prepare(schemaSql).all<Row>()
  if (!/^[a-f0-9]{64}$/.test(expectedSchemaHash) || hash(initial.results) !== expectedSchemaHash)
    return null
  const names = initial.results.filter((row) => row.type === 'table').map((row) => row.name)
  if (names.some((name) => typeof name !== 'string' || !/^[a-z_][a-z0-9_]*$/.test(name)))
    return null
  const required = [
    'd1_migrations',
    'dojos',
    'audit_logs',
    'idempotency_requests',
    'kiosk_devices',
    'kiosk_selection_tokens',
    'gwangju_import_runs',
    'gwangju_import_contracts',
    ...tables,
  ]
  if (required.some((name) => !names.includes(name))) return null
  const result = await session.batch<Row>([
    session.prepare(schemaSql),
    session.prepare('PRAGMA foreign_key_check'),
    ...names.map((name) => session.prepare(`SELECT * FROM "${name}"`)),
  ])
  if (
    result.some((item) => !item.success) ||
    JSON.stringify(initial.results) !== JSON.stringify(result[0].results) ||
    result[1].results.length
  )
    return null
  const all = new Map<string, Row[]>()
  names.forEach((name, index) => {
    if (typeof name === 'string') all.set(name, result[index + 2].results)
  })
  if (
    [...all.values()].some((rows) =>
      rows.some((row) =>
        Object.values(row).some(
          (v) => v !== null && typeof v !== 'string' && typeof v !== 'number',
        ),
      ),
    )
  )
    return null
  if (
    !all.get('dojos')?.some((row) => row.id === DOJO && row.slug === 'gwangju') ||
    !all.get('d1_migrations')?.some((row) => row.name === '0016_import_purchase_date.sql')
  )
    return null
  const selected = new Map<Table, Row[]>()
  const rows: CleanupInventory['rows'] = {
    members: [],
    membership_products: [],
    membership_periods: [],
    membership_purchases: [],
    payments: [],
    membership_period_changes: [],
    attendances: [],
  }
  for (const table of tables) {
    const matches = (all.get(table) ?? []).filter((row) =>
      requested[table].includes(String(row.id)),
    )
    if (matches.length !== requested[table].length || matches.some((row) => row.dojo_id !== DOJO))
      return null
    selected.set(table, matches)
    rows[table] = matches
      .map((row) => ({ id: String(row.id), rowHash: hash(canonical(row)) }))
      .sort((a, b) => a.id.localeCompare(b.id))
  }
  const has = (table: Table, id: unknown) => typeof id === 'string' && requested[table].includes(id)
  let safe = true
  for (const table of ['members', 'membership_products'] as const) {
    if ((all.get(table) ?? []).some((row) => row.dojo_id === DOJO && !has(table, row.id)))
      safe = false
  }
  for (const row of selected.get('members') ?? []) {
    if (row.current_period_id !== null && !has('membership_periods', row.current_period_id))
      safe = false
  }
  for (const row of selected.get('membership_periods') ?? []) {
    if (!has('members', row.member_id)) safe = false
  }
  for (const row of selected.get('membership_purchases') ?? []) {
    const period = (selected.get('membership_periods') ?? []).find(
      (item) => item.id === row.period_id,
    )
    if (
      !period ||
      period.member_id !== row.member_id ||
      !has('members', row.member_id) ||
      !has('membership_products', row.product_id)
    )
      safe = false
  }
  for (const table of ['payments', 'membership_period_changes'] as const) {
    for (const row of selected.get(table) ?? []) {
      const purchase = (selected.get('membership_purchases') ?? []).find(
        (item) => item.id === row.purchase_id,
      )
      if (
        !purchase ||
        purchase.member_id !== row.member_id ||
        purchase.period_id !== row.period_id ||
        !has('members', row.member_id) ||
        !has('membership_periods', row.period_id)
      )
        safe = false
      if (
        table === 'membership_period_changes' &&
        (!['registration', 'extension'].includes(String(row.kind)) ||
          row.pause_id !== null ||
          row.refund_id !== null)
      )
        safe = false
    }
  }
  for (const row of selected.get('attendances') ?? []) {
    const period = (selected.get('membership_periods') ?? []).find(
      (item) => item.id === row.contract_period_id,
    )
    if (
      !has('members', row.member_id) ||
      (row.contract_period_id !== null && (!period || period.member_id !== row.member_id)) ||
      (row.contract_product_id !== null && !has('membership_products', row.contract_product_id))
    )
      safe = false
  }
  const allowedColumns: Record<Table, string[]> = {
    members: ['id', 'current_period_id'],
    membership_products: ['id'],
    membership_periods: ['id', 'member_id'],
    membership_purchases: ['id', 'member_id', 'period_id', 'product_id'],
    payments: ['id', 'member_id', 'period_id', 'purchase_id'],
    membership_period_changes: ['id', 'member_id', 'period_id', 'purchase_id'],
    attendances: ['id', 'member_id', 'contract_period_id', 'contract_product_id'],
  }
  for (const [table, tableRows] of all) {
    for (const row of tableRows) {
      const selectedTable = tables.find((name) => name === table)
      const isSelected = selectedTable && has(selectedTable, row.id)
      for (const [column, value] of Object.entries(row)) {
        for (const id of ids) {
          if (!containsId(value, id)) continue
          if (
            isSelected &&
            selectedTable &&
            allowedColumns[selectedTable].includes(column) &&
            value === id
          )
            continue
          safe = false
        }
      }
    }
  }
  return {
    inventory: {
      snapshotHash: hash({
        schema: result[0].results,
        tables: [...all].map(([name, data]) => ({ name, rows: data.map(canonical).sort() })),
      }),
      rows,
    },
    safe,
  }
}

/** 별도로 승인한 목록과 현재 행·스키마가 모두 일치하는지 정리 직전에 확인한다. */
export async function compareCleanupInventory(
  db: D1Database,
  approved: CleanupInventory,
  expectedSchemaHash: string,
): Promise<boolean> {
  if (
    !approved ||
    !/^[a-f0-9]{64}$/.test(approved.snapshotHash) ||
    !approved.rows ||
    tables.some(
      (table) =>
        !Array.isArray(approved.rows[table]) ||
        approved.rows[table].some(
          (entry) =>
            !entry || typeof entry.id !== 'string' || !/^[a-f0-9]{64}$/.test(entry.rowHash),
        ),
    )
  )
    return false
  const requested = Object.fromEntries(
    tables.map((table) => [table, approved.rows[table].map((entry) => entry.id)]),
  ) as Record<Table, string[]>
  const actual = await observeCleanupInventory(db, requested, expectedSchemaHash)
  if (!actual?.safe || actual.inventory.snapshotHash !== approved.snapshotHash) return false
  return tables.every(
    (table) =>
      JSON.stringify(actual.inventory.rows[table]) ===
      JSON.stringify([...approved.rows[table]].sort((a, b) => a.id.localeCompare(b.id))),
  )
}
