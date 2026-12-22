import assert from 'node:assert/strict'
import type { D1Database } from '@cloudflare/workers-types'

const tables = [
  'members',
  'membership_periods',
  'membership_purchases',
  'membership_schedules',
  'membership_schedule_changes',
  'membership_period_changes',
  'membership_session_ends',
  'membership_pauses',
  'membership_refunds',
  'payments',
  'payment_date_corrections',
  'membership_compensation_origins',
  'membership_compensation_corrections',
  'attendances',
  'audit_logs',
  'idempotency_requests',
] as const

type Scope = {
  memberId: string
  requester: { adminId: string } | { deviceId: string }
}

const indirectMember: Partial<Record<(typeof tables)[number], string>> = {
  members: 'id=?',
  payment_date_corrections: 'payment_id IN (SELECT id FROM payments WHERE member_id=?)',
  membership_schedule_changes:
    'schedule_id IN (SELECT id FROM membership_schedules WHERE member_id=?)',
  membership_compensation_origins:
    'change_id IN (SELECT id FROM membership_period_changes WHERE member_id=?)',
}

export async function readBusinessState(database: D1Database, scope?: Scope) {
  const statements = tables.map((table) => {
    if (!scope) return database.prepare(`SELECT * FROM ${table} ORDER BY rowid`)
    if (table === 'idempotency_requests') {
      const requester = scope.requester
      if ('adminId' in requester) {
        return database
          .prepare('SELECT * FROM idempotency_requests WHERE requester_admin_id=? ORDER BY rowid')
          .bind(requester.adminId)
      }
      return database
        .prepare(
          'SELECT * FROM idempotency_requests WHERE requester_kiosk_device_id=? ORDER BY rowid',
        )
        .bind(requester.deviceId)
    }
    const condition = indirectMember[table] ?? 'member_id=?'
    return database
      .prepare(`SELECT * FROM ${table} WHERE ${condition} ORDER BY rowid`)
      .bind(scope.memberId)
  })
  const state = await database.batch(statements)
  return state.map((result) => {
    assert(result.success)
    return result.results
  })
}

export async function expectUnchanged<T>(
  database: D1Database,
  label: string,
  operation: () => Promise<T>,
  scope?: Scope,
) {
  const before = await readBusinessState(database, scope)
  const result = await operation()
  const after = await readBusinessState(database, scope)
  for (const [index, rows] of before.entries()) {
    assert.deepEqual(after[index], rows, label + ' ' + tables[index])
  }
  return result
}
