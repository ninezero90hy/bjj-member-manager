import { createServer } from 'node:http'
import { configuredDatabaseLoader, createDatabaseCache } from './database.ts'
import { previewMiddleware } from './api.ts'

try {
  const cache = createDatabaseCache(configuredDatabaseLoader())
  await cache.ready()
  const port = Number(process.env.API_PORT || 3001)
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error('API_PORT를 확인해주세요.')
  const server = createServer(previewMiddleware(cache))
  server.listen(port, '127.0.0.1', () =>
    console.log(`가상 데이터 조회 API: http://127.0.0.1:${port}`),
  )
  server.on('error', () => {
    console.error('API 서버를 시작하지 못했습니다.')
    process.exitCode = 1
  })
} catch {
  console.error(
    '비공개 가상 데이터 저장소를 읽지 못했습니다. DATABASE_GITHUB_TOKEN·저장소·ref·JSON 형식을 확인해주세요.',
  )
  process.exitCode = 1
}
