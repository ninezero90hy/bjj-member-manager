import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'
import { configuredDatabaseLoader, createDatabaseCache } from './server/database.ts'
import { previewMiddleware } from './server/api.ts'

export default defineConfig(({ mode }) => {
  // Server-only settings: never use VITE_ for credentials or database configuration.
  const environment = loadEnv(mode, process.cwd(), ['DATABASE_'])
  for (const [key, value] of Object.entries(environment)) process.env[key] ??= value
  const setupPreviewApi = async (server: {
    middlewares: { use: (handler: ReturnType<typeof previewMiddleware>) => void }
  }) => {
    const cache = createDatabaseCache(configuredDatabaseLoader())
    await cache.ready()
    server.middlewares.use(previewMiddleware(cache))
  }
  return {
    plugins: [
      react(),
      {
        name: 'fictional-database-preview',
        configureServer: setupPreviewApi,
        configurePreviewServer: setupPreviewApi,
      },
    ],
    server: { host: '127.0.0.1' },
    preview: { host: '127.0.0.1' },
  }
})
