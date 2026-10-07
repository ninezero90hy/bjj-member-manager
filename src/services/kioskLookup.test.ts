import { afterEach, expect, it, vi } from 'vitest'
import { lookupRegisteredKiosk, selectRegisteredKiosk } from './kioskLookup'
const TOKEN = 'a'.repeat(43)
afterEach(() => vi.restoreAllMocks())
it('번호와 토큰을 POST 본문에만 보내고 no-store·동일 출처 쿠키를 사용한다', async () => {
  const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    Response.json({
      outcome: 'choose',
      candidates: [{ displayName: '가**원', selectionToken: TOKEN }],
    }),
  )
  await lookupRegisteredKiosk('rouge-suwon', '0007')
  expect(fetcher).toHaveBeenCalledWith(
    '/api/kiosk/member-lookups?branchId=rouge-suwon',
    expect.objectContaining({
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      body: JSON.stringify({ lastFour: '0007' }),
    }),
  )
  fetcher.mockResolvedValue(
    Response.json({
      displayName: '가**원',
      today: '2026-10-07',
      status: 'none',
      productName: null,
      endDate: null,
      remainingDays: 0,
    }),
  )
  await selectRegisteredKiosk('rouge-suwon', TOKEN)
  expect(fetcher).toHaveBeenLastCalledWith(
    '/api/kiosk/member-selections?branchId=rouge-suwon',
    expect.objectContaining({ body: JSON.stringify({ selectionToken: TOKEN }) }),
  )
})
it('서버 오류의 민감한 원문을 표시하지 않고 실패 유형을 보존한다', async () => {
  const fetcher = vi.spyOn(globalThis, 'fetch')
  for (const status of [401, 429, 409, 503]) {
    fetcher.mockResolvedValue(Response.json({ message: '민감한 서버 원문' }, { status }))
    await expect(lookupRegisteredKiosk('rouge-suwon', '1001')).rejects.toMatchObject({ status })
    await expect(lookupRegisteredKiosk('rouge-suwon', '1001')).rejects.not.toMatchObject({
      message: '민감한 서버 원문',
    })
  }
})
