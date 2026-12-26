import { useLayoutEffect, useRef } from 'react'

// 44px 표 머리글과 첫 행을 함께 볼 수 있는 높이다.
export const MINIMUM_ADMIN_LIST_HEIGHT = 88
const LIST_HEIGHT = '--admin-list-height'
const LIST_SELECTOR = '[data-admin-list-fit]'

function bottomSpacing(group: HTMLElement, main: HTMLElement) {
  let pixels = 0
  for (let element: HTMLElement | null = group; element; element = element.parentElement) {
    const style = getComputedStyle(element)
    if (element !== group)
      pixels += Number.parseFloat(style.paddingBottom) + Number.parseFloat(style.borderBottomWidth)
    pixels += Number.parseFloat(style.marginBottom)
    if (element === main) return pixels
  }
  return pixels
}

function setListHeight(list: HTMLElement, height?: number) {
  if (height === undefined) {
    list.style.removeProperty(LIST_HEIGHT)
    return
  }
  const value = `${height}px`
  if (list.style.getPropertyValue(LIST_HEIGHT) !== value) list.style.setProperty(LIST_HEIGHT, value)
}

function minimumListHeight(list: HTMLElement) {
  if (getComputedStyle(list).getPropertyValue('--admin-list-row-layout').trim() !== 'card')
    return MINIMUM_ADMIN_LIST_HEIGHT

  // 카드가 여러 줄이면 이름부터 마지막 항목까지 한 카드가 모두 보여야 한다.
  return Array.from(list.querySelectorAll('tbody tr')).reduce(
    (height, row) => Math.max(height, Math.ceil(row.getBoundingClientRect().height)),
    MINIMUM_ADMIN_LIST_HEIGHT,
  )
}

/** 목록 묶음의 기존 제목·패딩·바닥글을 제외한 높이를 긴 목록에 배분한다. */
export function useAdminListBudget(
  enabled: boolean,
  getMinimumHeight: (list: HTMLElement) => number = minimumListHeight,
) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const group = ref.current
    const main = group?.closest('main')
    if (!enabled || !group || !main) return
    const footer = main.parentElement?.querySelector(':scope > .footer')
    const compact = window.matchMedia('(max-width: 760px)')

    const fit = () => {
      const lists = Array.from(group.querySelectorAll<HTMLElement>(LIST_SELECTOR)).filter(
        (list) => list.getClientRects().length > 0,
      )
      if (!lists.length) return
      if (compact.matches) {
        lists.forEach((list) => setListHeight(list))
        return
      }
      const groupHeight = group.getBoundingClientRect()
      const groupStyle = getComputedStyle(group)
      const parallel = groupStyle.getPropertyValue('--admin-lists-parallel').trim() === '1'
      const referenceViewportHeight =
        Number.parseFloat(groupStyle.getPropertyValue('--admin-list-reference-viewport-height')) ||
        0
      const heights = lists.map((list) => list.getBoundingClientRect().height)
      const listSpace = parallel
        ? Math.max(...heights)
        : heights.reduce((sum, height) => sum + height, 0)
      const availableHeight = Math.floor(
        Math.max(window.innerHeight, referenceViewportHeight) -
          (groupHeight.bottom + window.scrollY) -
          bottomSpacing(group, main) -
          (footer?.getBoundingClientRect().height ?? 0) +
          listSpace,
      )
      if (parallel) {
        const room = Math.max(availableHeight, ...lists.map(getMinimumHeight))
        lists.forEach((list) => setListHeight(list, room))
        return
      }

      // 짧은 목록에 빈 높이를 배정하지 않고 남는 공간을 다른 목록에서 사용한다.
      const ordered = lists
        .map((list) => {
          const height = list.scrollHeight + list.offsetHeight - list.clientHeight
          return { list, height, minimum: Math.min(height, getMinimumHeight(list)) }
        })
        .sort((a, b) => a.height - b.height)
      let remainingMinimum = ordered.reduce((sum, { minimum }) => sum + minimum, 0)
      let remaining = Math.max(availableHeight, remainingMinimum)
      ordered.forEach(({ list, height, minimum }, index) => {
        remainingMinimum -= minimum
        const share = Math.floor(remaining / (ordered.length - index))
        const allocation = Math.max(minimum, Math.min(share, remaining - remainingMinimum))
        setListHeight(list, allocation)
        remaining -= Math.min(allocation, height)
      })
    }

    let frame = 0
    function schedule() {
      window.cancelAnimationFrame(frame)
      frame = window.requestAnimationFrame(fit)
    }
    const resize = new ResizeObserver(schedule)
    const mutations = new MutationObserver(fit)
    for (const element of [
      main,
      group,
      footer,
      ...main.querySelectorAll('.page-heading, .stats-grid, .account-page-header'),
    ]) {
      if (element) resize.observe(element)
    }
    mutations.observe(main, { childList: true, subtree: true, attributeFilter: ['hidden'] })
    window.addEventListener('resize', schedule)
    fit()
    return () => {
      resize.disconnect()
      mutations.disconnect()
      window.cancelAnimationFrame(frame)
      window.removeEventListener('resize', schedule)
      group.querySelectorAll<HTMLElement>(LIST_SELECTOR).forEach((list) => setListHeight(list))
    }
  }, [enabled, getMinimumHeight])
  return ref
}
