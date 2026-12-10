import { randomUUID } from 'node:crypto'
import { appendFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig, test as baseTest, type Request } from '@playwright/test'
import { readE2EPort } from './scripts/e2e-environment.ts'

const port = readE2EPort(process.env.BJJ_E2E_PORT)
const baseURL = `http://127.0.0.1:${port}`
const DIAGNOSTICS_FLAG = 'BJJ_E2E_REQUEST_DIAGNOSTICS'
const DIAGNOSTICS_DIRECTORY_ENV = 'BJJ_E2E_REQUEST_DIAGNOSTICS_DIRECTORY'
const REQUEST_ID_HEADER = 'x-bjj-e2e-request-id'
const REQUEST_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const BROWSER_LOG_LIMIT_BYTES = 16 * 1024 * 1024
const PREVIEW_READ_PATH = /^\/api\/preview\/branches\/[^/]+(?:\/members\/[^/]+\/history)?$/
const BROWSER_HEADER_NAMES = new Set([
  'accept',
  'accept-encoding',
  'accept-language',
  'cache-control',
  'connection',
  'host',
  'origin',
  'pragma',
  'priority',
  'referer',
  'user-agent',
])
const diagnosticsEnabled = process.env[DIAGNOSTICS_FLAG] === '1'

/** CLI가 선택한 결과 폴더를 테스트 서버와 Playwright 워커에서 공유한다. */
function requestDiagnosticsDirectory() {
  const inheritedDirectory = process.env[DIAGNOSTICS_DIRECTORY_ENV]
  if (inheritedDirectory) return inheritedDirectory
  const outputIndex = process.argv.findLastIndex(
    (arg) => arg === '--output' || arg.startsWith('--output='),
  )
  const outputOption = process.argv[outputIndex]
  const output =
    outputOption === '--output'
      ? process.argv[outputIndex + 1]
      : outputOption?.slice('--output='.length)
  return resolve(
    output || fileURLToPath(new URL('./test-results/', import.meta.url)),
    'request-diagnostics',
  )
}

const diagnosticsDirectory = diagnosticsEnabled ? requestDiagnosticsDirectory() : undefined

function canForwardPreviewHeader(name: string, value: string) {
  if (BROWSER_HEADER_NAMES.has(name) || name.startsWith('sec-')) return true
  if (['x-bjj-request', 'x-bjj-product-terms', 'x-bjj-unknown-purchase-date'].includes(name))
    return value === '1'
  return name === 'x-bjj-admin-version' && /^\d+$/.test(value)
}

const testWithRequestDiagnostics = (directory: string) =>
  baseTest.extend<object, { requestDiagnostics: void }>({
    requestDiagnostics: [
      async ({ browser }, use, { workerIndex }) => {
        const file = join(directory, `browser-${workerIndex}.jsonl`)
        const requestIds = new WeakMap<Request, string>()
        const localURL = (url: URL) => url.origin === baseURL
        let bytes = 0
        const write = (record: object) => {
          if (bytes >= BROWSER_LOG_LIMIT_BYTES) return
          const line = `${JSON.stringify(record)}\n`
          bytes += Buffer.byteLength(line)
          try {
            appendFileSync(
              file,
              bytes >= BROWSER_LOG_LIMIT_BYTES ? '{"event":"log.limit"}\n' : line,
            )
          } catch {
            bytes = BROWSER_LOG_LIMIT_BYTES
            process.stderr.write('브라우저 요청 진단 파일에 기록할 수 없습니다.\n')
          }
        }

        browser.on('context', async (context) => {
          context.on('request', (request) => {
            if (!localURL(new URL(request.url()))) return
            const requestId = randomUUID()
            requestIds.set(request, requestId)
            write({
              requestId,
              event: 'browser.dispatch',
              resourceType: request.resourceType(),
              wallMs: Date.now(),
              monotonicMs: performance.now(),
            })
          })
          context.on('response', (response) => {
            if (!localURL(new URL(response.url()))) return
            const request = response.request()
            const browserRequestId = requestIds.get(request)
            const serverRequestId = response.headers()[REQUEST_ID_HEADER]
            const requestId = serverRequestId ?? browserRequestId
            if (!requestId || !REQUEST_ID_PATTERN.test(requestId)) return
            if (browserRequestId && browserRequestId !== requestId) {
              write({ requestId, browserRequestId, event: 'browser.link' })
              requestIds.set(request, requestId)
            }
            const { startTime, requestStart, responseStart } = request.timing()
            if (startTime >= 0 && requestStart >= 0)
              write({ requestId, event: 'browser.send', wallMs: startTime + requestStart })
            write({
              requestId,
              event: 'browser.headers',
              status: response.status(),
              wallMs: startTime >= 0 && responseStart >= 0 ? startTime + responseStart : Date.now(),
            })
          })
          context.on('requestfailed', (request) => {
            const requestId = requestIds.get(request)
            if (!requestId) return
            write({
              requestId,
              event: 'browser.failed',
              wallMs: Date.now(),
              monotonicMs: performance.now(),
            })
          })

          // 응답 전에 끊길 수 있는 관리자 조회에만 시작 ID를 보내고 리다이렉트 요청을 건드리지 않는다.
          await context.route(
            (url) =>
              localURL(url) &&
              (url.pathname === '/api/admin/auth/config' || PREVIEW_READ_PATH.test(url.pathname)),
            async (route) => {
              const request = route.request()
              const requestId = requestIds.get(request)
              if (!requestId || request.method() !== 'GET' || request.redirectedFrom()) {
                await route.fallback()
                return
              }
              const headers = await request.allHeaders()
              if (
                Object.entries(headers).some(
                  ([name, value]) => !canForwardPreviewHeader(name, value),
                )
              ) {
                await route.fallback()
                return
              }
              await route.fallback({ headers: { ...headers, [REQUEST_ID_HEADER]: requestId } })
            },
          )
        })
        await use()
      },
      { auto: true, scope: 'worker' },
    ],
  })

export * from '@playwright/test'
export const test = diagnosticsDirectory
  ? testWithRequestDiagnostics(diagnosticsDirectory)
  : baseTest

if (diagnosticsDirectory) {
  process.env[DIAGNOSTICS_DIRECTORY_ENV] = diagnosticsDirectory
  // 진단 실행에서만 기존 spec에 자동 fixture를 추가한다.
  const testDirectory = new URL('./tests/e2e/', import.meta.url).href
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === '@playwright/test' && context.parentURL?.startsWith(testDirectory)) {
        return { url: import.meta.url, shortCircuit: true }
      }
      return nextResolve(specifier, context)
    },
  })
}

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  workers: 2,
  reporter: 'list',
  use: {
    baseURL,
    browserName: 'chromium',
    viewport: { width: 1280, height: 900 },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    launchOptions: {
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
    },
  },
  webServer: {
    env: {
      NODE_ENV: 'test',
      BJJ_E2E_PORT: port,
      ...(diagnosticsDirectory ? { [DIAGNOSTICS_DIRECTORY_ENV]: diagnosticsDirectory } : {}),
    },
    command: 'node scripts/start-e2e.ts',
    url: baseURL,
    reuseExistingServer: false,
    gracefulShutdown: { signal: 'SIGTERM', timeout: 5000 },
    timeout: 60000,
  },
})
