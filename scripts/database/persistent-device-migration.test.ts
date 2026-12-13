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
    insert.run('expired', 'hash-expired', expiredAt, null)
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
    // SQLite가 확정한 활성화 시각과 만료 시각이 정확히 같도록 설정한다.
    database.exec(`CREATE TRIGGER seed_equal_expiry
      BEFORE INSERT ON kiosk_credential_activation
      BEGIN
        INSERT INTO kiosk_devices (id, credential_hash, credential_expires_at, version)
        VALUES ('boundary', 'hash-boundary', NEW.activated_at, 7);
      END`)
    database.prepare('INSERT INTO kiosk_credential_activation(id) VALUES (1)').run()
    expect(
      database.prepare('SELECT id FROM kiosk_devices WHERE credential_no_expiry=1').all(),
    ).toEqual([{ id: 'valid' }])
    database.exec('DROP TRIGGER seed_equal_expiry')
    expect(
      database
        .prepare(
          `SELECT d.credential_expires_at = a.activated_at AS expiry_at_activation, d.credential_no_expiry, d.version
         FROM kiosk_devices d CROSS JOIN kiosk_credential_activation a WHERE d.id='boundary'`,
        )
        .get(),
    ).toEqual({
      expiry_at_activation: 1,
      credential_no_expiry: 0,
      version: 7,
    })
    expect(() =>
      database.prepare('INSERT INTO kiosk_credential_activation(id) VALUES (1)').run(),
    ).toThrow()
    expect(
      database
        .prepare(
          'SELECT credential_hash, credential_expires_at, version FROM kiosk_devices WHERE id=?',
        )
        .get('valid'),
    ).toEqual({ credential_hash: 'hash-valid', credential_expires_at: validUntil, version: 1 })
  } finally {
    database.close()
  }
})
