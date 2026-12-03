import { describe, expect, it, vi } from 'vitest'
import worker, { runtimeHealthResponse, type DatabaseConnectionDetails } from './index.ts'

const HEALTH_URL = 'http://localhost/api/runtime/health'
const CONNECTION_DETAILS: DatabaseConnectionDetails = {
  connected: true,
  rowsRead: 0,
  rowsWritten: 0,
  sqlDurationMs: 0.25,
}

it.each(['test', 'production'])(
  'ignores the diagnostic header in the ordinary %s handler',
  async (APP_ENV) => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      const response = await worker.fetch(
        new Request(HEALTH_URL, {
          headers: { 'x-bjj-e2e-request-id': '0ac36893-f280-4f5a-b1d0-61b5d657689a' },
        }),
        { APP_ENV },
      )
      expect(response.status).toBe(503)
      expect(response.headers.has('x-bjj-e2e-request-id')).toBe(false)
      expect(log).not.toHaveBeenCalled()
    } finally {
      log.mockRestore()
    }
  },
)

describe('Workers runtime health boundary', () => {
  it.each(['development', 'test'])('confirms only the %s environment', async (environment) => {
    const readConnection = vi.fn(async () => CONNECTION_DETAILS)
    const response = await runtimeHealthResponse(
      new Request(HEALTH_URL),
      environment,
      readConnection,
    )

    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(response.headers.get('Content-Type')).toContain('application/json')
    expect(await response.json()).toEqual({
      status: 'ok',
      environment,
      database: CONNECTION_DETAILS,
    })
    expect(readConnection).toHaveBeenCalledTimes(1)
  })

  it.each(['production', 'staging', '', undefined])(
    'rejects %s before accessing a database',
    async (environment) => {
      const readConnection = vi.fn(async () => CONNECTION_DETAILS)
      const response = await runtimeHealthResponse(
        new Request(HEALTH_URL),
        environment,
        readConnection,
      )

      expect(response.status).toBe(503)
      expect(response.headers.get('Cache-Control')).toBe('no-store')
      expect(await response.json()).toMatchObject({ code: 'RUNTIME_NOT_CONFIGURED' })
      expect(readConnection).not.toHaveBeenCalled()
    },
  )

  it('rejects a missing D1 connection instead of returning a sample success', async () => {
    const response = await runtimeHealthResponse(new Request(HEALTH_URL), 'development')

    expect(response.status).toBe(503)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(await response.json()).toMatchObject({ code: 'RUNTIME_NOT_CONFIGURED' })
  })

  it.each([
    {
      label: 'injected daily quota exhaustion, not actual account exhaustion',
      message:
        'D1_ERROR: daily read quota exhausted (injected); SELECT phone FROM members; token=fixture-secret',
    },
    {
      label: 'generic database failure',
      message: 'private credential, SQL and member information',
    },
  ])('does not expose $label or silently fall back', async ({ message }) => {
    const readConnection = vi.fn(async () => {
      throw new Error(message)
    })
    const response = await runtimeHealthResponse(
      new Request(HEALTH_URL),
      'development',
      readConnection,
    )

    expect(response.status).toBe(503)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(response.headers.get('Content-Type')).toContain('application/json')
    expect(await response.json()).toEqual({
      code: 'DATABASE_UNAVAILABLE',
      message: 'D1 연결을 확인할 수 없습니다.',
    })
    expect(readConnection).toHaveBeenCalledTimes(1)
  })

  it.each(['POST', 'PUT', 'DELETE', 'HEAD'])('rejects %s without querying D1', async (method) => {
    const readConnection = vi.fn(async () => CONNECTION_DETAILS)
    const response = await runtimeHealthResponse(
      new Request(HEALTH_URL, { method }),
      'development',
      readConnection,
    )

    expect(response.status).toBe(405)
    expect(response.headers.get('Allow')).toBe('GET')
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(await response.json()).toMatchObject({ code: 'METHOD_NOT_ALLOWED' })
    expect(readConnection).not.toHaveBeenCalled()
  })

  it.each([
    '/api',
    '/api/preview/branches/rouge-suwon',
    '/api/admin/dojos/rouge-suwon/members',
    '/api/kiosk/check-ins',
  ])('returns JSON 404 for the unimplemented %s route', async (path) => {
    const readConnection = vi.fn(async () => CONNECTION_DETAILS)
    const response = await runtimeHealthResponse(
      new Request(`http://localhost${path}`),
      'development',
      readConnection,
    )

    expect(response.status).toBe(404)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(response.headers.get('Content-Type')).toContain('application/json')
    expect(await response.json()).toMatchObject({ code: 'NOT_FOUND' })
    expect(readConnection).not.toHaveBeenCalled()
  })
})
