import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { getPlatformProxy } from 'wrangler'
import type { D1Database } from '@cloudflare/workers-types'
import { seedDatabaseFixtures } from './database/fixtures.ts'
import { readE2EPort } from './e2e-environment.ts'

const PROJECT_ROOT = fileURLToPath(new URL('../', import.meta.url))
const WRANGLER_ENTRY = join(PROJECT_ROOT, 'node_modules/wrangler/bin/wrangler.js')
const VITE_ENTRY = join(PROJECT_ROOT, 'node_modules/vite/bin/vite.js')
const WRANGLER_CONFIG = join(PROJECT_ROOT, 'wrangler.jsonc')
const ENV_FILE = join(PROJECT_ROOT, '.env.worker.example')
const E2E_PORT = readE2EPort(process.env.BJJ_E2E_PORT)
const TEST_ENVIRONMENT = 'test'

/** 셸 없이 로컬 도구를 실행하고 중단 요청 시 자식 종료까지 기다린다. */
function runLocalTool(
  entry: string,
  argumentsList: string[],
  environment: NodeJS.ProcessEnv,
  signal: AbortSignal,
): Promise<void> {
  if (signal.aborted) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [entry, ...argumentsList], {
      cwd: PROJECT_ROOT,
      env: environment,
      stdio: 'inherit',
      signal,
    })
    child.once('error', (error) => {
      if (signal.aborted) return
      reject(error)
    })
    child.once('close', (exitCode) => {
      if (signal.aborted) {
        resolve()
        return
      }
      if (exitCode !== 0) {
        reject(new Error(`로컬 테스트 도구가 종료 코드 ${exitCode ?? '없음'}로 종료됐습니다.`))
        return
      }
      resolve()
    })
  })
}

/** 마이그레이션한 임시 test DB에만 시드하고 Vite 시작 전에 DB 연결을 닫는다. */
async function prepareTestDatabase(statePath: string) {
  const platform = await getPlatformProxy<{ DB: D1Database }>({
    configPath: WRANGLER_CONFIG,
    environment: TEST_ENVIRONMENT,
    envFiles: [ENV_FILE],
    persist: { path: join(statePath, 'v3') },
    remoteBindings: false,
  })
  try {
    await seedDatabaseFixtures(platform.env.DB, TEST_ENVIRONMENT)
  } finally {
    await platform.dispose()
  }
}

/** E2E 실행마다 새 로컬 D1을 만들고 서버 종료 뒤 해당 임시 상태만 제거한다. */
async function startE2EServer() {
  const stateRoot = await mkdtemp(join(tmpdir(), 'bjj-e2e-'))
  const statePath = join(stateRoot, TEST_ENVIRONMENT)
  const controller = new AbortController()
  const stop = () => controller.abort()
  const environment = {
    ...process.env,
    CLOUDFLARE_ENV: TEST_ENVIRONMENT,
    CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV: 'false',
    TEST_D1_STATE_PATH: statePath,
  }
  process.env.CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV = 'false'
  process.once('SIGTERM', stop)
  process.once('SIGINT', stop)

  try {
    await runLocalTool(
      WRANGLER_ENTRY,
      [
        '--config',
        WRANGLER_CONFIG,
        'd1',
        'migrations',
        'apply',
        'bjj-member-manager-test',
        '--env',
        TEST_ENVIRONMENT,
        '--env-file',
        ENV_FILE,
        '--local',
        '--persist-to',
        statePath,
      ],
      environment,
      controller.signal,
    )
    if (controller.signal.aborted) return
    await prepareTestDatabase(statePath)
    if (controller.signal.aborted) return
    await runLocalTool(
      VITE_ENTRY,
      ['--host', '127.0.0.1', '--port', E2E_PORT, '--strictPort'],
      environment,
      controller.signal,
    )
  } finally {
    controller.abort()
    process.removeListener('SIGTERM', stop)
    process.removeListener('SIGINT', stop)
    await rm(stateRoot, { recursive: true, force: true })
  }
}

await startE2EServer()
