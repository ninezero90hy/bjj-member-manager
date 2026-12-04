import { randomUUID } from 'node:crypto'
import { fileURLToPath, URL } from 'node:url'
import { join } from 'node:path'
import { cloudflare } from '@cloudflare/vite-plugin'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig, type Plugin } from 'vite'

const environment = process.env.CLOUDFLARE_ENV ?? 'development'
const supportedEnvironments = new Set(['development', 'test', 'production'])
if (!supportedEnvironments.has(environment)) throw new Error('Cloudflare 환경 설정을 확인해주세요.')

process.env.CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV = 'false'
const testStatePath = environment === 'test' ? process.env.TEST_D1_STATE_PATH : undefined
const statePath = testStatePath ?? `.wrangler/state/${environment}`
const DIAGNOSTICS_FLAG = 'BJJ_E2E_REQUEST_DIAGNOSTICS'
const DIAGNOSTICS_DIRECTORY_ENV = 'BJJ_E2E_REQUEST_DIAGNOSTICS_DIRECTORY'
const REQUEST_ID_HEADER = 'x-bjj-e2e-request-id'
const REQUEST_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

/** 로그에는 동적 경로와 쿼리 대신 허용된 경로 유형만 남긴다. */
function requestKind(path: string, destination: string | string[] | undefined) {
  if (path === '/api/admin/auth/config') return 'admin-auth-config'
  if (/^\/api\/preview\/branches\/[^/]+\/members\/[^/]+\/history$/.test(path))
    return 'preview-history'
  if (/^\/api\/preview\/branches\/[^/]+$/.test(path)) return 'preview-members'
  if (path.startsWith('/api/')) return 'api'
  if (destination === 'document') return 'document'
  return 'asset'
}

/** Workerd 프록시와 정적 처리보다 먼저 들어온 시각을 기록한다. */
function requestDiagnostics(): Plugin {
  return {
    name: 'bjj-e2e-request-diagnostics',
    enforce: 'pre',
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const incomingId = request.headers[REQUEST_ID_HEADER]
        const requestId =
          typeof incomingId === 'string' && REQUEST_ID_PATTERN.test(incomingId)
            ? incomingId
            : randomUUID()
        const path = (request.url ?? '').split('?', 1)[0]
        const kind = requestKind(path, request.headers['sec-fetch-dest'])
        request.headers[REQUEST_ID_HEADER] = requestId
        response.setHeader(REQUEST_ID_HEADER, requestId)
        const log = (event: string, status?: number) => {
          console.log(
            `bjj-e2e-request ${JSON.stringify({ requestId, event, kind, wallMs: Date.now(), monotonicMs: performance.now(), status })}`,
          )
        }
        log('vite.receive')
        response.once('finish', () => log('vite.finish', response.statusCode))
        response.once('close', () => {
          if (!response.writableFinished) log('vite.close')
        })
        next()
      })
    },
  }
}

export default defineConfig(({ command, isPreview }) => {
  // 빌드된 미리보기 설정에는 env가 없으므로 개발 기본값을 다시 주입하지 않는다.
  if (!isPreview) process.env.CLOUDFLARE_ENV = environment
  const diagnosticsEnabled =
    command === 'serve' &&
    !isPreview &&
    testStatePath &&
    process.env.NODE_ENV === 'test' &&
    process.env[DIAGNOSTICS_FLAG] === '1' &&
    process.env[DIAGNOSTICS_DIRECTORY_ENV]
  return {
    define: { __BJJ_E2E_REQUEST_DIAGNOSTICS__: diagnosticsEnabled ? 'true' : 'false' },
    // 같은 checkout의 기본 E2E가 사용하는 변환 캐시에 진단 Worker를 남기지 않는다.
    ...(diagnosticsEnabled ? { cacheDir: join(statePath, 'vite-cache') } : {}),
    resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
    plugins: [
      ...(diagnosticsEnabled ? [requestDiagnostics()] : []),
      react(),
      tailwindcss(),
      cloudflare({
        configPath: 'wrangler.jsonc',
        persistState: { path: statePath },
        remoteBindings: false,
        inspectorPort: false,
      }),
    ],
    server: { host: '127.0.0.1' },
    preview: { host: '127.0.0.1' },
  }
})
