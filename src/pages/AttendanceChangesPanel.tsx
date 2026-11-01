import { Button } from '@montage-ui/core'
import { attendanceAuditTime } from '../domain/adminAttendance'
import { useState } from 'react'
import { useAttendanceChanges } from '../hooks/useAttendanceChanges'
import { formatKoreanDateTime } from '../domain/dateTime'

function formatAuditTime(snapshot: string | null) {
  const instant = attendanceAuditTime(snapshot)
  if (!instant) return '최초 생성'
  return formatKoreanDateTime(instant)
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
  const [retryRevision, setRetryRevision] = useState(0)
  const state = useAttendanceChanges(branchId, memberId, revision + retryRevision)
  function renderChanges() {
    if (state.loading) return <p role="status">출석 변경 이력을 불러오는 중입니다.</p>
    if (state.error)
      return (
        <>
          <p role="alert">{state.error}</p>
          <Button
            className="montage-button"
            type="button"
            onClick={() => setRetryRevision((value) => value + 1)}
          >
            출석 변경 이력 다시 조회
          </Button>
        </>
      )
    if (!state.result?.entries.length) return <p>저장된 출석 변경 이력이 없습니다.</p>
    return state.result.entries.map((entry) => (
      <details key={entry.id}>
        <summary>
          {entry.operation === 'attendance.corrected' ? '출석 정정' : '출석 생성'} ·{' '}
          {entry.recordedBy} · {formatKoreanDateTime(entry.recordedAt)}
        </summary>
        <p>사유: {entry.reason || '태블릿 출석'}</p>
        <p>변경 전 시각: {formatAuditTime(entry.beforeJson)}</p>
        <p>변경 후 시각: {formatAuditTime(entry.afterJson)}</p>
      </details>
    ))
  }
  return (
    <section className="panel attendance-changes" aria-label="출석 변경 이력">
      <h2>출석 변경 이력</h2>
      {renderChanges()}
    </section>
  )
}
