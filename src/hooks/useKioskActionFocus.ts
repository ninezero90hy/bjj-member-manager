import { useLayoutEffect, useRef } from 'react'

/** 전환한 화면의 실행 가능한 첫 동작에 한 번만 초점을 둔다. */
export function useKioskActionFocus<Element extends HTMLElement>(stage: string, ready = true) {
  const action = useRef<Element>(null)
  const previous = useRef<{ stage: string; focused: boolean }>({ stage, focused: false })
  useLayoutEffect(() => {
    if (previous.current.stage !== stage) previous.current = { stage, focused: false }
    if (!ready || previous.current.focused || !action.current) return
    action.current.focus()
    previous.current.focused = true
  }, [stage, ready])
  return action
}
