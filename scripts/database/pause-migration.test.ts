import { readFile } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { expect, it } from 'vitest'
/** 기존 행과 관계를 유지하면서 순서를 알 수 없는 과거 구매 표식을 추정하지 않는지 검사한다. */
it('휴회 구매 표식 마이그레이션은 기존 원문·관계를 보존하고 NULL로 남긴다', async () => {
  const sources = await Promise.all(
    [
      '../../migrations/0001_initial_schema.sql',
      '../../migrations/0002_admin_auth.sql',
      '../../migrations/0003_product_management.sql',
      '../../fixtures/database/legacy-money.sql',
      '../../migrations/0004_membership_pause_purchase_marker.sql',
    ].map((path) => readFile(new URL(path, import.meta.url), 'utf8')),
  )
  const database = new DatabaseSync(':memory:')
  try {
    database.exec('PRAGMA foreign_keys=ON')
    for (const sql of sources.slice(0, 4)) database.exec(sql)
    const originals = database.prepare('SELECT * FROM membership_pauses ORDER BY id').all()
    expect(originals.length).toBeGreaterThan(0)
    database.exec(sources[4]!)
    const migrated = database.prepare('SELECT * FROM membership_pauses ORDER BY id').all()
    expect(
      migrated.map((row) => {
        const { registered_purchase_count, ...original } = row
        expect(registered_purchase_count).toBeNull()
        return original
      }),
    ).toEqual(originals)
    expect(database.prepare('PRAGMA foreign_key_check').all()).toEqual([])
    expect(() =>
      database
        .prepare('UPDATE membership_pauses SET registered_purchase_count=-1 WHERE id=?')
        .run(originals[0]!.id),
    ).toThrow()
    expect(
      database
        .prepare(
          'SELECT count(*) AS total FROM membership_pauses WHERE registered_purchase_count IS NOT NULL',
        )
        .get(),
    ).toEqual({ total: 0 })
  } finally {
    database.close()
  }
})
