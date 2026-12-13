import { expect, test } from '@playwright/test'

const routes = [
  { url: '/admin/suwon', heading: '도장 현황' },
  { url: '/admin/suwon/members', heading: '회원 관리' },
  { url: '/admin/suwon/members/fixture-suwon-active', heading: '가상 정상' },
  { url: '/admin/suwon/attendance', heading: '출석 기록' },
  { url: '/admin/suwon/settings', heading: '기본 설정' },
  { url: '/admin/suwon/development', heading: '개발 기능' },
]

for (const viewport of [
  { width: 2560, height: 1440, padding: 28 },
  { width: 1920, height: 929, padding: 28 },
  { width: 1280, height: 800, padding: 28 },
  { width: 1025, height: 800, padding: 26 },
  { width: 1024, height: 800, padding: 26 },
  { width: 768, height: 1024, padding: 26 },
  { width: 390, height: 844, padding: 18 },
  { width: 320, height: 720, padding: 18 },
]) {
  test(`관리자 공통 본문이 가용 폭을 사용한다 ${viewport.width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize(viewport)
    for (const route of routes) {
      await page.goto(route.url)
      const main = page.getByRole('main')
      await expect(main.getByRole('heading', { name: route.heading, exact: true })).toBeVisible()
      const geometry = await main.evaluate((element) => {
        const content = element.getBoundingClientRect()
        const panel = element.parentElement?.getBoundingClientRect()
        if (!panel) throw new Error('공통 관리자 본문을 찾을 수 없습니다.')
        const { paddingLeft, paddingRight } = getComputedStyle(element)
        return {
          leftGap: content.left - panel.left,
          rightGap: panel.right - content.right,
          paddingLeft,
          paddingRight,
          documentOverflow: document.documentElement.scrollWidth - window.innerWidth,
        }
      })
      expect(geometry, route.url).toEqual({
        leftGap: 0,
        rightGap: 0,
        paddingLeft: `${viewport.padding}px`,
        paddingRight: `${viewport.padding}px`,
        documentOverflow: expect.any(Number),
      })
      expect(geometry.documentOverflow, route.url).toBeLessThanOrEqual(0)
      if (route.heading === '가상 정상' && [1920, 390].includes(viewport.width)) {
        await main.screenshot({ path: testInfo.outputPath(`member-detail-${viewport.width}.png`) })
      }
    }
  })
}
