import { resolve, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { getPlatformProxy } from 'wrangler'
import type { D1Database } from '@cloudflare/workers-types'
import { fixtureEnvironment, seedDatabaseFixtures } from './database/fixtures.ts'

/** 고정 Wrangler 설정의 로컬 DB에만 가상 데이터를 추가한다. 원격·운영 seed 옵션은 제공하지 않는다. */
async function seedLocalDatabase() {
  if (process.argv.length !== 3)
    throw new Error('사용법: node scripts/seed-database.ts development|test')
  const environment = fixtureEnvironment(process.argv[2])
  const platform = await getPlatformProxy<{ DB: D1Database }>({
    configPath: 'wrangler.jsonc',
    environment,
    envFiles: ['.env.worker.example'],
    // CLI의 --persist-to는 v3를 붙이지만 platform proxy는 경로를 그대로 사용한다.
    persist: { path: join('.wrangler/state', environment, 'v3') },
    remoteBindings: false,
  })
  try {
    const result = await seedDatabaseFixtures(platform.env.DB, environment)
    console.log('로컬 가상 데이터 seed:', { environment, result })
  } finally {
    await platform.dispose()
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await seedLocalDatabase()
}
