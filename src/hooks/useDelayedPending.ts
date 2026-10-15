import { useEffect, useState } from 'react'

const LOADING_INDICATOR_DELAY_MS = 180

/** 짧은 요청은 표시를 생략하고 완료·취소·화면 해제 때 대기 타이머를 정리한다. */
export function useDelayedPending(pending: boolean) {
  const [state, setState] = useState({ pending, visible: false })
  if (state.pending !== pending) setState({ pending, visible: false })
  useEffect(() => {
    if (!pending) return
    const timeout = setTimeout(
      () => setState({ pending: true, visible: true }),
      LOADING_INDICATOR_DELAY_MS,
    )
    return () => clearTimeout(timeout)
  }, [pending])
  return pending && state.visible
}
