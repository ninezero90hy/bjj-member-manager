import { expect, test, type Page } from '@playwright/test'

const DEFAULT_MANIFEST = '/pwa/manifest.webmanifest'
const TAB_ICON = '/favicon-64.png'
const APPLE_ICON = '/pwa/mat-apple-180.png'
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
const INSTALL_ICONS = [
  { src: '/pwa/mat-any-192.png', size: 192, purpose: 'any' },
  { src: '/pwa/mat-any-512.png', size: 512, purpose: 'any' },
  { src: '/pwa/mat-maskable-512.png', size: 512, purpose: 'maskable' },
]
const MANIFEST_CASES = [
  { name: 'MAT 도장 관리', shortName: 'MAT', slug: '' },
  { name: 'MAT 수원점 출석', shortName: 'MAT 수원점', slug: 'suwon' },
  { name: 'MAT 광주점 출석', shortName: 'MAT 광주점', slug: 'gwangju' },
  { name: 'MAT 성남점 출석', shortName: 'MAT 성남점', slug: 'seongnam' },
]

async function expectWhiteTheme(page: Page) {
  const theme = page.locator('meta[name="theme-color"]')
  await expect(theme).toHaveCount(1)
  await expect(theme).toHaveAttribute('content', '#ffffff')
  await expect(theme).not.toHaveAttribute('media')
}

for (const colorScheme of ['light', 'dark'] as const) {
  test.describe(`${colorScheme} 모드의 흰색 테마`, () => {
    test.use({ colorScheme })

    for (const { name, shortName, slug } of MANIFEST_CASES) {
      test(`PWA ${name}의 설치 계약과 Chromium 파싱을 유지한다`, async ({ page }) => {
        const startUrl = slug ? `/kiosk/${slug}` : '/kiosk'
        const manifestPath = slug ? `/pwa/kiosk-${slug}.webmanifest` : DEFAULT_MANIFEST
        await page.goto(startUrl)
        await expectWhiteTheme(page)
        await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('href', manifestPath)
        const response = await page.request.get(manifestPath)
        expect(response.status()).toBe(200)
        expect(response.headers()['content-type']).toContain('json')
        expect(await response.json()).toEqual({
          id: slug ? startUrl : '/',
          start_url: startUrl,
          scope: '/',
          name,
          short_name: shortName,
          description: 'MAT 도장 회원 관리와 출석',
          lang: 'ko',
          display: 'standalone',
          orientation: 'any',
          theme_color: '#ffffff',
          background_color: '#edf3ef',
          prefer_related_applications: false,
          icons: INSTALL_ICONS.map(({ src, size, purpose }) => ({
            src,
            sizes: `${size}x${size}`,
            type: 'image/png',
            purpose,
          })),
        })
        const protocol = await page.context().newCDPSession(page)
        await protocol.send('Page.enable')
        expect(await protocol.send('Page.getAppManifest')).toMatchObject({
          url: new URL(manifestPath, page.url()).href,
          errors: [],
        })
        await protocol.detach()
        await page.reload()
        await expectWhiteTheme(page)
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

    test('PWA 직접 진입과 실제 SPA 지점 전환에서 흰색 테마와 설치 정보를 유지한다', async ({
      page,
    }) => {
      await page.goto('/kiosk')
      await expectWhiteTheme(page)
      await page.getByRole('link', { name: '수원점', exact: true }).click()
      await expect(page.locator('link[rel="manifest"]')).toHaveAttribute(
        'href',
        '/pwa/kiosk-suwon.webmanifest',
      )
      await expectWhiteTheme(page)
      await page.reload()
      await expectWhiteTheme(page)
      await expect(page.locator('link[rel="manifest"]')).toHaveAttribute(
        'href',
        '/pwa/kiosk-suwon.webmanifest',
      )

      const initialDocument = await page.evaluateHandle(() => document)
      await page.getByRole('link', { name: '관리자 화면으로 돌아가기' }).click()
      await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('href', DEFAULT_MANIFEST)
      await expectWhiteTheme(page)
      for (const slug of ['gwangju', 'seongnam', 'suwon']) {
        await page.getByRole('combobox', { name: '관리 지점' }).selectOption(slug)
        await expect(page).toHaveURL(new RegExp(`/admin/${slug}$`))
        await expectWhiteTheme(page)
        await page.getByRole('link', { name: '태블릿 화면', exact: true }).click()
        await expect(page.locator('link[rel="manifest"]')).toHaveAttribute(
          'href',
          `/pwa/kiosk-${slug}.webmanifest`,
        )
        await expectWhiteTheme(page)
        await page.getByRole('link', { name: '관리자 화면으로 돌아가기' }).click()
        await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('href', DEFAULT_MANIFEST)
        await expectWhiteTheme(page)
      }
      expect(
        await initialDocument.evaluate((originalDocument) => originalDocument === document),
      ).toBe(true)
      await initialDocument.dispose()

      for (const path of ['/kiosk/unknown', '/admin', '/login']) {
        await page.goto(path)
        await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('href', DEFAULT_MANIFEST)
        await expectWhiteTheme(page)
      }
    })
  })
}

async function expectPng(page: Page, path: string, size: number) {
  const response = await page.request.get(path)
  expect(response.status()).toBe(200)
  expect(response.headers()['content-type']).toContain('image/png')
  const bytes = await response.body()
  expect(bytes.subarray(0, 8)).toEqual(PNG_SIGNATURE)
  expect(bytes.readUInt32BE(16)).toBe(size)
  expect(bytes.readUInt32BE(20)).toBe(size)
}

test('탭은 제공 ICO·투명 PNG를 연결하고 설치 PNG는 흰색 불투명 배경을 사용한다', async ({
  page,
}) => {
  await page.goto('/kiosk')
  await expect(page.locator('link[rel="icon"][href="/favicon.ico"]')).toHaveAttribute(
    'sizes',
    '16x16 32x32 48x48',
  )
  await expect(page.locator('link[rel="icon"][href="/favicon-64.png"]')).toHaveAttribute(
    'sizes',
    '64x64',
  )
  await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute('href', APPLE_ICON)
  await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute('sizes', '180x180')

  const response = await page.request.get('/favicon.ico')
  expect(response.status()).toBe(200)
  expect(response.headers()['content-type']).toMatch(/^image\/(?:vnd\.microsoft\.icon|x-icon)\b/)
  const ico = await response.body()
  expect(ico.subarray(0, 6)).toEqual(Buffer.from([0, 0, 1, 0, 3, 0]))
  for (const [index, size] of [16, 32, 48].entries()) {
    const entry = 6 + index * 16
    expect([ico[entry], ico[entry + 1]]).toEqual([size, size])
  }
  for (const { src, size } of [
    { src: TAB_ICON, size: 64 },
    ...INSTALL_ICONS,
    { src: APPLE_ICON, size: 180 },
  ]) {
    await expectPng(page, src, size)
    const pixels = await page.evaluate(
      async ({ src, size }) => {
        const image = new Image()
        image.src = src
        await image.decode()
        const canvas = document.createElement('canvas')
        canvas.width = size
        canvas.height = size
        const context = canvas.getContext('2d')
        if (!context) throw new Error('아이콘 픽셀을 검사할 수 없습니다.')
        context.drawImage(image, 0, 0)
        const { data } = context.getImageData(0, 0, size, size)
        const opaque = data.every((channel, index) => index % 4 !== 3 || channel === 255)
        const whiteEdge = [
          context.getImageData(0, 0, size, 1),
          context.getImageData(0, size - 1, size, 1),
          context.getImageData(0, 0, 1, size),
          context.getImageData(size - 1, 0, 1, size),
        ].every(({ data }) => data.every((channel) => channel === 255))
        const clearCorners = [
          context.getImageData(0, 0, 1, 1),
          context.getImageData(size - 1, 0, 1, 1),
          context.getImageData(0, size - 1, 1, 1),
          context.getImageData(size - 1, size - 1, 1, 1),
        ].every(({ data }) => data[3] === 0)
        const hasVisiblePixels = data.some((channel, index) => index % 4 === 3 && channel > 0)
        return {
          opaque,
          whiteEdge,
          hasMark: data.some((channel) => channel < 255),
          clearCorners,
          hasVisiblePixels,
        }
      },
      { src, size },
    )
    if (src === TAB_ICON) {
      expect(pixels, src).toMatchObject({ clearCorners: true, hasVisiblePixels: true })
      continue
    }
    expect(pixels, src).toMatchObject({ opaque: true, whiteEdge: true, hasMark: true })
  }
  await expectPng(page, '/pwa/icon-192.png', 192)
  await expectPng(page, '/pwa/icon-512.png', 512)
})
