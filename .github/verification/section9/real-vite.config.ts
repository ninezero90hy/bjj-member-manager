import { cloudflare } from '@cloudflare/vite-plugin'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

if (!process.env.SECTION9_CONFIG || !process.env.SECTION9_STATE) throw new Error('격리 설정이 없습니다.')
process.env.CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV = 'false'
export default defineConfig({
  plugins: [react(), cloudflare({ configPath: process.env.SECTION9_CONFIG, persistState: { path: process.env.SECTION9_STATE }, remoteBindings: false, inspectorPort: false })],
  server: { host: '127.0.0.1' },
})
