import { expect, type Locator } from '@playwright/test'
import { contrastRatio } from './colorContrast.js'

/** 프로그램 초점과 키보드 초점에 동일한 단일 2px 링이 표시되는지 확인한다. */
export async function expectKioskRing(target: Locator, ring = 'rgb(0, 102, 255)') {
  await expect(target).toBeFocused()
  const appearance = await target.evaluate((element) => {
    const card = element.closest('.kiosk-card') ?? element.closest('.kiosk-page')
    if (!card) throw new Error('키오스크 표면 확인 실패')
    const style = getComputedStyle(element)
    return {
      outlineStyle: style.outlineStyle,
      shadow: style.boxShadow,
      background: getComputedStyle(card).backgroundColor,
    }
  })
  expect(appearance.outlineStyle).toBe('none')
  expect(appearance.shadow).toBe(`rgb(255, 255, 255) 0px 0px 0px 2px, ${ring} 0px 0px 0px 4px`)
  expect(contrastRatio(ring, appearance.background)).toBeGreaterThanOrEqual(3)
}
