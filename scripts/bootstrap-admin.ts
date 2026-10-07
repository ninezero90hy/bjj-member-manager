import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { fileURLToPath } from 'node:url'
import type { D1Database } from '@cloudflare/workers-types'
import { getPlatformProxy } from 'wrangler'
import { bootstrapApprovedAdmin } from '../workers/auth/accounts.ts'

const USAGE =
  '사용법: node scripts/bootstrap-admin.ts --environment development|test --request-id 승인요청ID'

/** 운영자가 확인한 승인 요청 ID로 로컬 개발·테스트 DB의 최초 총관리자를 등록한다. */
async function bootstrapLocalAdmin() {
  const { values } = parseArgs({
    options: {
      environment: { type: 'string' },
      'request-id': { type: 'string' },
    },
    strict: true,
    allowPositionals: false,
  })
  const environment = values.environment
  const requestId = values['request-id']
  if (environment !== 'development' && environment !== 'test') throw new Error(USAGE)
  if (!requestId?.trim()) throw new Error(USAGE)

  const platform = await getPlatformProxy<{ DB: D1Database }>({
    configPath: 'wrangler.jsonc',
    environment,
    envFiles: ['.env.worker.example'],
    persist: { path: join('.wrangler/state', environment, 'v3') },
    remoteBindings: false,
  })
  try {
    const adminId = await bootstrapApprovedAdmin(
      platform.env.DB,
      requestId,
      new Date().toISOString(),
    )
    console.log('최초 총관리자 등록 완료:', { adminId })
  } finally {
    await platform.dispose()
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await bootstrapLocalAdmin()
}
