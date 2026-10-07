import { attendanceAuditTime } from '../domain/adminAttendance'
import { useState } from 'react'
import { useAttendanceChanges } from '../hooks/useAttendanceChanges'

function formatAuditTime(snapshot: string | null) {
  const instant = attendanceAuditTime(snapshot)
  if (!instant) return '최초 생성'
  return new Date(instant).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' })
}

export function AttendanceChangesPanel({
  branchId,
  memberId,
  revision,
}: {
  branchId: string
  memberId: string
  revision: number
}) {
  const [page, setPage] = useState(1)
  const state = useAttendanceChanges(branchId, memberId, page, revision)
  function renderChanges() {
    if (state.loading) return <p role="status">출석 변경 이력을 불러오는 중입니다.</p>
    if (state.error) return <p role="alert">{state.error}</p>
    if (!state.result?.entries.length) return <p>저장된 출석 변경 이력이 없습니다.</p>
    return state.result.entries.map((entry) => (
      <details key={entry.id}>
        <summary>
          {entry.operation === 'attendance.corrected' ? '출석 정정' : '출석 생성'} ·{' '}
          {entry.recordedBy} ·{' '}
          {new Date(entry.recordedAt).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' })}
        </summary>
        <p>사유: {entry.reason || '태블릿 출석'}</p>
        <p>변경 전 시각: {formatAuditTime(entry.beforeJson)}</p>
        <p>변경 후 시각: {formatAuditTime(entry.afterJson)}</p>
      </details>
    ))
  }
  return (
    <section className="panel" aria-label="출석 변경 이력">
      <h2>출석 변경 이력</h2>
      {renderChanges()}
      <nav className="toolbar" aria-label="출석 변경 이력 페이지">
        <button
          className="button button-outline"
          disabled={state.loading || page === 1}
          onClick={() => setPage(page - 1)}
        >
          이전 출석 변경 이력
        </button>
        <span>{page}페이지</span>
        <button
          className="button button-outline"
          disabled={state.loading || !state.result?.pagination.hasMore}
          onClick={() => setPage(page + 1)}
        >
          다음 출석 변경 이력
        </button>
      </nav>
    </section>
  )
}
