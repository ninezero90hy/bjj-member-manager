import { readdir, readFile } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { BUSINESS_TABLES } from './fixtures.ts'
import { CAPACITY_BRANCHES, remoteCapacitySql } from './remote-capacity.ts'

describe('remote fictional capacity fixture', () => {
  it('fills four branches while preserving every original row and two history pages', async () => {
    const migrationDirectory = new URL('../../migrations/', import.meta.url)
    const migrationNames = (await readdir(migrationDirectory))
      .filter((name) => name.endsWith('.sql'))
      .sort()
    const schemaSql = (
      await Promise.all(
        migrationNames.map((name) => readFile(new URL(name, migrationDirectory), 'utf8')),
      )
    ).join('\n')
    const [originalFixtureSql, capacityFixtureSql] = await Promise.all([
      readFile(new URL('../../fixtures/database/development.sql', import.meta.url), 'utf8'),
      remoteCapacitySql(),
    ])
    const original = new DatabaseSync(':memory:')
    const capacity = new DatabaseSync(':memory:')
    try {
      original.exec('PRAGMA foreign_keys = ON')
      capacity.exec('PRAGMA foreign_keys = ON')
      original.exec(`BEGIN;\n${schemaSql}\n${originalFixtureSql}\nCOMMIT;`)
      capacity.exec(`BEGIN;\n${schemaSql}\n${capacityFixtureSql}\nCOMMIT;`)

      expect(capacity.prepare('PRAGMA foreign_key_check').all()).toEqual([])
      expect(
        capacity
          .prepare(
            'SELECT dojo_id, count(*) AS members FROM members GROUP BY dojo_id ORDER BY dojo_id',
          )
          .all(),
      ).toEqual([
        { dojo_id: '10thplanet-seongnam', members: 100 },
        { dojo_id: 'capacity-fourth', members: 100 },
        { dojo_id: 'rouge-gwangju', members: 100 },
        { dojo_id: 'rouge-suwon', members: 100 },
      ])
      const counts: { table: string; expected: number }[] = [
        { table: 'members', expected: 400 },
        { table: 'membership_periods', expected: 401 },
        { table: 'membership_purchases', expected: 494 },
        { table: 'payments', expected: 494 },
      ]
      for (const { table, expected } of counts) {
        expect(capacity.prepare(`SELECT count(*) AS count FROM ${table}`).get()).toEqual({
          count: expected,
        })
      }

      expect(BUSINESS_TABLES).toHaveLength(18)
      for (const table of BUSINESS_TABLES) {
        const originalRows = original.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()
        const capacityRows = new Set(
          capacity
            .prepare(`SELECT * FROM ${table} ORDER BY rowid`)
            .all()
            .map((row) => JSON.stringify(row)),
        )
        for (const row of originalRows) {
          expect(
            capacityRows.has(JSON.stringify(row)),
            `${table}: 기존 가상 행이 변경됐습니다.`,
          ).toBe(true)
        }
      }

      const historyTables = [
        { table: 'membership_purchases', orderColumn: 'purchased_at' },
        { table: 'payments', orderColumn: 'paid_at' },
      ]
      for (const branch of CAPACITY_BRANCHES) {
        const memberId = `${branch.memberPrefix}-001`
        expect(
          capacity
            .prepare('SELECT id FROM members WHERE dojo_id = ? AND phone_last4 = ? ORDER BY id')
            .all(branch.id, '5001'),
        ).toEqual([{ id: memberId }])
        for (const { table, orderColumn } of historyTables) {
          const historyPage = capacity.prepare(
            `SELECT id FROM ${table} WHERE dojo_id = ? AND member_id = ?
             ORDER BY ${orderColumn} DESC, id DESC LIMIT ? OFFSET ?`,
          )
          const firstPage = historyPage.all(branch.id, memberId, 20, 0)
          const secondPage = historyPage.all(branch.id, memberId, 20, 20)
          expect(firstPage, `${memberId}: ${table} 첫 페이지`).toHaveLength(20)
          expect(secondPage, `${memberId}: ${table} 둘째 페이지`).toHaveLength(4)
          expect(new Set([...firstPage, ...secondPage].map((row) => row.id)).size).toBe(24)
          expect(
            capacity
              .prepare(`SELECT count(*) AS count FROM ${table} WHERE dojo_id = ? AND member_id = ?`)
              .get(branch.id, memberId),
          ).toEqual({ count: 24 })
        }
      }
    } finally {
      capacity.close()
      original.close()
    }
  })
})
