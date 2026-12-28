import { useLayoutEffect, useRef } from 'react'

const PORTRAIT_TOUCH = '(orientation: portrait) and (pointer: coarse) and (hover: none)'

/** 등록 기기의 카드 전체를 같은 배율로 표시하고 기존 문서 흐름을 유지한다. */
export function useKioskCardScale(connected: boolean) {
  const cardRef = useRef<HTMLElement>(null)

  useLayoutEffect(() => {
    const card = cardRef.current
    if (!connected || !card) return
    const portraitTouch = window.matchMedia(PORTRAIT_TOUCH)
    const viewport = window.visualViewport
    let scale = 1
    let verticalShift = 0

    const reset = () => {
      card.style.removeProperty('transform')
      scale = 1
      verticalShift = 0
    }

    const fit = () => {
      if (!portraitTouch.matches) {
        reset()
        return
      }
      if (viewport && Math.abs(viewport.scale - 1) > 0.01) return
      const viewportWidth = Math.min(window.innerWidth, viewport?.width ?? window.innerWidth)
      const viewportHeight = Math.min(window.innerHeight, viewport?.height ?? window.innerHeight)
      const gutter = Number.parseFloat(
        getComputedStyle(card).getPropertyValue('--kiosk-screen-gutter'),
      )
      if (!Number.isFinite(gutter)) return
      const bounds = card.getBoundingClientRect()
      if (!bounds.width || !bounds.height) return
      const fitScale = Math.min(
        ((viewportWidth - 2 * gutter) * scale) / bounds.width,
        ((viewportHeight - 2 * gutter) * scale) / bounds.height,
      )

      // 낮은 화면에서는 글자와 터치 영역을 줄이지 않고 기존 세로 스크롤을 쓴다.
      if (fitScale <= 1) {
        reset()
        return
      }

      // 브라우저 도구 막대로 보이는 영역이 달라져도 카드 중심을 그 영역에 맞춘다.
      const layoutCenter = bounds.top + bounds.height / 2 + window.scrollY - verticalShift
      const fitShift = viewportHeight / 2 - layoutCenter
      if (Math.abs(fitScale - scale) < 0.0001 && Math.abs(fitShift - verticalShift) < 0.01) return
      scale = fitScale
      verticalShift = fitShift
      card.style.transform = `translateY(${verticalShift}px) scale(${scale})`
    }

    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(card, { box: 'border-box' })
    portraitTouch.addEventListener('change', fit)
    window.addEventListener('resize', fit)
    viewport?.addEventListener('resize', fit)
    return () => {
      observer.disconnect()
      portraitTouch.removeEventListener('change', fit)
      window.removeEventListener('resize', fit)
      viewport?.removeEventListener('resize', fit)
      reset()
    }
  }, [connected])

  return cardRef
}
