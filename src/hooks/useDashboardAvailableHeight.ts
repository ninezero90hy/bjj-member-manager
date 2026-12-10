import { useLayoutEffect, useRef } from 'react'

/** 현황 목록의 시작 위치와 실제 바닥글 높이로 이 화면의 가용 공간만 전달한다. */
export function useDashboardAvailableHeight(ready: boolean) {
  const panelRef = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const panel = panelRef.current
    const main = panel?.closest('main')
    const footer = main?.parentElement?.querySelector('footer')
    const list = panel?.querySelector<HTMLElement>('.dashboard-expiry-scroll')
    if (!panel || !main || !footer || !list) return
    const update = () => {
      if (window.matchMedia('(max-width: 760px)').matches) {
        panel.style.removeProperty('--dashboard-list-height')
        return
      }
      const panelStyle = getComputedStyle(panel)
      const afterList =
        Number.parseFloat(panelStyle.paddingBottom) +
        Number.parseFloat(panelStyle.borderBottomWidth) +
        Number.parseFloat(panelStyle.marginBottom) +
        Number.parseFloat(getComputedStyle(main).paddingBottom)
      const height = Math.max(
        88,
        window.innerHeight -
          (list.getBoundingClientRect().top + window.scrollY) -
          footer.getBoundingClientRect().height -
          afterList,
      )
      const next = `${height}px`
      if (panel.style.getPropertyValue('--dashboard-list-height') !== next)
        panel.style.setProperty('--dashboard-list-height', next)
    }
    const observer = new ResizeObserver(update)
    for (const element of [main, footer, ...main.querySelectorAll('.page-heading, .stats-grid')])
      observer.observe(element)
    window.addEventListener('resize', update)
    update()
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', update)
      panel.style.removeProperty('--dashboard-list-height')
    }
  }, [ready])
  return panelRef
}
