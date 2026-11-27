import { useEffect, useSyncExternalStore } from 'react'
import { useNavigation, useRevalidator } from 'react-router'
import { requestActivity } from '../services/requestActivity'
import { navigationAuthActivity } from '../services/adminNavigationCheck'

/** API와 겹치는 라우터 대기도 기존 전역 표시 하나의 수명에 합친다. */
export function RouterActivity() {
  const navigation = useNavigation()
  const revalidator = useRevalidator()
  const checking = useSyncExternalStore(
    navigationAuthActivity.subscribe,
    navigationAuthActivity.getSnapshot,
  )
  const pending = !checking && (navigation.state !== 'idle' || revalidator.state !== 'idle')
  useEffect(() => {
    if (!pending) return
    return requestActivity.start()
  }, [pending])
  return null
}
