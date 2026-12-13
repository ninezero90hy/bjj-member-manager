import { useEffect, useRef, useState } from 'react'
import { useAdminAuth } from './useAdminAuth'
import {
  DUPLICATE_MEMBER_REGISTRATION,
  MEMBER_REGISTRATION_BUSY,
  parseMemberRegistration,
  type MemberRegistration,
  type RegisteredMember,
} from '../domain/memberManagement'
import { memberManagement } from '../services/memberManagement'
import { AdminAuthError, requiresAdminSessionRefresh } from '../services/adminAuth'

const REGISTRATION_REJECTIONS = [DUPLICATE_MEMBER_REGISTRATION, MEMBER_REGISTRATION_BUSY]

/** 미확정 저장은 정규화한 최초 입력과 동일 키로 재시도하며 화면을 떠나면 요청을 취소한다. */
export function useMemberRegistration(branchId: string) {
  const { session, refreshSession } = useAdminAuth()
  const pending = useRef<{ input: MemberRegistration; key: string } | undefined>(undefined)
  const controller = useRef<AbortController | undefined>(undefined)
  const [state, setState] = useState<{ busy: boolean; locked: boolean; error?: string }>({
    busy: false,
    locked: false,
  })
  useEffect(() => () => controller.current?.abort(), [])

  async function submit(input: MemberRegistration): Promise<RegisteredMember | undefined> {
    if (!session || controller.current) return
    try {
      pending.current ??= { input: parseMemberRegistration(input), key: crypto.randomUUID() }
    } catch {
      setState({ busy: false, locked: false, error: '이름·전화번호·등록일·메모를 확인해주세요.' })
      return
    }
    const operation = new AbortController()
    controller.current = operation
    setState({ busy: true, locked: true })
    try {
      const member = await memberManagement.register(
        branchId,
        pending.current.input,
        pending.current.key,
        session.csrfToken,
        session.admin.version,
        operation.signal,
      )
      if (operation.signal.aborted) return
      pending.current = undefined
      setState({ busy: false, locked: false })
      return member
    } catch (error: unknown) {
      if (operation.signal.aborted) return
      if (requiresAdminSessionRefresh(error)) {
        pending.current = undefined
        setState({ busy: false, locked: false })
        void refreshSession()
        return
      }
      const rejection =
        error instanceof AdminAuthError && error.status === 409
          ? REGISTRATION_REJECTIONS.find(({ code }) => code === error.code)
          : undefined
      if (rejection) {
        pending.current = undefined
        setState({ busy: false, locked: false, error: rejection.message })
        return
      }
      if (error instanceof AdminAuthError && error.status === 400) {
        pending.current = undefined
        setState({ busy: false, locked: false, error: '저장 입력을 확인해주세요.' })
        return
      }
      setState({
        busy: false,
        locked: true,
        error: '저장 결과가 확정되지 않았습니다. 같은 입력으로 다시 확인해주세요.',
      })
    } finally {
      controller.current = undefined
    }
  }
  return { ...state, submit }
}
