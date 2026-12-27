import { TruncatedText } from '../components/TruncatedText'
import { UNLIMITED_WEEKLY_ATTENDANCE_DAYS } from '../domain/membershipProductTerms'
import { Button } from '../components/ui/button'
import { BusinessStatusBadge } from '../components/ui/badge'
import { Table } from '../components/ui/table'
import { Link } from 'react-router'
import { useBranch } from '../hooks/useBranch'
import { formatKoreanTime } from '../domain/dateTime'
import {
  REFUNDED_ATTENDANCE_CORRECTION_MESSAGE,
  type AttendanceEntry,
} from '../domain/adminAttendance'

function termType(contract: AttendanceEntry['contract']) {
  if (!contract) return '—'
  return contract.type === 'sessions' ? '횟수권' : '개월권'
}

function termLimit(contract: AttendanceEntry['contract']) {
  if (contract?.type !== 'months') return '—'
  return contract.weeklyAttendanceDays === UNLIMITED_WEEKLY_ATTENDANCE_DAYS
    ? '무제한'
    : contract.weeklyAttendanceDays + '일'
}

/** 전체 목록과 회원별 조회에서 같은 출석 행·정정 진입을 표시한다. */
export function AttendanceEntries({
  entries,
  onCorrect,
  showMember = true,
  currentMemberId,
}: {
  entries: AttendanceEntry[]
  onCorrect?: (entry: AttendanceEntry, opener: HTMLButtonElement) => void
  showMember?: boolean
  currentMemberId?: string
}) {
  const branch = useBranch()
  const showTerms = entries.some((entry) => entry.contract)
  if (!entries.length)
    return (
      <div className="empty-state">
        <h2>저장된 출석이 없습니다</h2>
      </div>
    )
  return (
    <div
      className="table-scroll"
      data-admin-list-fit
      data-admin-list="member-attendance"
      role="region"
      aria-label={showMember ? '출석 기록 표' : '회원 기간 출석 기록 표'}
      tabIndex={0}
    >
      <Table className="attendance-entries">
        <caption className="sr-only">{showMember ? '출석 기록' : '회원 기간 출석 기록'}</caption>
        <thead>
          <tr>
            {showMember && <th>회원</th>}
            <th>출석일 (한국 시간)</th>
            <th>출석 시각</th>
            <th>정정 여부</th>
            <th>등록 경로</th>
            {showTerms && <th>당시 회원권</th>}
            <th>환불 여부</th>
            {showTerms && (
              <>
                <th>남은 횟수</th>
                <th>이번 주 출석</th>
                <th>주 출석 한도</th>
              </>
            )}
            <th>사유</th>
            {onCorrect && <th>작업</th>}
          </tr>
        </thead>
        <tbody>
          {entries.map((entry) => (
            <tr key={entry.id}>
              {showMember && (
                <td>
                  {entry.memberId === currentMemberId ? (
                    <TruncatedText className="person-name" text={entry.name} />
                  ) : (
                    <Link
                      className="member-name-link"
                      to={`/admin/${branch.slug}/members/${encodeURIComponent(entry.memberId)}`}
                    >
                      <TruncatedText className="person-name" text={entry.name} />
                    </Link>
                  )}
                </td>
              )}
              <td>{entry.attendanceDate}</td>
              <td>
                <time dateTime={entry.checkedInAt}>{formatKoreanTime(entry.checkedInAt)}</time>
              </td>
              <td>
                {(entry.details?.corrected ?? entry.version > 1) ? (
                  <BusinessStatusBadge tone="info">정정됨</BusinessStatusBadge>
                ) : (
                  '—'
                )}
              </td>
              <td>{entry.source === 'admin' ? '관리자' : '태블릿'}</td>
              {showTerms && <td>{termType(entry.contract)}</td>}
              <td>
                {entry.refundedMembership ? (
                  <BusinessStatusBadge>환불된 회원권</BusinessStatusBadge>
                ) : (
                  '—'
                )}
              </td>
              {showTerms && (
                <>
                  <td>
                    {entry.contract?.type === 'sessions'
                      ? entry.contract.remainingSessions + '회'
                      : '—'}
                  </td>
                  <td>
                    {entry.contract?.type === 'months'
                      ? entry.contract.attendedWeekDays + '일'
                      : '—'}
                  </td>
                  <td>{termLimit(entry.contract)}</td>
                </>
              )}
              <td className="attendance-reason">
                <TruncatedText text={entry.reason || '—'} />
              </td>
              {onCorrect && (
                <td>
                  <Button
                    size="lg"
                    type="button"
                    variant="outline"
                    disabled={entry.refundedMembership}
                    title={
                      entry.refundedMembership ? REFUNDED_ATTENDANCE_CORRECTION_MESSAGE : undefined
                    }
                    aria-label={`${entry.attendanceDate} 출석 시각 정정`}
                    onClick={(event) => onCorrect(entry, event.currentTarget)}
                  >
                    출석 시각 정정
                  </Button>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </Table>
    </div>
  )
}
