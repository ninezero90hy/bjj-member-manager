import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { seedDatabaseFixtures } from './database/fixtures.ts'
import { verifyLegacyMoneyBackup } from './database/legacy-backup.ts'
import {
  prepareBackupBusiness,
  readBackupBusinessViews,
  verifyRestoredBusiness,
} from './database/backup-business.ts'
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
      const business = await prepareBackupBusiness(database)
      await verifyDatabaseIntegrity(database)
      return {
        snapshot: await readDatabaseSnapshot(database),
        business,
        views: await readBackupBusinessViews(database, business.actor),
      }
    })
    const sqlPath = join(rehearsalRoot, 'protected-backup', 'snapshot.sql')
    const digest = await exportLocalBackup(source, sqlPath)
    assert.deepEqual(await withLocalBackupDatabase(source, readDatabaseSnapshot), before.snapshot)
    await restoreLocalBackup(source, restored, sqlPath, digest)
    const after = await withLocalBackupDatabase(restored, async (database) => {
      await verifyDatabaseIntegrity(database)
      return readDatabaseSnapshot(database)
    })
    assert.deepEqual(after, before.snapshot, '복원 DB의 전체 스키마 또는 행이 원본과 다릅니다.')
    await runLocalBackupCommand(restored, ['migrations', 'apply', 'DB'])
    assert.deepEqual(await withLocalBackupDatabase(restored, readDatabaseSnapshot), before.snapshot)
    await assert.rejects(() => restoreLocalBackup(source, source, sqlPath, digest), /원본 DB/)
    await assert.rejects(() => restoreLocalBackup(source, restored, sqlPath, digest), /빈 격리 DB/)
    const damaged = await createLocalBackupTarget(join(rehearsalRoot, 'damaged'))
    const brokenPath = join(rehearsalRoot, 'protected-backup', 'broken.sql')
    const brokenSql = `${await readFile(sqlPath, 'utf8')}\nTHIS IS INTENTIONALLY INVALID SQL;`
    await writeFile(brokenPath, brokenSql, { mode: 0o600, flag: 'wx' })
    await assert.rejects(() => restoreLocalBackup(source, damaged, brokenPath, digest), /SHA-256/)
    assert.equal((await withLocalBackupDatabase(damaged, readDatabaseSnapshot)).schema.length, 0)
    const brokenDigest = {
      bytes: Buffer.byteLength(brokenSql),
      sha256: createHash('sha256').update(brokenSql).digest('hex'),
    }
    await assert.rejects(
      () => restoreLocalBackup(source, damaged, brokenPath, brokenDigest),
      /명령이 실패/,
    )
    await rm(damaged.directory, { recursive: true, force: true })
    assert.deepEqual(await withLocalBackupDatabase(source, readDatabaseSnapshot), before.snapshot)
    const retried = await createLocalBackupTarget(join(rehearsalRoot, 'retried'))
    await restoreLocalBackup(source, retried, sqlPath, digest)
    assert.deepEqual(await withLocalBackupDatabase(retried, readDatabaseSnapshot), before.snapshot)
    await withLocalBackupDatabase(restored, async (database) => {
      assert.equal(await readBackupBusinessViews(database, before.business.actor), before.views)
      await verifyRestoredBusiness(database, before.business)
      await verifyDatabaseIntegrity(database)
    })
    console.log(
      '복원 업무 검증: 모든 회원 조회·이력/지점 홈 동일, 환불 전 출석·휴회/보상 감사·출석 멱등·환불 제한·현재 권한 거절, 실패 대상 폐기/새 DB 재복원 통과.',
    )
    console.log(
      `격리 로컬 SQL 복원: ${after.tables.length}개 테이블·전체 행·스키마·FK·마이그레이션 동일. 원격 실행 없음.`,
    )
    await verifyLegacyMoneyBackup(rehearsalRoot)
  } finally {
    await rm(rehearsalRoot, { recursive: true, force: true })
  }
}
await verifyBackupRecovery()
