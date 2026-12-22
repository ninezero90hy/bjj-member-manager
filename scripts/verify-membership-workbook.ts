import { readFile, readdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import type { D1Database } from '@cloudflare/workers-types'
import { getPlatformProxy, unstable_splitSqlQuery } from 'wrangler'
import { createAdminSessionStore } from '../workers/auth/sessions.ts'
import { BRANCH, FIRST_DAY, nowAt } from './membership-regression/fixture.ts'
import { verifyMembershipSchedules } from './verify-membership-schedules.ts'

const platform = await getPlatformProxy<{ DB: D1Database }>({
  configPath: fileURLToPath(new URL('../wrangler.jsonc', import.meta.url)),
  environment: 'test',
  envFiles: [fileURLToPath(new URL('../.env.worker.example', import.meta.url))],
  persist: false,
  remoteBindings: false,
})
try {
  const database = platform.env.DB
  const directory = new URL('../migrations/', import.meta.url)
  const migrations = (await readdir(directory)).filter((name) => name.endsWith('.sql')).sort()
  for (const name of migrations) {
    const source = await readFile(new URL(name, directory), 'utf8')
    await database.batch(
      unstable_splitSqlQuery(source).map((statement) => database.prepare(statement)),
    )
  }
  const adminId = 'membership-workbook-admin'
  const issuedAt = nowAt(FIRST_DAY)
  await database.batch([
    database
      .prepare('INSERT INTO dojos(id,slug,name,created_at,updated_at) VALUES (?,?,?,?,?)')
      .bind(BRANCH, BRANCH, '회원권 회귀 검증 가상 지점', issuedAt, issuedAt),
    database
      .prepare(
        "INSERT INTO admins(id,google_sub,role,created_at,updated_at) VALUES (?,?,'branch_admin',?,?)",
      )
      .bind(adminId, adminId, issuedAt, issuedAt),
    database
      .prepare('INSERT INTO admin_dojo_permissions(admin_id,dojo_id,created_at) VALUES (?,?,?)')
      .bind(adminId, BRANCH, issuedAt),
  ])
  const { credential } = await createAdminSessionStore(database).issue(adminId, issuedAt)
  await verifyMembershipSchedules(database, { adminId, credential, version: 1 }, 'workbook')
} finally {
  await platform.dispose()
}
