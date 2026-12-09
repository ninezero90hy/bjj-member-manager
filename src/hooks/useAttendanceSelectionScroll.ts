import { useCallback, useLayoutEffect, useRef } from 'react'

function remainingDocumentScroll(root: Element) {
  return Math.max(0, root.scrollHeight - root.clientHeight - root.scrollTop)
}

/** 상세가 짧아져도 선택 당시의 문서 스크롤 위치를 유지한다. */
export function useAttendanceSelectionScroll(active: boolean, revision: number) {
  const spaceRef = useRef<HTMLDivElement>(null)
  const workspaceRef = useRef<HTMLDivElement>(null)

  const trimUnusedSpace = useCallback(() => {
    const space = spaceRef.current
    const workspace = workspaceRef.current
    const root = document.scrollingElement
    if (!space || !space.style.minHeight || !workspace || !root) return

    const minimumHeight = Number.parseFloat(space.style.minHeight)
    const neededHeight = minimumHeight - remainingDocumentScroll(root)
    if (root.scrollTop <= 0 || neededHeight <= workspace.getBoundingClientRect().height) {
      space.style.minHeight = ''
      return
    }
    if (neededHeight < minimumHeight) space.style.minHeight = `${neededHeight}px`
  }, [])

  useLayoutEffect(() => {
    const space = spaceRef.current
    if (!active || !space) return

    window.addEventListener('scroll', trimUnusedSpace, { passive: true })
    window.addEventListener('resize', trimUnusedSpace)
    return () => {
      window.removeEventListener('scroll', trimUnusedSpace)
      window.removeEventListener('resize', trimUnusedSpace)
      space.style.minHeight = ''
    }
  }, [active, revision, trimUnusedSpace])

  function reserveBeforeSelection() {
    const space = spaceRef.current
    const root = document.scrollingElement
    if (!active || !space || !root || root.scrollTop <= 0) return

    const neededHeight = space.getBoundingClientRect().height - remainingDocumentScroll(root)
    if (neededHeight > 0) space.style.minHeight = `${neededHeight}px`
  }

  return { spaceRef, workspaceRef, reserveBeforeSelection, trimUnusedSpace }
}
