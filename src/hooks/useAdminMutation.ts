import { useEffect, useRef, useState } from 'react'
import { useAdminAuth } from './useAdminAuth'
import { AdminAuthError, requiresAdminSessionRefresh } from '../services/adminAuth'
import { ProtectedAccessRejected, ProtectedSessionRejected } from '../services/apiRequest'
import { ADMIN_LATEST_LOOKUP_FAILURE, type AdminSaveConflict } from '../domain/adminSaveConflict'

const SAVE_CONFLICT_MESSAGE = '다른 변경이 반영됐습니다. 최신 정보를 다시 불러온 뒤 확인해주세요.'

type CompareLatest = (version: number, signal: AbortSignal) => Promise<boolean | AdminSaveConflict>

export type AdminSaveRetryState = 'needed' | 'sending' | 'failed'

type MutationState = {
  busy: boolean
  locked: boolean
  saveUnconfirmed?: boolean
  error: string
  retryState?: AdminSaveRetryState
  refreshRequired?: boolean
  conflict?: AdminSaveConflict
}

// 호출자가 확정된 저장 거절을 직접 안내했을 때 성공과 구분한다.
export const handledAdminMutationRejection = Symbol('handledAdminMutationRejection')

type Mutation = (
  key: string,
  csrf: string,
  version: number,
  signal: AbortSignal,
) => Promise<unknown>

/** 불명확한 쓰기는 최초 입력 함수와 키를 유지하고 확정 거절·성공 또는 화면 이동 때 정리한다. */
export function useAdminMutation(compareLatest?: CompareLatest) {
  const { session, refreshSession } = useAdminAuth()
  const pending = useRef<
    { key: string; execute: Mutation; compareLatest?: CompareLatest } | undefined
  >(undefined)
  const controller = useRef<AbortController | undefined>(undefined)
  const failedComparison = useRef<{ compare: CompareLatest; versionConflict: boolean } | undefined>(
    undefined,
  )
  const [state, setState] = useState<MutationState>({ busy: false, locked: false, error: '' })
  useEffect(() => () => controller.current?.abort(), [])
  function submit(execute: Mutation): Promise<boolean> {
    if (!session || pending.current || controller.current || state.refreshRequired)
      return Promise.resolve(false)
    pending.current = { key: crypto.randomUUID(), execute, compareLatest }
    return send(false)
  }

  function retry(): Promise<boolean> {
    if (!state.retryState || state.retryState === 'sending') return Promise.resolve(false)
    return send(true)
  }

  async function send(retried: boolean): Promise<boolean> {
    const pendingRequest = pending.current
    if (!session || controller.current || !pendingRequest) return false
    const operation = new AbortController()
    controller.current = operation
    setState({
      busy: true,
      locked: true,
      saveUnconfirmed: true,
      retryState: retried ? 'sending' : undefined,
      error: '',
    })
    try {
      const result = await pendingRequest.execute(
        pendingRequest.key,
        session.csrfToken,
        session.admin.version,
        operation.signal,
      )
      if (operation.signal.aborted) return false
      pending.current = undefined
      setState({ busy: false, locked: false, error: '' })
      return result !== handledAdminMutationRejection
    } catch (error: unknown) {
      if (operation.signal.aborted) return false
      if (error instanceof RangeError) {
        pending.current = undefined
        setState({ busy: false, locked: false, error: '입력을 확인해주세요.' })
        return false
      }
      if (error instanceof ProtectedAccessRejected || error instanceof ProtectedSessionRejected) {
        pending.current = undefined
        setState({ busy: false, locked: false, error: '' })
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
        if (
          pendingRequest.compareLatest &&
          error.status === 409 &&
          (error.code === 'CONFLICT' || error.code === 'VERSION_CONFLICT')
        ) {
          setState({ busy: true, locked: true, error: '' })
          let conflict: AdminSaveConflict | undefined
          try {
            const changed = await pendingRequest.compareLatest(
              session.admin.version,
              operation.signal,
            )
            if (typeof changed === 'string') conflict = changed
            if (typeof changed !== 'string' && (changed || error.code === 'VERSION_CONFLICT'))
              conflict = 'changed'
          } catch (failure) {
            if (operation.signal.aborted) return false
            if (
              failure instanceof ProtectedAccessRejected ||
              failure instanceof ProtectedSessionRejected
            ) {
              setState({ busy: false, locked: false, error: '' })
              return false
            }
            const versionConflict = error.code === 'VERSION_CONFLICT'
            failedComparison.current = { compare: pendingRequest.compareLatest, versionConflict }
            setState({
              busy: false,
              locked: false,
              refreshRequired: true,
              error: versionConflict ? '' : ADMIN_LATEST_LOOKUP_FAILURE,
              conflict: versionConflict ? 'reload-failed' : undefined,
            })
            return false
          }
          if (operation.signal.aborted) return false
          if (conflict) {
            setState({ busy: false, locked: false, error: '', refreshRequired: true, conflict })
            return false
          }
        }
        setState({
          busy: false,
          locked: false,
          error: error.status === 409 ? SAVE_CONFLICT_MESSAGE : '입력을 확인해주세요.',
        })
        return false
      }
      setState({
        busy: false,
        locked: true,
        saveUnconfirmed: true,
        retryState: retried ? 'failed' : 'needed',
        error: '',
      })
      return false
    } finally {
      controller.current = undefined
    }
  }
  function dismissConflict() {
    setState((current) => ({ ...current, conflict: undefined }))
  }
  /** 재조회 실패에 한해 확인을 다시 시도하며 원래 저장은 전송하지 않는다. */
  async function retryConflictLookup(): Promise<boolean> {
    if (controller.current) return false
    const failed = failedComparison.current
    if (!failed) return true
    if (!session) return false
    const operation = new AbortController()
    controller.current = operation
    setState((current) => ({ ...current, busy: true }))
    try {
      const changed = await failed.compare(session.admin.version, operation.signal)
      if (operation.signal.aborted) return false
      failedComparison.current = undefined
      const needsRefresh = !!changed || failed.versionConflict
      let conflict: AdminSaveConflict | undefined
      if (typeof changed === 'string') conflict = changed
      if (changed === true && !failed.versionConflict) conflict = 'changed'
      setState({
        busy: false,
        locked: false,
        error: needsRefresh ? '' : SAVE_CONFLICT_MESSAGE,
        refreshRequired: needsRefresh,
        conflict,
      })
      return !!needsRefresh && failed.versionConflict && typeof changed !== 'string'
    } catch (failure) {
      if (operation.signal.aborted) return false
      const denied =
        failure instanceof ProtectedAccessRejected || failure instanceof ProtectedSessionRejected
      setState((current) => ({
        ...current,
        busy: false,
        error: denied ? '' : ADMIN_LATEST_LOOKUP_FAILURE,
      }))
      return false
    } finally {
      controller.current = undefined
    }
  }

  /** 확정 거절 뒤 후속 조회가 끝나기 전에도 저장 결과는 확정 상태로 알린다. */
  function markDefinitiveRejection() {
    setState((current) => ({ ...current, saveUnconfirmed: false, retryState: undefined }))
  }

  function resetSettled() {
    if (pending.current || controller.current) return
    failedComparison.current = undefined
    setState({ busy: false, locked: false, error: '' })
  }

  return {
    ...state,
    saveUnconfirmed: state.saveUnconfirmed === true,
    submit,
    retry,
    dismissConflict,
    retryConflictLookup,
    markDefinitiveRejection,
    resetSettled,
  }
}
