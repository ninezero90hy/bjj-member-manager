import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { seedDatabaseFixtures } from './database/fixtures.ts'
import {
  createLocalBackupTarget,
  exportLocalBackup,
  readDatabaseSnapshot,
  restoreLocalBackup,
  runLocalBackupCommand,
  verifyDatabaseIntegrity,
  withLocalBackupDatabase,
} from './database/local-backup.ts'

/** 실제 Wrangler 전체 SQL을 별도 로컬 D1에 복원하고 전체 스키마·행을 대조한다. */
async function verifyBackupRecovery() {
  const rehearsalRoot = await mkdtemp(join(tmpdir(), 'bjj-backup-rehearsal-'))
  try {
    const source = await createLocalBackupTarget(join(rehearsalRoot, 'source'))
    const restored = await createLocalBackupTarget(join(rehearsalRoot, 'restored'))
    await runLocalBackupCommand(source, ['migrations', 'apply', 'DB'])
    const before = await withLocalBackupDatabase(source, async (database) => {
      await seedDatabaseFixtures(database, 'test')
      await verifyDatabaseIntegrity(database)
      return readDatabaseSnapshot(database)
    })
    const sqlPath = join(rehearsalRoot, 'protected-backup', 'snapshot.sql')
    const digest = await exportLocalBackup(source, sqlPath)
    assert.deepEqual(await withLocalBackupDatabase(source, readDatabaseSnapshot), before)
    await restoreLocalBackup(source, restored, sqlPath, digest)
    const after = await withLocalBackupDatabase(restored, async (database) => {
      await verifyDatabaseIntegrity(database)
      return readDatabaseSnapshot(database)
    })
    assert.deepEqual(after, before, '복원 DB의 전체 스키마 또는 행이 원본과 다릅니다.')
    await runLocalBackupCommand(restored, ['migrations', 'apply', 'DB'])
    assert.deepEqual(await withLocalBackupDatabase(restored, readDatabaseSnapshot), before)
    console.log(
      `격리 로컬 SQL 복원: ${after.tables.length}개 테이블·전체 행·스키마·FK·마이그레이션 동일. 원격 실행 없음.`,
    )
  } finally {
    await rm(rehearsalRoot, { recursive: true, force: true })
  }
}
await verifyBackupRecovery()
