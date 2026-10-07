import { afterEach, expect, it, vi } from 'vitest'
import { API_RESPONSE_TIMEOUT_MS, ApiUnavailableError, requestApi } from './apiRequest'
import { requestActivity } from './requestActivity'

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
    expect(requestActivity.getSnapshot()).toBe(true)
    await vi.advanceTimersByTimeAsync(API_RESPONSE_TIMEOUT_MS)
    expect(await failure).toBeInstanceOf(ApiUnavailableError)
    expect(requestActivity.getSnapshot()).toBe(false)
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
  expect(requestActivity.getSnapshot()).toBe(true)
  controller.abort()
  expect(await failure).toMatchObject({ name: 'AbortError' })
  expect(requestActivity.getSnapshot()).toBe(false)
  expect(request.mock.calls[0][1]?.signal?.aborted).toBe(true)
  expect(remove).toHaveBeenCalledWith('abort', expect.any(Function))
  expect(vi.getTimerCount()).toBe(0)
})

it('does not start an already cancelled request', async () => {
  const controller = new AbortController()
  controller.abort()
  const request = vi.fn<typeof fetch>()
  vi.stubGlobal('fetch', request)
  const activityChanged = vi.fn()
  const unsubscribe = requestActivity.subscribe(activityChanged)
  try {
    await expect(
      requestApi('/api/admin/read', { signal: controller.signal }),
    ).rejects.toMatchObject({
      name: 'AbortError',
    })
    expect(request).not.toHaveBeenCalled()
    expect(requestActivity.getSnapshot()).toBe(false)
    expect(activityChanged).not.toHaveBeenCalled()
  } finally {
    unsubscribe()
  }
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
    expect(requestActivity.getSnapshot()).toBe(false)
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
  expect(requestActivity.getSnapshot()).toBe(false)
  expect((await requestApi('/api/admin/logout')).body).toBeUndefined()
  expect(requestActivity.getSnapshot()).toBe(false)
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
    expect(requestActivity.getSnapshot()).toBe(false)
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
  expect(requestActivity.getSnapshot()).toBe(false)
  controller.abort()
  expect(request.mock.calls[0][1]?.signal?.aborted).toBe(false)
  expect(remove).toHaveBeenCalledWith('abort', expect.any(Function))
  expect(vi.getTimerCount()).toBe(0)
})

it('keeps request activity until every simultaneous request finishes', async () => {
  const completeResponses: Array<(response: Response) => void> = []
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>().mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          completeResponses.push(resolve)
        }),
    ),
  )
  const first = requestApi('/api/admin/read')
  const second = requestApi('/api/admin/save', { method: 'POST' })
  try {
    expect(requestActivity.getSnapshot()).toBe(true)
    completeResponses[0](Response.json({ read: true }))
    expect((await first).body).toEqual({ read: true })
    expect(requestActivity.getSnapshot()).toBe(true)
    completeResponses[1](Response.json({ saved: true }))
    expect((await second).body).toEqual({ saved: true })
    expect(requestActivity.getSnapshot()).toBe(false)
  } finally {
    completeResponses.forEach((complete) => complete(Response.json({})))
    await Promise.allSettled([first, second])
  }
})

it('keeps request activity after response headers arrive until the JSON body is read', async () => {
  const completeBodies: Array<(body: unknown) => void> = []
  const response = Response.json({})
  const read = vi.spyOn(response, 'json').mockImplementation(
    () =>
      new Promise<unknown>((resolve) => {
        completeBodies.push(resolve)
      }),
  )
  vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(response))
  const completed = requestApi('/api/admin/read')
  try {
    await Promise.resolve()
    expect(read).toHaveBeenCalledTimes(1)
    expect(requestActivity.getSnapshot()).toBe(true)
    completeBodies[0]({ ok: true })
    expect((await completed).body).toEqual({ ok: true })
    expect(requestActivity.getSnapshot()).toBe(false)
  } finally {
    completeBodies.forEach((complete) => complete({}))
    await Promise.allSettled([completed])
  }
})

it('clears request activity after a network failure', async () => {
  vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockRejectedValue(new TypeError('Failed to fetch')))
  const failure = requestApi('/api/admin/save', { method: 'POST' }).catch((error: unknown) => error)
  expect(requestActivity.getSnapshot()).toBe(true)
  expect(await failure).toBeInstanceOf(ApiUnavailableError)
  expect(requestActivity.getSnapshot()).toBe(false)
})
