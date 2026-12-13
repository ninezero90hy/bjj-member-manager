import { Button } from '../components/ui/button'
import { Table } from '../components/ui/table'
import { Card } from '../components/ui/card'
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
            size="lg"
            variant="outline"
            type="button"
            onClick={() => setRetryRevision((value) => value + 1)}
          >
            출석 변경 이력 다시 조회
          </Button>
        </>
      )
    if (!state.result?.entries.length) return <p>저장된 출석 변경 이력이 없습니다.</p>
    return (
      <div className="table-scroll" role="region" aria-label="출석 변경 이력 표" tabIndex={0}>
        <Table className="attendance-audit-table">
          <caption className="sr-only">출석 변경 이력</caption>
          <thead>
            <tr>
              <th scope="col">변경 종류</th>
              <th scope="col">변경 전 시각</th>
              <th scope="col">변경 후 시각</th>
              <th scope="col">사유</th>
              <th scope="col">처리자</th>
              <th scope="col">기록 시각</th>
              <th scope="col">상세</th>
            </tr>
          </thead>
          <tbody>
            {state.result.entries.map((entry) => {
              const kind = entry.operation === 'attendance.corrected' ? '출석 정정' : '출석 생성'
              const targetTime = formatAuditTime(entry.afterJson)
              const identity = `${targetTime} ${kind} ${entry.id}`
              return (
                <tr key={entry.id}>
                  <td>{kind}</td>
                  <td>{formatAuditTime(entry.beforeJson)}</td>
                  <td>{targetTime}</td>
                  <td>
                    <div className="attendance-audit-reason">{entry.reason || '태블릿 출석'}</div>
                  </td>
                  <td>
                    <span className="person-name history-person-name">{entry.recordedBy}</span>
                  </td>
                  <td>{formatKoreanDateTime(entry.recordedAt)}</td>
                  <td>
                    <details className="attendance-audit-details">
                      <summary aria-label={`${identity} 상세`}>상세</summary>
                      <dl>
                        <dt>기록 ID</dt>
                        <dd>{entry.id}</dd>
                        <dt>출석 ID</dt>
                        <dd>{entry.attendanceId}</dd>
                        <dt>처리자 ID</dt>
                        <dd>{entry.recordedById ?? '—'}</dd>
                      </dl>
                      <p>사유</p>
                      <div
                        className="attendance-audit-reason-full"
                        role="region"
                        tabIndex={0}
                        aria-label={`${identity} 사유`}
                      >
                        {entry.reason || '태블릿 출석'}
                      </div>
                      <p>변경 전 원문</p>
                      <pre role="region" tabIndex={0} aria-label={`${identity} 변경 전 원문`}>
                        {entry.beforeJson ?? '최초 생성'}
                      </pre>
                      <p>변경 후 원문</p>
                      <pre role="region" tabIndex={0} aria-label={`${identity} 변경 후 원문`}>
                        {entry.afterJson}
                      </pre>
                    </details>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </Table>
      </div>
    )
  }
  return (
    <Card asChild>
      <section className="panel attendance-changes" aria-label="출석 변경 이력">
        <h2>출석 변경 이력</h2>
        {renderChanges()}
      </section>
    </Card>
  )
}
