import { AdminAttendanceMutation } from './AdminAttendanceMutation'
import { AttendanceChangesPanel } from './AttendanceChangesPanel'
import { useState } from 'react'
import { Link } from 'react-router'
import { useAdminAttendance } from '../hooks/useAdminAttendance'
import { useBranch } from '../hooks/useBranch'
import { todayInSeoul } from '../domain/membership'
import { EmptyState, PageHeading } from '../components/shared'

const attendanceTime = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
})

export function AdminAttendancePanel({ memberId = null }: { memberId?: string | null }) {
  const branch = useBranch()
  const [date, setDate] = useState(todayInSeoul())
  const [page, setPage] = useState(1)
  const [revision, setRevision] = useState(0)
  const state = useAdminAttendance(branch.id, memberId, memberId ? null : date, page, revision)
  function renderEntries() {
    if (state.loading) return <p role="status">출석 기록을 불러오는 중입니다.</p>
    if (state.error) return <p role="alert">{state.error}</p>
    if (!state.result?.entries.length)
      return (
        <EmptyState title="저장된 출석이 없습니다">
          이 조회 범위에 저장된 출석이 없습니다.
        </EmptyState>
      )
    return (
      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th>회원</th>
              <th>한국 날짜</th>
              <th>출석 시각</th>
              <th>등록 경로</th>
              <th>사유</th>
            </tr>
          </thead>
          <tbody>
            {state.result.entries.map((entry) => (
              <tr key={entry.id}>
                <td>
                  <Link to={`/admin/${branch.slug}/members/${entry.memberId}`}>{entry.name}</Link>
                </td>
                <td>{entry.attendanceDate}</td>
                <td>{attendanceTime.format(new Date(entry.checkedInAt))}</td>
                <td>{entry.source === 'admin' ? '관리자' : '태블릿'}</td>
                <td>
                  {entry.reason || '—'}
                  {memberId && (
                    <AdminAttendanceMutation
                      key={`${entry.id}:${entry.version}`}
                      branchId={branch.id}
                      memberId={memberId}
                      entry={entry}
                      onSaved={() => setRevision(revision + 1)}
                    />
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    )
  }
  return (
    <section
      className="panel"
      aria-label={memberId ? '회원 출석 이력' : '날짜별 출석 기록'}
      aria-busy={state.loading}
    >
      <h2>{memberId ? '회원 출석 이력' : '날짜별 출석 기록'}</h2>
      {!memberId && (
        <label className="date-filter-field">
          출석 조회 날짜
          <input
            type="date"
            required
            value={date}
            onChange={(event) => {
              if (!event.target.value) return
              setDate(event.target.value)
              setPage(1)
            }}
          />
        </label>
      )}
      {memberId && (
        <AdminAttendanceMutation
          branchId={branch.id}
          memberId={memberId}
          onSaved={() => setRevision(revision + 1)}
        />
      )}
      {renderEntries()}
      <nav className="pagination" aria-label="출석 페이지">
        <button
          className="button button-outline"
          disabled={state.loading || page === 1}
          onClick={() => setPage(page - 1)}
          aria-label="이전 출석 페이지"
        >
          이전
        </button>
        <span className="pagination-current" aria-current="page">
          {page}페이지
        </span>
        <button
          className="button button-outline"
          disabled={state.loading || !state.result?.pagination.hasMore}
          onClick={() => setPage(page + 1)}
          aria-label="다음 출석 페이지"
        >
          다음
        </button>
      </nav>
      <div className="pagination-tools">
        <button
          className="button button-outline"
          onClick={() => setRevision(revision + 1)}
          disabled={state.loading}
        >
          출석 다시 불러오기
        </button>
      </div>
      {memberId && (
        <AttendanceChangesPanel branchId={branch.id} memberId={memberId} revision={revision} />
      )}
      <p className="helper-text">저장된 출석을 한국 날짜·시각으로 표시합니다.</p>
    </section>
  )
}

export function ManagedAttendancePage() {
  const branch = useBranch()
  return (
    <>
      <PageHeading
        eyebrow="ATTENDANCE"
        title="출석 기록"
        description="현재 허용 지점의 저장된 출석을 조회합니다."
      />
      <AdminAttendancePanel key={branch.id} />
    </>
  )
}
