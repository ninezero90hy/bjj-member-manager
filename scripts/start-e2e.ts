import { spawn } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import type { Readable } from 'node:stream'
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
const DIAGNOSTICS_FLAG = 'BJJ_E2E_REQUEST_DIAGNOSTICS'
const DIAGNOSTICS_DIRECTORY_ENV = 'BJJ_E2E_REQUEST_DIAGNOSTICS_DIRECTORY'
const DIAGNOSTIC_PREFIX = 'bjj-e2e-request '
const SERVER_LOG_LIMIT_BYTES = 32 * 1024 * 1024
const REQUEST_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const DIAGNOSTIC_EVENTS = /^(vite\.(receive|finish|close)|workerd\.(enter|return|error))$/
const REQUEST_KINDS = new Set([
  'admin-auth-config',
  'preview-history',
  'preview-members',
  'api',
  'document',
  'asset',
])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 자식 프로세스의 출력은 진단 필드만 검증해 파일에 쓴다. */
function readDiagnosticLine(payload: string) {
  try {
    const record: unknown = JSON.parse(payload)
    if (!isRecord(record)) return
    const { requestId, event, wallMs, monotonicMs, kind, status } = record
    if (typeof requestId !== 'string' || !REQUEST_ID_PATTERN.test(requestId)) return
    if (typeof event !== 'string' || !DIAGNOSTIC_EVENTS.test(event)) return
    if (typeof wallMs !== 'number' || !Number.isFinite(wallMs)) return
    if (typeof monotonicMs !== 'number' || !Number.isFinite(monotonicMs)) return
    if (kind !== undefined && (typeof kind !== 'string' || !REQUEST_KINDS.has(kind))) return
    if (
      status !== undefined &&
      (typeof status !== 'number' || !Number.isInteger(status) || status < 100 || status > 599)
    )
      return
    return `${JSON.stringify({ requestId, event, wallMs, monotonicMs, kind, status })}\n`
  } catch {
    return
  }
}

/** Vite와 Workerd의 진단 메시지만 파일에 모으고 도구의 일반 출력은 전달한다. */
function captureRequestDiagnostics(
  child: { stdout: Readable; stderr: Readable },
  directory: string,
) {
  const file = join(directory, 'server.jsonl')
  let bytes = 0
  const capture = (input: Readable, output: NodeJS.WriteStream) => {
    createInterface({ input, crlfDelay: Infinity }).on('line', (line) => {
      if (!line.startsWith(DIAGNOSTIC_PREFIX)) {
        output.write(`${line}\n`)
        return
      }
      if (bytes >= SERVER_LOG_LIMIT_BYTES) return
      const record = readDiagnosticLine(line.slice(DIAGNOSTIC_PREFIX.length))
      if (!record) return
      bytes += Buffer.byteLength(record)
      try {
        appendFileSync(file, bytes >= SERVER_LOG_LIMIT_BYTES ? '{"event":"log.limit"}\n' : record)
      } catch {
        bytes = SERVER_LOG_LIMIT_BYTES
        process.stderr.write('서버 요청 진단 파일에 기록할 수 없습니다.\n')
      }
    })
  }
  capture(child.stdout, process.stdout)
  capture(child.stderr, process.stderr)
}

/** 셸 없이 로컬 도구를 실행하고 중단 요청 시 자식 종료까지 기다린다. */
function runLocalTool(
  entry: string,
  argumentsList: string[],
  environment: NodeJS.ProcessEnv,
  signal: AbortSignal,
  diagnosticsDirectory?: string,
): Promise<void> {
  if (signal.aborted) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [entry, ...argumentsList], {
      cwd: PROJECT_ROOT,
      env: environment,
      stdio: diagnosticsDirectory ? ['inherit', 'pipe', 'pipe'] : 'inherit',
      signal,
    })
    if (diagnosticsDirectory && child.stdout && child.stderr)
      captureRequestDiagnostics(
        { stdout: child.stdout, stderr: child.stderr },
        diagnosticsDirectory,
      )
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
  const diagnosticsDirectory =
    process.env[DIAGNOSTICS_FLAG] === '1' ? process.env[DIAGNOSTICS_DIRECTORY_ENV] : undefined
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
    if (diagnosticsDirectory) await mkdir(diagnosticsDirectory, { recursive: true })
    await runLocalTool(
      VITE_ENTRY,
      ['--host', '127.0.0.1', '--port', E2E_PORT, '--strictPort'],
      environment,
      controller.signal,
      diagnosticsDirectory,
    )
  } finally {
    controller.abort()
    process.removeListener('SIGTERM', stop)
    process.removeListener('SIGINT', stop)
    await rm(stateRoot, { recursive: true, force: true })
  }
}

await startE2EServer()
