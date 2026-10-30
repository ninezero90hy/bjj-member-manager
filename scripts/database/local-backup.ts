import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmod, lstat, mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { getPlatformProxy, unstable_splitSqlQuery } from 'wrangler'
import type { D1Database } from '@cloudflare/workers-types'

const PROJECT_ROOT = fileURLToPath(new URL('../../', import.meta.url))
const WRANGLER_ENTRY = join(PROJECT_ROOT, 'node_modules/wrangler/bin/wrangler.js')
const LOCAL_DATABASE_ID = '00000000-0000-0000-0000-000000000016'
const COMMAND_TIMEOUT_MS = 60_000
const DIRECTORY_MODE = 0o700
const FILE_MODE = 0o600
const runExecutable = promisify(execFile)
export interface LocalBackupTarget {
  directory: string
  configPath: string
}
export interface DatabaseSnapshot {
  schema: { type: string; name: string; tbl_name: string; sql: string | null }[]
  tables: { name: string; rows: number; sha256: string }[]
}
export interface BackupDigest {
  bytes: number
  sha256: string
}

/** 민감한 SQL 원문을 결과에 출력하지 않고 내용의 동일성을 해시로 비교한다. */
function digest(contents: string | Buffer): string {
  return createHash('sha256').update(contents).digest('hex')
}

/** 직접 만든 격리 디렉터리에 원격 연결이 없는 검증 전용 설정을 만든다. */
export async function createLocalBackupTarget(
  directory: string,
  migrationsDirectory = join(PROJECT_ROOT, 'migrations'),
): Promise<LocalBackupTarget> {
  await mkdir(directory, { mode: DIRECTORY_MODE })
  await chmod(directory, DIRECTORY_MODE)
  const configPath = join(directory, 'wrangler.json')
  await writeFile(
    configPath,
    JSON.stringify({
      name: 'backup-recovery-local-test',
      main: join(PROJECT_ROOT, 'workers/index.ts'),
      compatibility_date: '2026-10-04',
      vars: { APP_ENV: 'test', PREVIEW_ENABLED: 'true' },
      d1_databases: [
        {
          binding: 'DB',
          database_name: 'backup-recovery-local-test',
          database_id: LOCAL_DATABASE_ID,
          migrations_dir: migrationsDirectory,
          remote: false,
        },
      ],
    }),
    { mode: FILE_MODE, flag: 'wx' },
  )
  return { directory, configPath }
}

/** 모든 명령을 --local로 고정하고 실패 시에도 SQL·회원 값을 로그에 남기지 않는다. */
export async function runLocalBackupCommand(target: LocalBackupTarget, command: string[]) {
  try {
    await runExecutable(
      process.execPath,
      [WRANGLER_ENTRY, 'd1', ...command, '--config', target.configPath, '--local'],
      {
        cwd: target.directory,
        timeout: COMMAND_TIMEOUT_MS,
        env: { ...process.env, WRANGLER_SEND_METRICS: 'false' },
      },
    )
  } catch {
    throw new Error('격리 로컬 D1 명령이 실패했습니다. SQL 원문과 자격 증명은 출력하지 않습니다.')
  }
}

/** CLI와 같은 기본 v3 저장소를 열고 작업 후 DB를 닫는다. */
export async function withLocalBackupDatabase<T>(
  target: LocalBackupTarget,
  operation: (database: D1Database) => Promise<T>,
): Promise<T> {
  const platform = await getPlatformProxy<{ DB: D1Database }>({
    configPath: target.configPath,
    persist: { path: join(target.directory, '.wrangler/state/v3') },
    remoteBindings: false,
  })
  try {
    return await operation(platform.env.DB)
  } finally {
    await platform.dispose()
  }
}

/** 쓰기 중단 상태에서 시스템 내부 표를 제외한 스키마와 모든 열·행을 비교용으로 읽는다. */
export async function readDatabaseSnapshot(database: D1Database): Promise<DatabaseSnapshot> {
  const schema = await database
    .prepare(
      "SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE (name NOT GLOB 'sqlite_*' OR name = 'sqlite_sequence') AND name NOT GLOB '_cf_*' ORDER BY type,name",
    )
    .all<DatabaseSnapshot['schema'][number]>()
  const tables: DatabaseSnapshot['tables'] = []
  for (const entry of schema.results.filter((entry) => entry.type === 'table')) {
    if (!/^[a-z_][a-z0-9_]*$/u.test(entry.name)) throw new Error('지원하지 않는 테이블 이름입니다.')
    const rows = await database
      .prepare(`SELECT * FROM "${entry.name}"`)
      .all<Record<string, unknown>>()
    assert.equal(rows.success, true)
    const canonicalRows = rows.results
      .map((row) =>
        JSON.stringify(
          Object.fromEntries(
            Object.entries(row).sort(([left], [right]) => left.localeCompare(right)),
          ),
        ),
      )
      .sort()
    tables.push({
      name: entry.name,
      rows: rows.results.length,
      sha256: digest(JSON.stringify(canonicalRows)),
    })
  }
  return { schema: schema.results, tables }
}

/** 순환 참조가 있는 전체 dump를 스키마 → 행 → 트리거 순서로 가져오며 FK는 유지한다. */
export function prepareBackupSql(exportedSql: string): string {
  if (!exportedSql.trim()) throw new Error('테이블 스키마가 없는 dump입니다.')
  const definitions: string[] = []
  const inserts: string[] = []
  const triggers: string[] = []
  for (const statement of unstable_splitSqlQuery(exportedSql)) {
    const sql = statement.trim()
    if (/^PRAGMA defer_foreign_keys\s*=\s*(TRUE|ON|1)\s*;?$/iu.test(sql)) continue
    if (/^CREATE TRIGGER\b/iu.test(sql)) {
      triggers.push(sql)
      continue
    }
    if (/^CREATE (?:UNIQUE )?(?:TABLE|INDEX|VIEW)\b/iu.test(sql)) {
      definitions.push(sql)
      continue
    }
    if (/^INSERT INTO\b/iu.test(sql) || /^DELETE FROM sqlite_sequence\s*;?$/iu.test(sql)) {
      inserts.push(sql)
      continue
    }
    throw new Error('지원하지 않는 dump 구문입니다. SQL은 출력하지 않습니다.')
  }
  if (!definitions.some((sql) => /^CREATE TABLE\b/iu.test(sql)))
    throw new Error('테이블 스키마가 없는 dump입니다.')
  return ['PRAGMA defer_foreign_keys=ON', ...definitions, ...inserts, ...triggers]
    .map((sql) => `${sql.replace(/;$/u, '')};`)
    .join('\n')
}

/** 전체 SQL을 비공개 파일에 내보내고 성공한 파일의 길이와 SHA-256을 반환한다. */
export async function exportLocalBackup(
  target: LocalBackupTarget,
  outputPath: string,
): Promise<BackupDigest> {
  await mkdir(dirname(outputPath), { mode: DIRECTORY_MODE })
  await writeFile(outputPath, '', { mode: FILE_MODE, flag: 'wx' })
  await runLocalBackupCommand(target, ['export', 'DB', '--output', outputPath])
  await writeFile(outputPath, prepareBackupSql(await readFile(outputPath, 'utf8')), {
    mode: FILE_MODE,
  })
  const contents = await readFile(outputPath)
  if (contents.length === 0) throw new Error('빈 백업 파일입니다.')
  return { bytes: contents.length, sha256: digest(contents) }
}

/** 링크·공개 권한·내용 변경을 가져오기 전에 거절한다. 비교 해시도 별도로 보호한다. */
export async function verifyBackupFile(sqlPath: string, expected: BackupDigest) {
  const attributes = await lstat(sqlPath)
  if (!attributes.isFile() || (attributes.mode & 0o077) !== 0)
    throw new Error('백업 파일은 소유자 전용 일반 파일이어야 합니다.')
  const contents = await readFile(sqlPath)
  if (
    contents.length === 0 ||
    contents.length !== expected.bytes ||
    digest(contents) !== expected.sha256
  )
    throw new Error('백업 길이 또는 SHA-256이 다릅니다.')
}

/** 원본과 다른 빈 격리 DB에만 검증한 파일을 가져온다. 실패 대상은 재사용하지 않는다. */
export async function restoreLocalBackup(
  source: LocalBackupTarget,
  target: LocalBackupTarget,
  sqlPath: string,
  expected: BackupDigest,
) {
  if (source.directory === target.directory)
    throw new Error('원본 DB를 복원 대상으로 사용할 수 없습니다.')
  await verifyBackupFile(sqlPath, expected)
  const before = await withLocalBackupDatabase(target, readDatabaseSnapshot)
  if (before.schema.length !== 0) throw new Error('빈 격리 DB에만 복원할 수 있습니다.')
  await runLocalBackupCommand(target, ['execute', 'DB', '--file', sqlPath, '--yes'])
}

/** 복원 후 FK와 SQLite 무결성을 업무 확인 전에 검사한다. */
export async function verifyDatabaseIntegrity(database: D1Database) {
  assert.deepEqual((await database.prepare('PRAGMA foreign_key_check').all()).results, [])
  assert.deepEqual((await database.prepare('PRAGMA quick_check').all()).results, [
    { quick_check: 'ok' },
  ])
}
