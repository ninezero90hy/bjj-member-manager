import { expect, test } from '@playwright/test'
import { branches } from '../../src/config/branches.ts'

for (const branch of branches) {
  test(`PWA ${branch.name} 설치 정보는 해당 지점으로 재실행하고 실제 PNG 아이콘을 제공한다`, async ({
    page,
  }) => {
    await page.goto(`/kiosk/${branch.slug}`)
    const manifestPath = `/pwa/kiosk-${branch.slug}.webmanifest`
    await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('href', manifestPath)
    const response = await page.request.get(manifestPath)
    expect(response.status()).toBe(200)
    expect(response.headers()['content-type']).toContain('json')
    const manifest: unknown = await response.json()
    expect(manifest).toMatchObject({
      id: `/kiosk/${branch.slug}`,
      start_url: `/kiosk/${branch.slug}`,
      scope: '/',
      name: `MAT ${branch.name} 출석`,
      display: 'standalone',
      orientation: 'any',
      prefer_related_applications: false,
      icons: [
        { src: '/pwa/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
        { src: '/pwa/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' },
      ],
    })
    const protocol = await page.context().newCDPSession(page)
    await protocol.send('Page.enable')
    const browserManifest: unknown = await protocol.send('Page.getAppManifest')
    expect(browserManifest).toMatchObject({
      url: new URL(manifestPath, page.url()).href,
      errors: [],
    })
    await protocol.detach()
    for (const size of [192, 512]) {
      const icon = await page.request.get(`/pwa/icon-${size}.png`)
      expect(icon.status()).toBe(200)
      expect(icon.headers()['content-type']).toContain('image/png')
      const bytes = await icon.body()
      expect(bytes.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
      expect(bytes.readUInt32BE(16)).toBe(size)
      expect(bytes.readUInt32BE(20)).toBe(size)
    }
    await page.reload()
    await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('href', manifestPath)
    expect(await page.evaluate(() => window.isSecureContext)).toBe(true)
    expect(
      await page.evaluate(() =>
        navigator.serviceWorker.getRegistrations().then((entries) => entries.length),
      ),
    ).toBe(0)
    expect(await page.evaluate(() => caches.keys())).toEqual([])
  })
}

test('PWA 지점 전환·잘못된 지점·관리자 이동은 현재 설치 정보를 갱신하고 공개 시작 주소만 사용한다', async ({
  page,
}) => {
  await page.goto('/kiosk/suwon')
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute(
    'href',
    '/pwa/kiosk-suwon.webmanifest',
  )
  await page.getByRole('link', { name: '관리자 화면으로 돌아가기' }).click()
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute(
    'href',
    '/pwa/manifest.webmanifest',
  )
  await page.goto('/kiosk/gwangju')
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute(
    'href',
    '/pwa/kiosk-gwangju.webmanifest',
  )
  await page.goto('/kiosk/unknown')
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute(
    'href',
    '/pwa/manifest.webmanifest',
  )
  await page.goto('/admin')
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute(
    'href',
    '/pwa/manifest.webmanifest',
  )
  const response = await page.request.get('/pwa/manifest.webmanifest')
  const manifest: unknown = await response.json()
  expect(manifest).toMatchObject({ id: '/', start_url: '/kiosk', display: 'standalone' })
})
