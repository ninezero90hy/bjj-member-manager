import { readFile } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { expect, it } from 'vitest'
import {
  LEGACY_PURCHASE_ID,
  LEGACY_PURCHASE_NOTES,
  MONEY_REMOVAL_MIGRATION,
  legacyMigrationSources,
  legacyMoneyStatements,
} from './legacy-money.ts'

/** 삭제 대상 JSON 키만 제외한 원문을 기대값으로 만든다. */
function withoutMoney(value: unknown): string | null {
  if (value === null) return null
  if (typeof value !== 'string') throw new Error('가상 JSON이 문자열이 아닙니다.')
  const parsed: unknown = JSON.parse(value)
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed))
    throw new Error('가상 JSON이 객체가 아닙니다.')
  return JSON.stringify(
    Object.fromEntries(
      Object.entries(parsed).filter(([key]) => !['priceKrw', 'price', 'amount'].includes(key)),
    ),
  )
}

/** 삭제 전후 허용된 금액 차이만 제외하고 결제 원문·관계·멱등 결과를 모두 대조한다. */
it('모든 지점의 구조화 금액만 삭제하고 결제 수단·다중 메모·이력·요청 영수증을 보존한다', async () => {
  const database = new DatabaseSync(':memory:')
  const rows = (table: string) => database.prepare(`SELECT * FROM ${table} ORDER BY id`).all()
  try {
    database.exec('PRAGMA foreign_keys=ON')
    for (const source of await legacyMigrationSources()) database.exec(source.sql)
    database.exec('BEGIN')
    for (const sql of await legacyMoneyStatements()) database.exec(sql)
    database.exec('COMMIT')
    const unchangedTables = [
      'dojos',
      'members',
      'membership_periods',
      'membership_pauses',
      'membership_period_changes',
      'attendances',
      'idempotency_requests',
    ]
    const unchanged = unchangedTables.map((table) => ({ table, rows: rows(table) }))
    const purchases = rows('membership_purchases')
    const products = rows('membership_products')
    const refunds = rows('membership_refunds')
    const payments = rows('payments')
    const audits = rows('audit_logs')
    expect(database.prepare('SELECT count(DISTINCT dojo_id) AS count FROM payments').get()).toEqual(
      { count: 3 },
    )
    expect(
      database.prepare('SELECT count(*) AS count FROM idempotency_requests').get()?.count,
    ).toBeGreaterThan(0)
    const readNotes = () =>
      database
        .prepare('SELECT notes FROM payments WHERE purchase_id=? ORDER BY paid_at,created_at,id')
        .all(LEGACY_PURCHASE_ID)
        .map((row) => row.notes)
    expect(readNotes()).toEqual(LEGACY_PURCHASE_NOTES)
    database.exec(
      await readFile(
        new URL(`../../migrations/${MONEY_REMOVAL_MIGRATION}`, import.meta.url),
        'utf8',
      ),
    )
    for (const { table, rows: originals } of unchanged) expect(rows(table)).toEqual(originals)
    expect(rows('membership_products')).toEqual(
      products.map(({ price_krw, ...row }) => {
        expect(price_krw).toBeTypeOf('number')
        return row
      }),
    )
    expect(rows('membership_refunds')).toEqual(
      refunds.map(({ amount_krw, ...row }) => {
        expect(amount_krw).toBeTypeOf('number')
        return row
      }),
    )
    expect(rows('payments')).toEqual(
      payments.map(({ amount_krw, ...row }) => {
        expect(amount_krw).toBeTypeOf('number')
        return row
      }),
    )
    expect(readNotes()).toEqual(LEGACY_PURCHASE_NOTES)
    expect(rows('membership_purchases')).toEqual(
      purchases.map(({ amount_krw, sales_terms_snapshot_json, ...row }) => {
        expect(amount_krw).toBeTypeOf('number')
        expect(JSON.parse(String(sales_terms_snapshot_json))).toHaveProperty('priceKrw', 765432)
        return { ...row, sales_terms_snapshot_json: withoutMoney(sales_terms_snapshot_json) }
      }),
    )
    expect(rows('audit_logs')).toEqual(
      audits.map(({ before_json, after_json, ...row }) => ({
        ...row,
        before_json: withoutMoney(before_json),
        after_json: withoutMoney(after_json),
      })),
    )
    expect(
      database
        .prepare(
          "SELECT json_extract(after_json,'$.paymentId') AS paymentId FROM audit_logs WHERE id=?",
        )
        .get(`legacy-purchase-${LEGACY_PURCHASE_ID}`)?.paymentId,
    ).toBe(`${LEGACY_PURCHASE_ID}-payment`)
    for (const table of [
      'membership_products',
      'membership_purchases',
      'payments',
      'membership_refunds',
    ]) {
      const columns = database
        .prepare(`PRAGMA table_info(${table})`)
        .all()
        .map((row) => row.name)
      expect(columns).not.toContain('price_krw')
      expect(columns).not.toContain('amount_krw')
    }
    expect(database.prepare('PRAGMA foreign_key_check').all()).toEqual([])
    expect(database.prepare('PRAGMA quick_check').all()).toEqual([{ quick_check: 'ok' }])
  } finally {
    database.close()
  }
})
