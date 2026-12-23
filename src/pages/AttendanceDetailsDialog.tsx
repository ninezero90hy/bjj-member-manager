import { TruncatedText } from '../components/TruncatedText'
import { useLayoutEffect, useRef } from 'react'
import { BusinessStatusBadge } from '../components/ui/badge'
import { Button } from '../components/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
  DialogTrigger,
} from '../components/ui/dialog'
import { Table } from '../components/ui/table'
import { type AttendanceEntry } from '../domain/adminAttendance'
import { formatKoreanDateTime, formatKoreanTime } from '../domain/dateTime'

function getLatestAttendance(entries: AttendanceEntry[]) {
  return entries.reduce<AttendanceEntry | undefined>((latest, entry) => {
    if (!latest || Date.parse(entry.checkedInAt) > Date.parse(latest.checkedInAt)) return entry
    return latest
  }, undefined)
}

function AttendanceDetailsTable({ entries }: { entries: AttendanceEntry[] }) {
  const listRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const list = listRef.current
    if (!list) return

    function reserveScrollbarSpace(element: HTMLDivElement) {
      const scrollbarHeight = Math.max(
        0,
        element.offsetHeight - element.clientHeight - 2 * element.clientTop,
      )
      element.style.setProperty(
        '--attendance-details-scrollbar-height',
        String(scrollbarHeight) + 'px',
      )
    }

    reserveScrollbarSpace(list)
    const observer = new ResizeObserver(() => reserveScrollbarSpace(list))
    observer.observe(list)
    return () => observer.disconnect()
  }, [entries.length])

  if (!entries.length) return <p>저장된 출석이 없습니다.</p>
  return (
    <div
      ref={listRef}
      className="attendance-details-scroll"
      role="region"
      aria-label="출석 내역 목록"
      tabIndex={0}
    >
      <Table className="attendance-details-table">
        <caption className="sr-only">회원 기간 출석 기록</caption>
        <thead>
          <tr>
            <th scope="col">출석일</th>
            <th scope="col">출석 시각</th>
            <th scope="col">정정 여부</th>
            <th scope="col">등록 경로</th>
            <th scope="col">등록자·기기</th>
            <th scope="col">당시 회원권</th>
            <th scope="col">사유</th>
          </tr>
        </thead>
        <tbody>
          {entries.map((entry) => (
            <tr key={entry.id}>
              <td>{entry.attendanceDate}</td>
              <td>{formatKoreanTime(entry.checkedInAt)}</td>
              <td>
                {entry.details?.corrected ? (
                  <BusinessStatusBadge tone="info">정정됨</BusinessStatusBadge>
                ) : (
                  '—'
                )}
              </td>
              <td>{entry.source === 'admin' ? '관리자' : '태블릿'}</td>
              <td>
                <TruncatedText text={entry.details?.registrantName || '—'} />
              </td>
              <td>
                <TruncatedText text={entry.details?.productName || '—'} />
              </td>
              <td>
                <TruncatedText text={entry.reason || '—'} />
              </td>
            </tr>
          ))}
        </tbody>
      </Table>
    </div>
  )
}

/** 같은 조회 응답으로 요약과 기록을 표시하고 닫을 때 달력의 기존 상태로 돌아간다. */
export function AttendanceDetailsDialog({
  memberName,
  phoneLast4,
  entries,
}: {
  memberName: string
  phoneLast4: string
  entries: AttendanceEntry[]
}) {
  const latest = getLatestAttendance(entries)
  const adminCount = entries.filter((entry) => entry.source === 'admin').length

  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button type="button" variant="outline" className="attendance-details-trigger">
          상세 기록 보기
        </Button>
      </DialogTrigger>
      <DialogContent className="attendance-details-dialog" aria-describedby={undefined}>
        <header className="admin-action-dialog-heading">
          <DialogTitle>상세 출석 기록</DialogTitle>
          <DialogClose asChild>
            <Button
              type="button"
              variant="ghost"
              className="admin-action-dialog-close"
              aria-label="상세 출석 기록 닫기"
            >
              ×
            </Button>
          </DialogClose>
        </header>
        <div className="admin-action-dialog-body">
          <dl className="attendance-details-facts">
            <div>
              <dt>회원</dt>
              <dd>{memberName}</dd>
            </div>
            <div>
              <dt>전화 끝번호</dt>
              <dd>{phoneLast4}</dd>
            </div>
            <div>
              <dt>총 출석</dt>
              <dd>{entries.length}회</dd>
            </div>
            <div>
              <dt>가장 최근 출석</dt>
              <dd>{latest ? formatKoreanDateTime(latest.checkedInAt) : '—'}</dd>
            </div>
            <div>
              <dt>태블릿 등록</dt>
              <dd>{entries.length - adminCount}건</dd>
            </div>
            <div>
              <dt>관리자 등록</dt>
              <dd>{adminCount}건</dd>
            </div>
          </dl>
          <div className="attendance-details-list-heading">
            <h3>출석 내역</h3>
            <span>전체 {entries.length}건</span>
          </div>
          <AttendanceDetailsTable entries={entries} />
        </div>
        <footer className="attendance-details-footer">
          <DialogClose asChild>
            <Button type="button">닫기</Button>
          </DialogClose>
        </footer>
      </DialogContent>
    </Dialog>
  )
}
