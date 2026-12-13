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
it.each([
  [401, 'DEVICE_UNAUTHORIZED', '기기 연결이 해제됐거나 만료됐습니다. 관리자에게 확인해주세요.'],
  [429, 'KIOSK_RATE_LIMITED', '조회가 너무 잦습니다. 잠시 후 다시 입력해주세요.'],
  [409, 'LOOKUP_CHANGED', '선택이 만료됐거나 회원 정보가 변경됐습니다. 다시 입력해주세요.'],
  [503, 'DATABASE_UNAVAILABLE', '회원 정보를 확인하지 못했습니다. 다시 시도해주세요.'],
])('키오스크 오류 %s는 서버 원문 대신 유형별 안내를 반환한다', async (status, code, message) => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    Response.json({ code, message: '서버 상세 오류' }, { status }),
  )
  await expect(lookupRegisteredKiosk('rouge-suwon', '1001')).rejects.toMatchObject({
    code: 'KIOSK_REQUEST_FAILED',
    status,
    message,
  })
})
