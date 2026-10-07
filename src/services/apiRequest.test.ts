import { afterEach, expect, it, vi } from 'vitest'
import { API_RESPONSE_TIMEOUT_MS, ApiUnavailableError, requestApi } from './apiRequest'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it.each(['headers', 'body'])(
  'bounds stalled %s and aborts without automatic retry',
  async (phase) => {
    vi.useFakeTimers()
    const response = Response.json({})
    vi.spyOn(response, 'json').mockImplementation(() => new Promise(() => {}))
    const request = vi.fn<typeof fetch>().mockImplementation(() => {
      if (phase === 'headers') return new Promise(() => {})
      return Promise.resolve(response)
    })
    vi.stubGlobal('fetch', request)
    const failure = requestApi('/api/admin/save', { method: 'POST' }).catch(
      (error: unknown) => error,
    )
    await vi.advanceTimersByTimeAsync(API_RESPONSE_TIMEOUT_MS)
    expect(await failure).toBeInstanceOf(ApiUnavailableError)
    expect(request).toHaveBeenCalledTimes(1)
    expect(request.mock.calls[0][1]?.signal?.aborted).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  },
)

it('forwards caller cancellation and removes its listener', async () => {
  vi.useFakeTimers()
  const controller = new AbortController()
  const remove = vi.spyOn(controller.signal, 'removeEventListener')
  const request = vi.fn<typeof fetch>().mockImplementation(() => new Promise(() => {}))
  vi.stubGlobal('fetch', request)
  const failure = requestApi('/api/admin/read', { signal: controller.signal }).catch(
    (error: unknown) => error,
  )
  controller.abort()
  expect(await failure).toMatchObject({ name: 'AbortError' })
  expect(request.mock.calls[0][1]?.signal?.aborted).toBe(true)
  expect(remove).toHaveBeenCalledWith('abort', expect.any(Function))
  expect(vi.getTimerCount()).toBe(0)
})

it('does not start an already cancelled request', async () => {
  const controller = new AbortController()
  controller.abort()
  const request = vi.fn<typeof fetch>()
  vi.stubGlobal('fetch', request)
  await expect(requestApi('/api/admin/read', { signal: controller.signal })).rejects.toMatchObject({
    name: 'AbortError',
  })
  expect(request).not.toHaveBeenCalled()
})

it.each([401, 403, 429, 500, 503])(
  'keeps raw platform %s unavailable without reading private HTML',
  async (status) => {
    const response = new Response('<html>private SQL token=synthetic-secret</html>', { status })
    const read = vi.spyOn(response, 'json')
    const request = vi.fn<typeof fetch>().mockResolvedValue(response)
    vi.stubGlobal('fetch', request)
    const failure = await requestApi('/api/admin/save').catch((error: unknown) => error)
    expect(failure).toMatchObject({ name: 'ApiUnavailableError', status })
    expect(String(failure)).not.toMatch(/private|SQL|synthetic-secret/)
    expect(read).not.toHaveBeenCalled()
    expect(request).toHaveBeenCalledTimes(1)
  },
)

it('preserves structured server rejection and handles no-content success', async () => {
  vi.stubGlobal(
    'fetch',
    vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ code: 'SESSION_EXPIRED' }, { status: 401 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 })),
  )
  const rejected = await requestApi('/api/admin/read')
  expect(rejected.response.status).toBe(401)
  expect(rejected.body).toEqual({ code: 'SESSION_EXPIRED' })
  expect((await requestApi('/api/admin/logout')).body).toBeUndefined()
})

it.each(['invalid JSON', '{}', '{"code":42}'])(
  'rejects unconfirmed JSON error: %s',
  async (body) => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockResolvedValue(
        new Response(body, {
          status: 503,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    )
    await expect(requestApi('/api/admin/save')).rejects.toBeInstanceOf(ApiUnavailableError)
  },
)

it('cleans deadlines and abort forwarding after a completed response', async () => {
  vi.useFakeTimers()
  const controller = new AbortController()
  const remove = vi.spyOn(controller.signal, 'removeEventListener')
  const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ ok: true }))
  vi.stubGlobal('fetch', request)
  expect((await requestApi('/api/admin/read', { signal: controller.signal })).body).toEqual({
    ok: true,
  })
  controller.abort()
  expect(request.mock.calls[0][1]?.signal?.aborted).toBe(false)
  expect(remove).toHaveBeenCalledWith('abort', expect.any(Function))
  expect(vi.getTimerCount()).toBe(0)
})
