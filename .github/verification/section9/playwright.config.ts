import { defineConfig } from '@playwright/test'
import base from '../../../playwright.config.ts'
import { fileURLToPath } from 'node:url'
export default defineConfig({
  ...base,
  testDir: '.',
  testMatch: '*.spec.ts',
  outputDir: './results',
  webServer: { ...base.webServer, cwd: fileURLToPath(new URL('../../../', import.meta.url)) },
  workers: 1,
  retries: 0,
  reporter: 'list',
  use: { ...base.use, trace: 'off', screenshot: 'off', video: 'off' },
})
