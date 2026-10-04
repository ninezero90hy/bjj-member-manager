import { cloudflare } from '@cloudflare/vite-plugin'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const environment = process.env.CLOUDFLARE_ENV ?? 'development'
const supportedEnvironments = new Set(['development', 'test', 'production'])
if (!supportedEnvironments.has(environment)) throw new Error('Cloudflare 환경 설정을 확인해주세요.')

process.env.CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV = 'false'
const testStatePath = environment === 'test' ? process.env.TEST_D1_STATE_PATH : undefined
const statePath = testStatePath ?? `.wrangler/state/${environment}`

export default defineConfig(({ isPreview }) => {
  // 빌드된 미리보기 설정에는 env가 없으므로 개발 기본값을 다시 주입하지 않는다.
  if (!isPreview) process.env.CLOUDFLARE_ENV = environment
  return {
    plugins: [
      react(),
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
