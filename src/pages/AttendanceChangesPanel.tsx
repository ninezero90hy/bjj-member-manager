import { TruncatedText } from '../components/TruncatedText'
import { useState } from 'react'
import { AdminActionDialog } from '../components/AdminActionDialog'
import { Button } from '../components/ui/button'
import { Table } from '../components/ui/table'
import { attendanceAuditTime, type AttendanceChange } from '../domain/adminAttendance'
import { useAttendanceChanges } from '../hooks/useAttendanceChanges'
import { formatKoreanDateTime } from '../domain/dateTime'
import '../styles/admin-attendance-history.css'

function formatAuditTime(snapshot: string | null) {
  const instant = attendanceAuditTime(snapshot)
  if (!instant) return '—'
  return formatKoreanDateTime(instant)
}

function changeKind(entry: AttendanceChange) {
  return entry.operation === 'attendance.corrected' ? '출석 정정' : '출석 생성'
}

function recorderName({ recordedBy, recordedById }: AttendanceChange) {
  if (!recordedBy || recordedBy === recordedById) return '—'
  return recordedBy
}

function AttendanceChangeDialog({
  entry,
  onClose,
}: {
  entry: AttendanceChange
  onClose: () => void
}) {
  const fields = [
    { label: '변경 종류', value: changeKind(entry) },
    { label: '변경 전 시각', value: formatAuditTime(entry.beforeJson) },
    { label: '변경 후 시각', value: formatAuditTime(entry.afterJson) },
    { label: '사유', value: entry.reason || '—' },
    { label: '처리 관리자', value: recorderName(entry) },
    { label: '기록 시각', value: formatKoreanDateTime(entry.recordedAt) },
  ]
  return (
    <AdminActionDialog open title="출석 변경 상세" closeDisabled={false} onClose={onClose}>
      <dl className="detail-list admin-dialog-details attendance-audit-facts">
        {fields.map(({ label, value }) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <div className="admin-action-footer">
        <Button size="lg" type="button" onClick={onClose}>
          닫기
        </Button>
      </div>
    </AdminActionDialog>
  )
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
  const [selected, setSelected] = useState<{
    entry: AttendanceChange
    opener: HTMLButtonElement
  }>()
  const state = useAttendanceChanges(branchId, memberId, revision + retryRevision)
  const activeChange =
    selected && state.result?.entries.includes(selected.entry) ? selected : undefined
  function closeChange() {
    const opener = activeChange?.opener
    setSelected(undefined)
    requestAnimationFrame(() => {
      if (opener?.isConnected && opener.getClientRects().length) opener.focus()
    })
  }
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
      <div
        className="table-scroll"
        data-admin-list-fit
        data-admin-list="member-attendance-changes"
        role="region"
        aria-label="출석 변경 이력 표"
        tabIndex={0}
      >
        <Table className="attendance-audit-table">
          <caption className="sr-only">출석 변경 이력</caption>
          <thead>
            <tr>
              <th scope="col">변경 종류</th>
              <th scope="col">처리자</th>
              <th scope="col">기록 시각</th>
              <th scope="col">상세</th>
            </tr>
          </thead>
          <tbody>
            {state.result.entries.map((entry) => (
              <tr key={entry.id}>
                <td>{changeKind(entry)}</td>
                <td>
                  <TruncatedText
                    className="person-name history-person-name"
                    text={recorderName(entry)}
                  />
                </td>
                <td>{formatKoreanDateTime(entry.recordedAt)}</td>
                <td>
                  <Button
                    size="lg"
                    variant="outline"
                    type="button"
                    onClick={(event) => setSelected({ entry, opener: event.currentTarget })}
                  >
                    상세 보기
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      </div>
    )
  }
  return (
    <section className="attendance-changes" aria-label="출석 변경 이력">
      <h2>출석 변경 이력</h2>
      {renderChanges()}
      {activeChange && <AttendanceChangeDialog entry={activeChange.entry} onClose={closeChange} />}
    </section>
  )
}
