import { describe, expect, it, vi } from 'vitest'
import { checkLocalSheetsSetup, localSheetsOrigin } from './check-google-sheets-local.ts'

describe('Google 시트 로컬 검증 준비', () => {
  it('원격·자격 증명·경로·쿼리·유사 로컬 주소를 요청 전에 거절한다', async () => {
    const request = vi.fn<typeof fetch>()
    for (const origin of [
      'https://localhost:5173',
      'http://localhost.example:5173',
      'http://example.com',
      'http://user:password@localhost:5173',
      'http://localhost:5173/login',
      'http://localhost:5173/?token=secret',
      'http://localhost:5173/#token',
      'invalid',
    ]) {
      await expect(checkLocalSheetsSetup(origin, request)).rejects.toThrow()
    }
    expect(request).not.toHaveBeenCalled()
    expect(localSheetsOrigin('http://localhost:5175/')).toBe('http://localhost:5175')
    expect(localSheetsOrigin('http://127.0.0.1:5175')).toBe('http://127.0.0.1:5175')
    expect(localSheetsOrigin('http://[::1]:5175')).toBe('http://[::1]:5175')
  })

  it('GET 공개 설정만 읽고 클라이언트 값이나 실제 시트 성공을 출력하지 않는다', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        enabled: true,
        configured: true,
        clientId: 'private-test-client-value',
        extra: 'not-for-output',
      }),
    )
    const result = await checkLocalSheetsSetup('http://localhost:5175', request)
    expect(request).toHaveBeenCalledOnce()
    const [url, options] = request.mock.calls[0]
    expect(String(url)).toBe('http://localhost:5175/api/admin/auth/config')
    expect(options).toMatchObject({
      method: 'GET',
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
    })
    expect(options?.signal).toBeInstanceOf(AbortSignal)
    expect(result.publicConfigurationReady).toBe(true)
    expect(result.actualSheetsExportVerified).toBe(false)
    expect(JSON.stringify(result)).not.toContain('private-test-client-value')
    expect(JSON.stringify(result)).not.toContain('not-for-output')
  })

  it('미설정·잘못된 응답을 준비 완료로 판정하지 않는다', async () => {
    for (const configuration of [
      {},
      { enabled: false, configured: true, clientId: 'value' },
      { enabled: true, configured: false, clientId: 'value' },
      { enabled: 'true', configured: true, clientId: 'value' },
      { enabled: true, configured: true, clientId: ' ' },
      { enabled: true, configured: true, clientId: 123 },
    ]) {
      const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json(configuration))
      expect(
        (await checkLocalSheetsSetup('http://localhost:5175', request)).publicConfigurationReady,
      ).toBe(false)
    }
    for (const response of [
      new Response('private-error', { status: 500 }),
      Response.json(null),
      new Response('bad-json'),
    ]) {
      const request = vi.fn<typeof fetch>().mockResolvedValue(response)
      await expect(checkLocalSheetsSetup('http://localhost:5175', request)).rejects.toThrow()
    }
  })
})
