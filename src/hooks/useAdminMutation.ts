import { useEffect, useRef, useState } from 'react'
import { useAdminAuth } from './useAdminAuth'
import { AdminAuthError, requiresAdminSessionRefresh } from '../services/adminAuth'

type Mutation = (
  key: string,
  csrf: string,
  version: number,
  signal: AbortSignal,
) => Promise<unknown>

/** 불명확한 쓰기는 최초 입력 함수와 키를 유지하고 확정 거절·성공 또는 화면 이동 때 정리한다. */
export function useAdminMutation() {
  const { session, refreshSession } = useAdminAuth()
  const pending = useRef<{ key: string; execute: Mutation } | undefined>(undefined)
  const controller = useRef<AbortController | undefined>(undefined)
  const [state, setState] = useState({ busy: false, locked: false, error: '' })
  useEffect(() => () => controller.current?.abort(), [])
  async function submit(execute?: Mutation): Promise<boolean> {
    if (!session || controller.current) return false
    if (!pending.current && execute) pending.current = { key: crypto.randomUUID(), execute }
    const pendingRequest = pending.current
    if (!pendingRequest) return false
    const operation = new AbortController()
    controller.current = operation
    setState({ busy: true, locked: true, error: '' })
    try {
      await pendingRequest.execute(
        pendingRequest.key,
        session.csrfToken,
        session.admin.version,
        operation.signal,
      )
      if (operation.signal.aborted) return false
      pending.current = undefined
      setState({ busy: false, locked: false, error: '' })
      return true
    } catch (error: unknown) {
      if (operation.signal.aborted) return false
      if (error instanceof RangeError) {
        pending.current = undefined
        setState({ busy: false, locked: false, error: '입력을 확인해주세요.' })
        return false
      }
      if (requiresAdminSessionRefresh(error)) {
        pending.current = undefined
        setState({ busy: false, locked: false, error: '관리자 권한을 다시 확인해주세요.' })
        void refreshSession()
        return false
      }
      if (error instanceof AdminAuthError && [400, 404, 409].includes(error.status)) {
        pending.current = undefined
        setState({
          busy: false,
          locked: false,
          error:
            error.status === 409
              ? '다른 변경이 반영됐습니다. 최신 정보를 다시 불러온 뒤 확인해주세요.'
              : '입력을 확인해주세요.',
        })
        return false
      }
      setState({
        busy: false,
        locked: true,
        error: '저장 결과가 확정되지 않았습니다. 같은 요청으로 다시 확인해주세요.',
      })
      return false
    } finally {
      controller.current = undefined
    }
  }
  return { ...state, submit }
}
