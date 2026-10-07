import { useEffect, useRef, useState } from 'react'
import type { ImportRow } from '../domain/memberTransfer'
import { useAdminAuth } from './useAdminAuth'
import { memberManagement } from '../services/memberManagement'
import { requiresAdminSessionRefresh, AdminAuthError } from '../services/adminAuth'
import type { MemberRegistration } from '../domain/memberManagement'

type RegistrationJob = { input: MemberRegistration; key: string; row: number; memberId?: string }

/** 오류 없는 검토 행을 순차 저장하고 확정된 행은 건너뛰며 미확정 행은 같은 키로 확인한다. */
export function useMemberImport(branchId: string) {
  const { session, refreshSession } = useAdminAuth()
  const pending = useRef<RegistrationJob[] | undefined>(undefined)
  const controller = useRef<AbortController | undefined>(undefined)
  const [state, setState] = useState({ busy: false, locked: false, saved: 0, error: '' })
  useEffect(() => () => controller.current?.abort(), [])
  async function submit(rows: ImportRow[]) {
    if (
      !session ||
      controller.current ||
      !rows.length ||
      rows.some((row) => !row.input || row.error)
    )
      return
    pending.current ??= rows.flatMap((row) =>
      row.input ? [{ input: row.input, row: row.row, key: crypto.randomUUID() }] : [],
    )
    const jobs = pending.current
    const operation = new AbortController()
    controller.current = operation
    setState({
      busy: true,
      locked: true,
      saved: jobs.filter((job) => job.memberId).length,
      error: '',
    })
    try {
      for (const job of jobs) {
        if (job.memberId) continue
        try {
          const member = await memberManagement.register(
            branchId,
            job.input,
            job.key,
            session.csrfToken,
            session.admin.version,
            operation.signal,
          )
          if (operation.signal.aborted) return
          job.memberId = member.id
          setState({
            busy: true,
            locked: true,
            saved: jobs.filter((entry) => entry.memberId).length,
            error: '',
          })
        } catch (failure) {
          if (operation.signal.aborted) return
          if (requiresAdminSessionRefresh(failure)) {
            pending.current = undefined
            setState({
              busy: false,
              locked: true,
              saved: 0,
              error:
                '관리자 권한이 변경되었습니다. 다시 로그인한 뒤 회원 목록에서 결과를 확인해주세요.',
            })
            void refreshSession()
            return
          }
          const detail =
            failure instanceof AdminAuthError && failure.status === 400
              ? '입력을 저장할 수 없습니다. 회원 목록과 입력을 확인해주세요.'
              : '저장 결과가 미확정입니다. 같은 요청으로 다시 확인해주세요.'
          setState({
            busy: false,
            locked: true,
            saved: jobs.filter((entry) => entry.memberId).length,
            error: `${job.row}행: ${detail}`,
          })
          return
        }
      }
      setState({ busy: false, locked: true, saved: jobs.length, error: '' })
    } finally {
      controller.current = undefined
    }
  }
  return { ...state, submit }
}
