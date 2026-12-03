import { readFile } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { expect, it } from 'vitest'

it('명시적 활성화는 기준 시각에 유효한 미해제 자격만 한 번 이관한다', async () => {
  const database = new DatabaseSync(':memory:')
  try {
    database.exec(`CREATE TABLE kiosk_devices (
      id TEXT PRIMARY KEY, credential_hash TEXT NOT NULL, credential_expires_at TEXT,
      revoked_at TEXT, version INTEGER NOT NULL
    )`)
    const insert = database.prepare('INSERT INTO kiosk_devices VALUES (?, ?, ?, ?, 1)')
    const validUntil = new Date(Date.now() + 60_000).toISOString()
    const expiredAt = new Date(Date.now() - 1_000).toISOString()
    insert.run('valid', 'hash-valid', validUntil, null)
    insert.run('boundary', 'hash-boundary', expiredAt, null)
    insert.run('unissued', 'random-hash', null, null)
    insert.run('revoked', 'hash-revoked', validUntil, expiredAt)
    database.exec(
      await readFile(
        new URL('../../migrations/0011_kiosk_persistent_credentials.sql', import.meta.url),
        'utf8',
      ),
    )
    expect(
      database
        .prepare('SELECT count(*) AS count FROM kiosk_devices WHERE credential_no_expiry=1')
        .get()?.count,
    ).toBe(0)
    expect(() =>
      database
        .prepare('INSERT INTO kiosk_credential_activation VALUES (1, ?)')
        .run(new Date(Date.now() - 2_000).toISOString()),
    ).toThrow()
    database.prepare('INSERT INTO kiosk_credential_activation(id) VALUES (1)').run()
    expect(
      database.prepare('SELECT id FROM kiosk_devices WHERE credential_no_expiry=1').all(),
    ).toEqual([{ id: 'valid' }])
    expect(() =>
      database.prepare('INSERT INTO kiosk_credential_activation(id) VALUES (1)').run(),
    ).toThrow()
    expect(
      database
        .prepare('SELECT credential_hash, credential_expires_at FROM kiosk_devices WHERE id=?')
        .get('valid'),
    ).toEqual({ credential_hash: 'hash-valid', credential_expires_at: validUntil })
  } finally {
    database.close()
  }
})
