import { useLayoutEffect, useRef } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { parseMemberSort, type MemberSort } from '../domain/memberSort'
import { beginMemberFilterNavigation } from '../services/adminInPageNavigation'

export function useMemberSort() {
  const location = useLocation()
  const navigate = useNavigate()
  const query = new URLSearchParams(location.search)
  const sort = query.getAll('sort').length === 1 ? parseMemberSort(query.get('sort')) : 'default'
  const previousFocus = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    function remember(event: FocusEvent) {
      previousFocus.current = event.target instanceof HTMLElement ? event.target : null
    }
    function clearAfterBlur() {
      queueMicrotask(() => {
        if (document.activeElement === document.body) previousFocus.current = null
      })
    }
    document.addEventListener('focusin', remember)
    document.addEventListener('focusout', clearAfterBlur)
    return () => {
      document.removeEventListener('focusin', remember)
      document.removeEventListener('focusout', clearAfterBlur)
    }
  }, [])
  useLayoutEffect(() => {
    const previous = previousFocus.current
    if (previous?.isConnected && document.activeElement === document.body)
      previous.focus({ preventScroll: true })
  }, [sort])
  function setSort(next: MemberSort) {
    const query = new URLSearchParams(location.search)
    query.delete('sort')
    if (next !== 'default') query.set('sort', next)
    const search = query.size ? `?${query}` : ''
    const state = beginMemberFilterNavigation(location.pathname, search)
    void navigate({ search }, { preventScrollReset: true, state })
  }
  return { sort, setSort }
}
