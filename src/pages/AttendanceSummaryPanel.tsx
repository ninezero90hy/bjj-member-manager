import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import { AttendanceCalendar } from './AttendanceCalendar'
import { AttendanceEntries } from './AttendanceEntries'
import { useBranch } from '../hooks/useBranch'
import { useAttendanceMembers } from '../hooks/useAttendanceMembers'
import { useMemberAttendanceRange } from '../hooks/useMemberAttendanceRange'
import type { AttendanceSummary } from '../domain/adminAttendance'
import type { AttendanceMember } from '../domain/attendanceMembers'
import '../styles/attendance-calendar.css'

function SelectedMemberAttendance({
  member,
  summary,
  revision,
  synchronizingAttempted,
  onSynchronize,
  onSynchronized,
  onRetry,
}: {
  member: AttendanceMember
  summary: AttendanceSummary
  revision: number
  synchronizingAttempted: boolean
  onSynchronize: () => void
  onSynchronized: () => void
  onRetry: () => void
}) {
  const branch = useBranch()
  const [retryRevision, setRetryRevision] = useState(0)
  const details = useMemberAttendanceRange(
    branch.id,
    member.memberId,
    { startDate: summary.startDate, endDate: summary.endDate },
    revision + retryRevision,
  )
  const mismatch = Boolean(details.result && details.result.entries.length !== member.count)

  useEffect(() => {
    if (!mismatch || synchronizingAttempted) return
    onSynchronize()
  }, [mismatch, synchronizingAttempted, onSynchronize])

  useEffect(() => {
    if (!details.result || mismatch || !synchronizingAttempted) return
    onSynchronized()
  }, [details.result, mismatch, synchronizingAttempted, onSynchronized])

  function retryDetails() {
    setRetryRevision((current) => current + 1)
  }

  function renderResult() {
    if (details.loading) return <p role="status">출석 기록을 불러오는 중입니다.</p>
    if (details.error)
      return (
        <div className="attendance-calendar-error">
          <p role="alert">{details.error}</p>
          <button type="button" className="button button-outline" onClick={retryDetails}>
            출석 기록 다시 불러오기
          </button>
        </div>
      )
    if (!details.result) return null
    if (mismatch && !synchronizingAttempted)
      return <p role="status">변경된 출석 횟수를 확인하고 있습니다.</p>
    if (mismatch)
      return (
        <div className="attendance-calendar-error">
          <p role="alert">출석 횟수가 변경되었습니다. 다시 불러와 확인해주세요.</p>
          <button type="button" className="button button-outline" onClick={onRetry}>
            출석 기록 다시 불러오기
          </button>
        </div>
      )
    return (
      <>
        <AttendanceCalendar
          startDate={summary.startDate}
          endDate={summary.endDate}
          entries={details.result.entries}
        />
        <details className="attendance-calendar-records">
          <summary>상세 기록 펼치기</summary>
          <AttendanceEntries entries={details.result.entries} showMember={false} />
        </details>
      </>
    )
  }

  return (
    <section
      className="attendance-calendar-selection"
      aria-label="선택 회원 출석 기록"
      aria-busy={details.loading}
    >
      <h3>
        <Link to={`/admin/${branch.slug}/members/${member.memberId}`}>{member.name}</Link>
      </h3>
      {details.result && !mismatch && !details.loading && !details.error && (
        <p className="attendance-calendar-total">기간 전체 총 {details.result.entries.length}회</p>
      )}
      <p className="attendance-calendar-period">
        {summary.startDate} ~ {summary.endDate}
      </p>
      <p className="attendance-calendar-identity">
        {member.phoneLast4 === null ? '연락처 확인 불가' : `전화 끝번호 ${member.phoneLast4}`}
        <span>ID {member.memberId}</span>
      </p>
      {renderResult()}
    </section>
  )
}

/** 권한 확인을 마친 지점 회원을 검색하고 선택한 한 명의 같은 기간 달력을 표시한다. */
export function AttendanceSummaryPanel({
  result,
  revision,
  enabled = true,
  onRefreshSummary,
}: {
  result: AttendanceSummary
  revision: number
  enabled?: boolean
  onRefreshSummary: () => void
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const [attemptedKeys, setAttemptedKeys] = useState<string[]>([])
  const synchronizationAttempts = useRef(new Set<string>())
  const members = useAttendanceMembers(result, revision, enabled)
  const filtered = members.members.filter((member) => member.name.includes(search.trim()))

  if (!enabled) return null

  function renderMembers() {
    if (members.loading) return <p role="status">회원 목록을 불러오는 중입니다.</p>
    if (members.error)
      return (
        <div className="attendance-calendar-error">
          <p role="alert">{members.error}</p>
          <button type="button" className="button button-outline" onClick={members.retry}>
            회원 목록 다시 불러오기
          </button>
        </div>
      )
    if (filtered.length === 0) return <p>검색 결과가 없습니다.</p>

    return (
      <div
        className="attendance-calendar-workspace"
        style={{ gridTemplateRows: `repeat(${filtered.length}, 44px) auto` }}
      >
        <div className="attendance-calendar-members" role="group" aria-label="회원별 출석 목록">
          {filtered.map((member) => {
            const selected = member.memberId === selectedId
            const selectionKey = `${result.branchId}:${member.memberId}:${result.startDate}:${result.endDate}`

            function synchronizeCounts() {
              if (synchronizationAttempts.current.has(selectionKey)) return
              synchronizationAttempts.current.add(selectionKey)
              setAttemptedKeys((current) => [...current, selectionKey])
              onRefreshSummary()
            }

            function clearSynchronizationAttempt() {
              synchronizationAttempts.current.delete(selectionKey)
              setAttemptedKeys((current) => current.filter((key) => key !== selectionKey))
            }

            function retryCounts() {
              clearSynchronizationAttempt()
              onRefreshSummary()
            }

            return (
              <div className="attendance-calendar-member" key={member.memberId}>
                <button
                  type="button"
                  className="attendance-calendar-member-choice"
                  aria-label={`${member.name} 출석 기록 보기`}
                  aria-describedby={`attendance-count-${member.memberId}`}
                  aria-pressed={selected}
                  onClick={() => setSelectedId(member.memberId)}
                >
                  <span>{member.name}</span>
                  <span
                    id={`attendance-count-${member.memberId}`}
                    className="attendance-calendar-member-count"
                  >
                    {member.count}회
                  </span>
                </button>
                {selected && (
                  <SelectedMemberAttendance
                    key={selectionKey}
                    member={member}
                    summary={result}
                    revision={revision}
                    synchronizingAttempted={attemptedKeys.includes(selectionKey)}
                    onSynchronize={synchronizeCounts}
                    onSynchronized={clearSynchronizationAttempt}
                    onRetry={retryCounts}
                  />
                )}
              </div>
            )
          })}
        </div>
        {!filtered.some((member) => member.memberId === selectedId) && (
          <p className="attendance-calendar-selection-prompt">
            출석 기록을 확인할 회원을 선택해주세요.
          </p>
        )}
      </div>
    )
  }

  return (
    <div className="attendance-calendar-panel">
      <label className="attendance-calendar-search">
        <span>회원 이름 검색</span>
        <input
          type="search"
          value={search}
          onChange={(event) => setSearch(event.currentTarget.value)}
          placeholder="이름 검색"
          autoComplete="off"
        />
      </label>
      {renderMembers()}
    </div>
  )
}
