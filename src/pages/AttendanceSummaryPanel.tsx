import { useState } from 'react'
import { Check } from 'lucide-react'
import { Link } from 'react-router'
import { AttendanceEntries } from './AttendanceEntries'
import { useBranch } from '../hooks/useBranch'
import { useMemberAttendanceRange } from '../hooks/useMemberAttendanceRange'
import type { AttendanceSummary } from '../domain/adminAttendance'

/** 같은 기간의 회원별 횟수와 선택 회원의 전체 출석 기록을 함께 표시한다. */
export function AttendanceSummaryPanel({
  result,
  revision,
}: {
  result: AttendanceSummary
  revision: number
}) {
  const branch = useBranch()
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const selected =
    result.members.find((member) => member.memberId === selectedId) ?? result.members[0]
  const details = useMemberAttendanceRange(
    branch.id,
    selected?.memberId ?? null,
    { startDate: result.startDate, endDate: result.endDate },
    revision,
  )

  function renderDetails() {
    if (details.loading) return <p role="status">출석 기록을 불러오는 중입니다.</p>
    if (details.error) return <p role="alert">{details.error}</p>
    if (!details.result) return null
    return <AttendanceEntries entries={details.result.entries} showMember={false} />
  }

  return (
    <>
      <p className="attendance-range-result" aria-live="polite">
        출석 회원 {result.members.length}명
      </p>
      {result.members.length === 0 && <p>조회 기간에 출석한 회원이 없습니다.</p>}
      {selected && (
        <div className="attendance-summary-layout">
          <div
            className="table-scroll attendance-summary-list"
            role="region"
            aria-label="회원별 출석 요약 표"
            tabIndex={0}
          >
            <table>
              <caption className="sr-only">회원별 출석 횟수</caption>
              <thead>
                <tr>
                  <th>회원</th>
                  <th>출석 횟수</th>
                  <th>마지막 출석</th>
                </tr>
              </thead>
              <tbody>
                {result.members.map((member) => (
                  <tr
                    key={member.memberId}
                    className={
                      selected.memberId === member.memberId ? 'attendance-member-selected' : ''
                    }
                  >
                    <td>
                      <button
                        type="button"
                        className="attendance-member-choice"
                        aria-label={`${member.name} 출석 기록 보기`}
                        aria-pressed={selected.memberId === member.memberId}
                        onClick={() => setSelectedId(member.memberId)}
                      >
                        <span>{member.name}</span>
                        {selected.memberId === member.memberId && (
                          <Check size={18} className="attendance-member-check" aria-hidden="true" />
                        )}
                      </button>
                    </td>
                    <td className="attendance-member-count">{member.count}회</td>
                    <td>{member.lastAttendanceDate}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <section
            className="attendance-member-records"
            aria-label="선택 회원 출석 기록"
            aria-busy={details.loading}
          >
            <div className="attendance-member-heading">
              <h3>
                <Link to={`/admin/${branch.slug}/members/${selected.memberId}`}>
                  {selected.name}
                </Link>
              </h3>
              <span className="attendance-member-count">
                {details.result?.entries.length ?? selected.count}회
              </span>
            </div>
            {renderDetails()}
          </section>
        </div>
      )}
    </>
  )
}
