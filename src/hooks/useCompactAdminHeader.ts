import { useSyncExternalStore } from 'react'

const COMPACT_ADMIN_HEADER_QUERY = '(max-width: 760px)'

function subscribeToViewport(onChange: () => void) {
  const media = window.matchMedia(COMPACT_ADMIN_HEADER_QUERY)
  media.addEventListener('change', onChange)
  return () => media.removeEventListener('change', onChange)
}

/** 모바일 헤더와 PC 탐색을 동시에 렌더하지 않고 같은 폭 기준으로 전환한다. */
export function useCompactAdminHeader() {
  return useSyncExternalStore(
    subscribeToViewport,
    () => window.matchMedia(COMPACT_ADMIN_HEADER_QUERY).matches,
    () => false,
  )
}
