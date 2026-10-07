import { readFile } from 'node:fs/promises'
import { unstable_splitSqlQuery } from 'wrangler'
import type { D1Database } from '@cloudflare/workers-types'

export const FIXTURE_REFERENCE_DATE = '2026-10-05'
export const FIXTURE_MARKER_ID = 'fixture-seed-v1'
export const BUSINESS_TABLES = [
  'dojos',
  'admins',
  'admin_dojo_permissions',
  'admin_sessions',
  'admin_login_requests',
  'admin_login_challenges',
  'members',
  'membership_products',
  'membership_periods',
  'membership_purchases',
  'payments',
  'membership_refunds',
  'membership_pauses',
  'membership_period_changes',
  'attendances',
  'kiosk_devices',
  'audit_logs',
  'idempotency_requests',
] as const

/** 시드 명령에서 명시한 로컬 개발·테스트 환경만 허용한다. 운영 권한 검증용 함수가 아니다. */
export function fixtureEnvironment(value: unknown): 'development' | 'test' {
  if (value === 'development' || value === 'test') return value
  throw new Error('가상 seed는 development 또는 test를 명시한 로컬 DB에만 실행할 수 있습니다.')
}

/** 검토한 SQL fixture를 Wrangler의 SQL 구문 분리기로 읽는다. 날짜나 기존 계약을 재계산하지 않는다. */
export async function fixtureStatements(): Promise<string[]> {
  const fixtureSql = await readFile(
    new URL('../../fixtures/database/development.sql', import.meta.url),
    'utf8',
  )
  return unstable_splitSqlQuery(fixtureSql)
}

/** 전체 업무 테이블이 비었을 때만 원자적으로 시드한다. 재실행으로 기존 변경을 덮어쓰지 않는다. */
export async function seedDatabaseFixtures(database: D1Database, environment: unknown) {
  fixtureEnvironment(environment)
  const marker = await database
    .prepare('SELECT operation FROM audit_logs WHERE id = ?')
    .bind(FIXTURE_MARKER_ID)
    .first<{ operation: string }>()
  if (marker?.operation === 'development_fixture_seed') return 'already-seeded'
  if (marker) throw new Error('알 수 없는 seed 마커가 있어 가상 데이터를 주입하지 않았습니다.')

  const existingRows = await database.batch<{ occupied: number }>(
    BUSINESS_TABLES.map((table) =>
      database.prepare(`SELECT EXISTS (SELECT 1 FROM ${table}) AS occupied`),
    ),
  )
  if (existingRows.some((result) => result.results[0]?.occupied === 1)) {
    throw new Error(
      '기존 업무 데이터가 있어 가상 seed를 거절했습니다. 별도의 빈 개발 DB를 사용하세요.',
    )
  }

  const statements = await fixtureStatements()
  await database.batch(statements.map((statement) => database.prepare(statement)))
  return 'seeded'
}
