import { useLayoutEffect, type RefObject } from 'react'

const MINIMUM_MEMBER_RESULTS_HEIGHT = 88

/** 검색·상품·상태 툴바 아래부터 기존 하단 여백까지 회원 결과 공간을 확보한다. */
export function useMemberDirectoryHeight(regionRef: RefObject<HTMLDivElement | null>) {
  useLayoutEffect(() => {
    const region = regionRef.current
    const panel = region?.closest('.panel')
    const main = region?.closest('main')
    const footer = main?.parentElement?.querySelector('footer')
    if (!region || !panel || !main || !footer) return
    const update = () => {
      if (window.matchMedia('(max-width: 760px)').matches) {
        region.style.removeProperty('--member-results-height')
        return
      }
      const style = getComputedStyle(panel)
      const after =
        Number.parseFloat(style.paddingBottom) +
        Number.parseFloat(style.borderBottomWidth) +
        Number.parseFloat(style.marginBottom) +
        Number.parseFloat(getComputedStyle(main).paddingBottom)
      // 낮은 창에서도 표 머리글과 한 행에 접근할 최소 공간은 문서 흐름에 남긴다.
      const height = Math.max(
        MINIMUM_MEMBER_RESULTS_HEIGHT,
        window.innerHeight -
          (region.getBoundingClientRect().top + window.scrollY) -
          footer.getBoundingClientRect().height -
          after,
      )
      const next = `${height}px`
      if (region.style.getPropertyValue('--member-results-height') !== next)
        region.style.setProperty('--member-results-height', next)
    }
    const observer = new ResizeObserver(update)
    for (const element of [main, footer, ...main.querySelectorAll('.page-heading, .toolbar')])
      observer.observe(element)
    window.addEventListener('resize', update)
    update()
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', update)
      region.style.removeProperty('--member-results-height')
    }
  }, [regionRef])
}
