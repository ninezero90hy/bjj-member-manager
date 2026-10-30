import { readFile } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { expect, it } from 'vitest'
it('조회 마이그레이션은 기존 업무 행·관계를 보존하고 이전 선택 토큰을 다시 활성화하지 않는다', async () => {
  const names = [
    '0001_initial_schema',
    '0002_admin_auth',
    '0003_product_management',
    '0004_membership_pause_purchase_marker',
    '0005_kiosk_device_credentials',
    '0006_kiosk_request_limits',
    '0007_kiosk_selection_tokens',
    '0008_kiosk_selection_member_version',
  ]
  const sources = await Promise.all(
    names.map((name) => readFile(new URL(`../../migrations/${name}.sql`, import.meta.url), 'utf8')),
  )
  const fixture = await readFile(
    new URL('../../fixtures/database/legacy-money.sql', import.meta.url),
    'utf8',
  )
  const database = new DatabaseSync(':memory:')
  try {
    database.exec('PRAGMA foreign_keys=ON')
    for (const source of sources.slice(0, 5)) database.exec(source)
    database.exec(fixture)
    const original = database.prepare('SELECT * FROM members ORDER BY id').all()
    for (const source of sources.slice(5, 7)) database.exec(source)
    database.exec(
      "INSERT INTO kiosk_selection_tokens(token_hash,device_id,dojo_id,device_version,lookup_id,member_id,expires_at) SELECT 'legacy-hash',d.id,d.dojo_id,1,'legacy-lookup',m.id,'2027-01-01T00:00:00.000Z' FROM kiosk_devices d JOIN members m ON m.dojo_id=d.dojo_id LIMIT 1",
    )
    expect(
      database.prepare('SELECT count(*) AS total FROM kiosk_selection_tokens').get()?.total,
    ).toBe(1)
    database.exec(sources[7]!)
    expect(
      database.prepare('SELECT member_version FROM kiosk_selection_tokens').get()?.member_version,
    ).toBe(0)
    expect(database.prepare('SELECT * FROM members ORDER BY id').all()).toEqual(original)
    expect(
      database
        .prepare(
          'SELECT token_hash FROM kiosk_selection_tokens t JOIN members m ON m.id=t.member_id WHERE t.member_version=m.version',
        )
        .all(),
    ).toEqual([])
    expect(database.prepare('PRAGMA foreign_key_check').all()).toEqual([])
  } finally {
    database.close()
  }
})
