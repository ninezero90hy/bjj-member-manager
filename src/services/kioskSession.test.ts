import { afterEach, expect, it, vi } from 'vitest'
import { kioskSession } from './kioskSession'
afterEach(() => vi.unstubAllGlobals())
it('태블릿 연결은 코드만 본문으로 전달하고 URL·지점 응답을 대조한다', async () => {
  const fetch = vi.fn().mockResolvedValue(
    Response.json({
      id: 'device',
      branchId: 'dojo',
      name: '태블릿',
      version: 2,
      expiresAt: '2027-01-05T00:00:00.000Z',
    }),
  )
  vi.stubGlobal('fetch', fetch)
  await kioskSession('dojo', 'a'.repeat(43))
  expect(fetch).toHaveBeenCalledWith(
    '/api/kiosk/session?branchId=dojo',
    expect.objectContaining({
      credentials: 'same-origin',
      cache: 'no-store',
      method: 'POST',
      body: JSON.stringify({ credential: 'a'.repeat(43) }),
    }),
  )
})
it('다른 지점과 DB 실패를 연결 성공으로 표시하지 않는다', async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({
        id: 'device',
        branchId: 'other',
        name: '태블릿',
        version: 2,
        expiresAt: '2027-01-05T00:00:00.000Z',
      }),
    )
    .mockResolvedValueOnce(Response.json({ code: 'DATABASE_UNAVAILABLE' }, { status: 503 }))
  vi.stubGlobal('fetch', fetch)
  await expect(kioskSession('dojo')).rejects.toThrow()
  await expect(kioskSession('dojo')).rejects.toMatchObject({ status: 503 })
})
