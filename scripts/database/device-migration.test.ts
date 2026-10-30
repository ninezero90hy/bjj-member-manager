import { readFile } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { expect, it } from 'vitest'
/** 기존 기기·기기 출석 참조를 보존하고 과거 가상 자격 증명을 활성화하지 않는다. */
it('기기 인증 마이그레이션은 원문·관계와 해제 상태를 보존하며 미발급으로 둔다', async () => {
  const sources = await Promise.all(
    [
      '../../migrations/0001_initial_schema.sql',
      '../../migrations/0002_admin_auth.sql',
      '../../migrations/0003_product_management.sql',
      '../../fixtures/database/legacy-money.sql',
      '../../migrations/0004_membership_pause_purchase_marker.sql',
      '../../migrations/0005_kiosk_device_credentials.sql',
    ].map((path) => readFile(new URL(path, import.meta.url), 'utf8')),
  )
  const database = new DatabaseSync(':memory:')
  try {
    database.exec('PRAGMA foreign_keys=ON')
    for (const source of sources.slice(0, 5)) database.exec(source)
    const originals = database.prepare('SELECT * FROM kiosk_devices ORDER BY id').all()
    expect(originals.length).toBeGreaterThan(0)
    database.exec(sources[5]!)
    const saved = database.prepare('SELECT * FROM kiosk_devices ORDER BY id').all()
    expect(
      saved.map((row) => {
        const { version, credential_expires_at, ...original } = row
        expect(version).toBe(1)
        expect(credential_expires_at).toBeNull()
        return original
      }),
    ).toEqual(originals)
    expect(database.prepare('PRAGMA foreign_key_check').all()).toEqual([])
  } finally {
    database.close()
  }
})
