import { INVALID_MEMBER_PHONE } from '../domain/phone'
import { useEffect, useRef, useState } from 'react'
import { useAdminAuth } from './useAdminAuth'
import {
  DUPLICATE_MEMBER_REGISTRATION,
  MEMBER_REGISTRATION_BUSY,
  MemberRegistrationFieldError,
  parseMemberRegistration,
  type MemberRegistration,
  type RegisteredMember,
} from '../domain/memberManagement'
import { memberManagement } from '../services/memberManagement'
import { AdminAuthError, requiresAdminSessionRefresh } from '../services/adminAuth'
import { ProtectedAccessRejected, ProtectedSessionRejected } from '../services/apiRequest'
import type { AdminSaveRetryState } from './useAdminMutation'

const REGISTRATION_REJECTIONS = [DUPLICATE_MEMBER_REGISTRATION, MEMBER_REGISTRATION_BUSY]

type RegistrationError = { message: string; field?: keyof MemberRegistration }

/** 미확정 저장은 정규화한 최초 입력과 동일 키로 재시도하며 화면을 떠나면 요청을 취소한다. */
export function useMemberRegistration(branchId: string) {
  const { session, refreshSession } = useAdminAuth()
  const pending = useRef<{ input: MemberRegistration; key: string } | undefined>(undefined)
  const controller = useRef<AbortController | undefined>(undefined)
  const [state, setState] = useState<{
    locked: boolean
    error?: RegistrationError
    retryState?: AdminSaveRetryState
  }>({ locked: false })
  useEffect(() => () => controller.current?.abort(), [])

  async function submit(input: MemberRegistration): Promise<RegisteredMember | undefined> {
    if (!session || pending.current || controller.current) return
    try {
      pending.current = { input: parseMemberRegistration(input), key: crypto.randomUUID() }
    } catch (error: unknown) {
      const failure =
        error instanceof MemberRegistrationFieldError
          ? { message: error.message, field: error.field }
          : { message: '이름·전화번호·등록일·메모를 확인해주세요.' }
      setState({ locked: false, error: failure })
      return
    }
    return send(false)
  }

  async function retry() {
    if (!state.retryState || state.retryState === 'sending') return
    return send(true)
  }

  async function send(retried: boolean) {
    const request = pending.current
    if (!session || controller.current || !request) return
    const operation = new AbortController()
    controller.current = operation
    setState({ locked: true, retryState: retried ? 'sending' : undefined })
    try {
      const member = await memberManagement.register(
        branchId,
        request.input,
        request.key,
        session.csrfToken,
        session.admin.version,
        operation.signal,
      )
      if (operation.signal.aborted) return
      pending.current = undefined
      setState({ locked: false })
      return member
    } catch (error: unknown) {
      if (operation.signal.aborted) return
      if (error instanceof ProtectedAccessRejected || error instanceof ProtectedSessionRejected) {
        pending.current = undefined
        setState({ locked: false })
        return
      }
      if (requiresAdminSessionRefresh(error)) {
        pending.current = undefined
        setState({ locked: false })
        void refreshSession()
        return
      }
      const rejection =
        error instanceof AdminAuthError && error.status === 409
          ? REGISTRATION_REJECTIONS.find(({ code }) => code === error.code)
          : undefined
      if (rejection) {
        pending.current = undefined
        setState({
          locked: false,
          error: { message: rejection.message, field: 'phone' },
        })
        return
      }
      if (error instanceof AdminAuthError && [400, 404, 409].includes(error.status)) {
        pending.current = undefined
        const errorMessage: RegistrationError =
          error.code === INVALID_MEMBER_PHONE.code
            ? { message: INVALID_MEMBER_PHONE.message, field: 'phone' }
            : { message: '저장 입력을 확인해주세요.' }
        setState({ locked: false, error: errorMessage })
        return
      }
      setState({
        locked: true,
        retryState: retried ? 'failed' : 'needed',
      })
    } finally {
      controller.current = undefined
    }
  }
  function clearFieldError(field: keyof MemberRegistration) {
    setState((current) => {
      if (current.locked || current.error?.field !== field) return current
      return { ...current, error: undefined }
    })
  }

  return { ...state, submit, retry, clearFieldError }
}
