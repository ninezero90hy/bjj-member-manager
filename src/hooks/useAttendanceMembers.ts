import { useEffect, useState } from 'react'
import type { AttendanceSummary } from '../domain/adminAttendance'
import type { AttendanceMember } from '../domain/attendanceMembers'
import { loadAttendanceMembers } from '../services/attendanceMembers'
import { loadAdminRouteQuery, type AdminRouteData } from '../services/adminRouteData'
import { useAdminAuth } from './useAdminAuth'
import { useBranch } from './useBranch'

type AttendanceMembersResult = AdminRouteData<AttendanceMember[]> & {
  summary: AttendanceSummary
  revision: number
  attempt: number
  signal: AbortSignal
}

/** 기간·지점·권한·재조회 세대가 일치하는 성공 목록만 표시하고 취소된 응답은 버린다. */
export function useAttendanceMembers(summary: AttendanceSummary, revision: number, enabled = true) {
  const branch = useBranch()
  const { mode, epoch } = useAdminAuth()
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<AttendanceMembersResult>()
  const active = enabled && mode === 'authenticated' && summary.branchId === branch.id
  useEffect(() => {
    if (!active) return
    const controller = new AbortController()
    const request = new Request(
      new URL(`/admin/${branch.slug}/attendance`, window.location.origin),
      { signal: controller.signal },
    )
    void loadAdminRouteQuery({
      request,
      branchSlug: branch.slug,
      resource: 'attendance-members',
      errorMessage: '회원 목록을 불러오지 못했습니다. 다시 시도해주세요.',
      load: ({ version, signal }) => loadAttendanceMembers(summary, version, signal),
    }).then(
      (data) => {
        if (controller.signal.aborted) return
        setResult({ ...data, summary, revision, attempt, signal: controller.signal })
      },
      () => {
        if (controller.signal.aborted) return
        setResult({
          epoch,
          branchId: branch.id,
          error: '회원 목록을 불러오지 못했습니다. 다시 시도해주세요.',
          summary,
          revision,
          attempt,
          signal: controller.signal,
        })
      },
    )
    return () => controller.abort()
  }, [active, branch.id, branch.slug, epoch, summary, revision, attempt])
  const current =
    active &&
    result?.epoch === epoch &&
    result.branchId === branch.id &&
    result.summary === summary &&
    result.revision === revision &&
    result.attempt === attempt &&
    !result.signal.aborted
      ? result
      : undefined
  return {
    members: current?.result ?? [],
    loading: active && !current,
    error: current?.error ? '회원 목록을 불러오지 못했습니다. 다시 시도해주세요.' : '',
    retry: () => setAttempt((value) => value + 1),
  }
}
