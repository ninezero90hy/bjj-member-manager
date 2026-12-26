import { useLayoutEffect, type RefObject } from 'react'

import { MINIMUM_ADMIN_LIST_HEIGHT } from './useAdminListBudget'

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
      const height =
        window.innerHeight -
        (region.getBoundingClientRect().top + window.scrollY) -
        footer.getBoundingClientRect().height -
        after
      if (height < MINIMUM_ADMIN_LIST_HEIGHT) {
        region.style.removeProperty('--member-results-height')
        return
      }
      const next = `${height}px`
      if (region.style.getPropertyValue('--member-results-height') !== next)
        region.style.setProperty('--member-results-height', next)
    }
    let resizeFrame = 0
    const observer = new ResizeObserver(() => {
      window.cancelAnimationFrame(resizeFrame)
      resizeFrame = window.requestAnimationFrame(update)
    })
    for (const element of [main, footer, ...main.querySelectorAll('.page-heading, .toolbar')])
      observer.observe(element)
    window.addEventListener('resize', update)
    update()
    return () => {
      observer.disconnect()
      window.cancelAnimationFrame(resizeFrame)
      window.removeEventListener('resize', update)
      // 효과 재연결 중 높이를 해제하면 복원한 표 scrollTop이 0으로 축소된다.
      // 높이 값은 이 결과 DOM에만 속하며 모바일 전환 또는 DOM 제거 때 사라진다.
    }
  }, [regionRef])
}
