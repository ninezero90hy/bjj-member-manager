import { chmod, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { expect, it } from 'vitest'
import { prepareBackupSql, verifyBackupFile } from './local-backup.ts'

it('순환 참조 dump의 모든 스키마를 행보다 먼저 두고 트리거는 행 뒤에 보존한다', () => {
  const prepared = prepareBackupSql(
    "PRAGMA defer_foreign_keys=TRUE; CREATE TABLE a(id TEXT REFERENCES b); INSERT INTO a VALUES('x'); CREATE TABLE b(id TEXT PRIMARY KEY); INSERT INTO b VALUES('x'); CREATE TRIGGER audit AFTER INSERT ON a BEGIN SELECT 1; END;",
  )
  expect(prepared.indexOf('CREATE TABLE b')).toBeLessThan(prepared.indexOf('INSERT INTO a'))
  expect(prepared.indexOf('CREATE TRIGGER audit')).toBeGreaterThan(
    prepared.indexOf('INSERT INTO b'),
  )
  expect(prepared).toContain('PRAGMA defer_foreign_keys=ON;')
  expect(prepared).toContain("INSERT INTO a VALUES('x');")
  expect(() => prepareBackupSql('')).toThrow('테이블 스키마')
  expect(() => prepareBackupSql('DROP TABLE a;')).toThrow('지원하지 않는 dump')
  expect(() => prepareBackupSql('PRAGMA foreign_keys=OFF;')).toThrow('지원하지 않는 dump')
})

it('원문·해시는 보호하고 공개 권한·심볼릭 링크·빈 파일·동일 길이 변조를 거절한다', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'bjj-backup-file-test-'))
  try {
    const sqlPath = join(directory, 'backup.sql')
    const original = 'SELECT 1;'
    const expected = {
      bytes: Buffer.byteLength(original),
      sha256: createHash('sha256').update(original).digest('hex'),
    }
    await writeFile(sqlPath, original, { mode: 0o600 })
    await expect(verifyBackupFile(sqlPath, expected)).resolves.toBeUndefined()
    await chmod(sqlPath, 0o644)
    await expect(verifyBackupFile(sqlPath, expected)).rejects.toThrow('소유자 전용')
    await chmod(sqlPath, 0o600)
    const linkedPath = join(directory, 'linked.sql')
    await symlink(sqlPath, linkedPath)
    await expect(verifyBackupFile(linkedPath, expected)).rejects.toThrow('소유자 전용')
    await writeFile(sqlPath, 'SELECT 2;')
    expect((await readFile(sqlPath)).length).toBe(expected.bytes)
    await expect(verifyBackupFile(sqlPath, expected)).rejects.toThrow('SHA-256')
    await writeFile(sqlPath, '')
    await expect(verifyBackupFile(sqlPath, expected)).rejects.toThrow('SHA-256')
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
