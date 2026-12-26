import { MINIMUM_ADMIN_LIST_HEIGHT } from '../hooks/useAdminListBudget'
import { TruncatedText } from '../components/TruncatedText'
import { UNLIMITED_WEEKLY_ATTENDANCE_DAYS } from '../domain/membershipProductTerms'
import { AdminStatusBadge } from '../components/shared'
import { InfoNotice } from '../components/InfoNotice'
import { Button } from '../components/ui/button'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type RefObject,
} from 'react'
import { createPortal } from 'react-dom'
import { Link } from 'react-router'
import { AttendanceCalendar } from './AttendanceCalendar'
import { AttendanceDetailsDialog } from './AttendanceDetailsDialog'
import { useAttendanceSelectionScroll } from '../hooks/useAttendanceSelectionScroll'
import { useBranch } from '../hooks/useBranch'
import { useMemberAttendanceRange } from '../hooks/useMemberAttendanceRange'
import {
  matchesAttendanceMemberRange,
  type AttendanceMember,
  type AttendanceMembersQueryResult,
  type AttendanceMembersResult,
} from '../domain/attendanceMembers'
import type { AttendanceMemberRange } from '../domain/adminAttendance'
import '../styles/attendance-calendar.css'

const COMPACT_ATTENDANCE_QUERY = '(max-width: 760px)'
const DETAIL_TAB_CONTROLS = 'a[href], button:not(:disabled), select:not(:disabled)'

function subscribeToAttendanceViewport(onChange: () => void) {
  const media = window.matchMedia(COMPACT_ATTENDANCE_QUERY)
  media.addEventListener('change', onChange)
  return () => media.removeEventListener('change', onChange)
}

function useCompactAttendanceLayout() {
  return useSyncExternalStore(
    subscribeToAttendanceViewport,
    () => window.matchMedia(COMPACT_ATTENDANCE_QUERY).matches,
    () => false,
  )
}

function selectedRowOffset(list: HTMLElement, row: HTMLElement) {
  const top = list.getBoundingClientRect().top + list.clientTop
  const bottom = top + list.clientHeight
  const rowBounds = row.getBoundingClientRect()
  if (rowBounds.top < top) return rowBounds.top - top
  if (rowBounds.bottom > bottom) return rowBounds.bottom - bottom
  return 0
}

function useAttendanceDetailResize(
  detailRef: RefObject<HTMLDivElement | null>,
  active: boolean,
  selectionId: string | undefined,
  onResize: () => void,
) {
  useLayoutEffect(() => {
    if (!active || !detailRef.current) return
    const detail = detailRef.current
    let height = detail.getBoundingClientRect().height
    const observer = new ResizeObserver(() => {
      const nextHeight = detail.getBoundingClientRect().height
      if (nextHeight === height) return
      height = nextHeight
      onResize()
    })
    observer.observe(detail)
    return () => observer.disconnect()
  }, [active, detailRef, selectionId, onResize])
}

function suppressDetailTabOrder(detail: HTMLElement, keep?: HTMLElement | null) {
  const controls = detail.querySelectorAll<HTMLElement>(
    `${DETAIL_TAB_CONTROLS}, [tabindex]:not([tabindex="-1"])`,
  )
  const previous = Array.from(controls, (control) => ({
    control,
    value: control.getAttribute('tabindex'),
  }))
  for (const { control } of previous) {
    if (control !== keep) control.tabIndex = -1
  }
  return () => {
    for (const { control, value } of previous) {
      if (value === null) control.removeAttribute('tabindex')
      if (value !== null) control.setAttribute('tabindex', value)
    }
  }
}

function useDetailTabOrder(detail: HTMLElement, active: boolean) {
  const restoreRef = useRef<(() => void) | null>(null)
  const restoreTimeout = useRef<number | null>(null)

  const restore = useCallback(() => {
    if (restoreTimeout.current !== null) {
      window.clearTimeout(restoreTimeout.current)
      restoreTimeout.current = null
    }
    restoreRef.current?.()
    restoreRef.current = null
  }, [])

  useLayoutEffect(() => {
    if (active) return restore
  }, [active, restore])

  function suppress(keep?: HTMLElement | null) {
    restore()
    restoreRef.current = suppressDetailTabOrder(detail, keep)
  }

  function prepareTabExit(workspace: HTMLElement, keep?: HTMLElement | null) {
    suppress(keep)
    restoreTimeout.current = window.setTimeout(() => {
      restoreTimeout.current = null
      if (document.activeElement !== document.body && !workspace.contains(document.activeElement))
        return
      restore()
    }, 0)
  }

  return { restore, suppress, prepareTabExit }
}

function SelectedMemberAttendance({
  member,
  summary,
  revision,
  synchronizingAttempted,
  preparedDetails,
  onSynchronize,
  onSynchronized,
  onRetry,
}: {
  member: AttendanceMember
  summary: AttendanceMembersResult
  revision: number
  synchronizingAttempted: boolean
  preparedDetails?: AttendanceMemberRange
  onSynchronize: () => void
  onSynchronized: () => void
  onRetry: () => void
}) {
  const branch = useBranch()
  const memberLinkRef = useRef<HTMLAnchorElement>(null)
  const focusedRetryRef = useRef<HTMLButtonElement | null>(null)
  const [retryRevision, setRetryRevision] = useState(0)
  const fetchedDetails = useMemberAttendanceRange(
    branch.id,
    member.memberId,
    { startDate: summary.startDate, endDate: summary.endDate },
    revision + retryRevision,
    !preparedDetails,
  )
  const details = preparedDetails
    ? { loading: false, result: preparedDetails, error: undefined }
    : fetchedDetails
  const mismatch = Boolean(
    details.result && !matchesAttendanceMemberRange(member, summary, details.result),
  )

  useEffect(() => {
    if (!mismatch || synchronizingAttempted) return
    onSynchronize()
  }, [mismatch, synchronizingAttempted, onSynchronize])

  useEffect(() => {
    if (!details.result || mismatch || !synchronizingAttempted) return
    onSynchronized()
  }, [details.result, mismatch, synchronizingAttempted, onSynchronized])

  useLayoutEffect(() => {
    const retry = focusedRetryRef.current
    if (!retry || retry.isConnected) return
    focusedRetryRef.current = null
    if (document.activeElement === document.body)
      memberLinkRef.current?.focus({ preventScroll: true })
  })

  function retryDetails() {
    setRetryRevision((current) => current + 1)
  }

  function renderResult() {
    if (details.loading) return <p role="status">출석 기록을 불러오는 중입니다.</p>
    if (details.error)
      return (
        <div className="attendance-calendar-error">
          <p role="alert">{details.error}</p>
          <Button
            size="lg"
            type="button"
            variant="outline"
            onFocus={(event) => {
              focusedRetryRef.current = event.currentTarget
            }}
            onBlur={() => {
              focusedRetryRef.current = null
            }}
            onClick={retryDetails}
          >
            출석 기록 다시 불러오기
          </Button>
        </div>
      )
    if (!details.result) return null
    if (mismatch && !synchronizingAttempted)
      return <p role="status">출석 기준일과 횟수를 다시 확인하고 있습니다.</p>
    if (mismatch)
      return (
        <div className="attendance-calendar-error">
          <p role="alert">출석 기준일 또는 횟수가 변경되었습니다. 다시 불러와 확인해주세요.</p>
          <Button size="lg" type="button" variant="outline" onClick={onRetry}>
            출석 기록 다시 불러오기
          </Button>
        </div>
      )
    return (
      <AttendanceCalendar
        startDate={summary.startDate}
        endDate={summary.endDate}
        entries={details.result.entries}
        detailButton={
          <AttendanceDetailsDialog
            memberName={member.name}
            phoneLast4={member.phoneLast4}
            entries={details.result.entries}
          />
        }
      />
    )
  }

  return (
    <section
      className="attendance-calendar-selection"
      aria-label="선택 회원 출석 기록"
      aria-busy={details.loading}
    >
      <h3>
        <Link
          className="member-name-link"
          ref={memberLinkRef}
          to={`/admin/${branch.slug}/members/${member.memberId}`}
        >
          <TruncatedText className="person-name" text={member.name} />
        </Link>
      </h3>
      {details.result && !mismatch && !details.loading && !details.error && (
        <p className="attendance-calendar-total">기간 전체 총 {details.result.entries.length}회</p>
      )}
      <p className="attendance-calendar-identity">전화 끝번호 {member.phoneLast4}</p>
      {renderResult()}
    </section>
  )
}

function memberContractType(contract: AttendanceMember['contract']) {
  if (!contract) return '—'
  return contract.type === 'sessions' ? '횟수권' : '개월권'
}

function memberWeeklyLimit(limit: number | undefined) {
  if (limit === undefined) return '—'
  return limit === UNLIMITED_WEEKLY_ATTENDANCE_DAYS ? '무제한' : limit + '일'
}

/** 서버가 조회 조건으로 확정한 회원 목록과 선택한 한 명의 같은 기간 달력을 표시한다. */
export function AttendanceSummaryPanel({
  result,
  members,
  revision,
  enabled = true,
  selectedMember,
  onSelect,
  onRefreshSummary,
}: {
  result: AttendanceMembersQueryResult
  members: AttendanceMember[]
  revision: number
  enabled?: boolean
  selectedMember: AttendanceMember | null
  onSelect: (member: AttendanceMember | null) => void
  onRefreshSummary: () => void
}) {
  const [attemptedKeys, setAttemptedKeys] = useState<string[]>([])
  const [manuallySelectedResult, setManuallySelectedResult] = useState<AttendanceMembersResult>()
  const synchronizationAttempts = useRef(new Set<string>())
  const listRef = useRef<HTMLDivElement>(null)
  const detailSlotRef = useRef<HTMLDivElement>(null)
  const selectedRowRef = useRef<HTMLButtonElement>(null)
  const savedScroll = useRef(0)
  const exploring = useRef(false)
  const selectionWasVisible = useRef(false)
  const wasEnabled = useRef(enabled)
  const committedRevision = useRef(revision)
  const pendingViewportFocus = useRef<{
    element: HTMLElement
    memberId: string | undefined
    revision: number
  } | null>(null)
  const [detailHost] = useState(() => {
    const host = document.createElement('div')
    host.className = 'attendance-calendar-detail-host'
    return host
  })
  const desktop = !useCompactAttendanceLayout()
  const detailTabOrder = useDetailTabOrder(detailHost, desktop && enabled)
  const { spaceRef, workspaceRef, reserveBeforeSelection, trimUnusedSpace } =
    useAttendanceSelectionScroll(desktop && enabled, revision)

  useLayoutEffect(() => {
    const space = spaceRef.current
    const main = space?.closest('main')
    const footer = main?.parentElement?.querySelector('footer')
    const heading = space?.parentElement?.querySelector('.attendance-calendar-heading')
    if (!enabled || !desktop || !space || !main || !footer) return
    const update = () => {
      // 바닥글 위치는 콘텐츠에 따라 움직이므로 높이와 각 조상의 하단 여백만 사용한다.
      let bottomSpacing = Number.parseFloat(getComputedStyle(main).paddingBottom)
      let ancestor = space.parentElement
      while (ancestor && ancestor !== main) {
        const style = getComputedStyle(ancestor)
        bottomSpacing +=
          Number.parseFloat(style.paddingBottom) +
          Number.parseFloat(style.borderBottomWidth) +
          Number.parseFloat(style.marginBottom)
        ancestor = ancestor.parentElement
      }
      const height =
        window.innerHeight -
        (space.getBoundingClientRect().top + window.scrollY) -
        footer.getBoundingClientRect().height -
        bottomSpacing
      space.toggleAttribute('data-list-document-flow', height < MINIMUM_ADMIN_LIST_HEIGHT)
      const next = `${height}px`
      if (space.style.getPropertyValue('--attendance-available-height') !== next)
        space.style.setProperty('--attendance-available-height', next)
    }
    let resizeFrame = 0
    const observer = new ResizeObserver(() => {
      window.cancelAnimationFrame(resizeFrame)
      resizeFrame = window.requestAnimationFrame(update)
    })
    for (const element of [main, footer, ...main.querySelectorAll('form, .page-heading')])
      observer.observe(element)
    if (heading) observer.observe(heading)
    window.addEventListener('resize', update)
    update()
    return () => {
      observer.disconnect()
      window.cancelAnimationFrame(resizeFrame)
      window.removeEventListener('resize', update)
      space.style.removeProperty('--attendance-available-height')
      space.removeAttribute('data-list-document-flow')
    }
  }, [desktop, enabled, result, spaceRef])

  useLayoutEffect(() => {
    committedRevision.current = revision
  }, [revision])

  const attachList = useCallback((list: HTMLDivElement | null) => {
    if (!list) return
    listRef.current = list
    return () => {
      if (!window.matchMedia(COMPACT_ATTENDANCE_QUERY).matches) savedScroll.current = list.scrollTop
      listRef.current = null
    }
  }, [])

  useLayoutEffect(() => {
    if (!desktop) {
      savedScroll.current = 0
      exploring.current = false
    }
  }, [desktop])

  useLayoutEffect(() => {
    if (!enabled) {
      pendingViewportFocus.current = null
      return
    }
    const parent = desktop
      ? detailSlotRef.current
      : selectedRowRef.current?.closest('.attendance-calendar-member')
    if (!parent) {
      pendingViewportFocus.current = null
      return
    }
    parent.appendChild(detailHost)
    const pending = pendingViewportFocus.current
    pendingViewportFocus.current = null
    if (
      pending &&
      pending.memberId === selectedMember?.memberId &&
      pending.revision === committedRevision.current &&
      pending.element.isConnected &&
      detailHost.contains(pending.element) &&
      document.activeElement === document.body
    )
      pending.element.focus({ preventScroll: true })
    return () => {
      const active = document.activeElement
      if (
        desktop !== !window.matchMedia(COMPACT_ATTENDANCE_QUERY).matches &&
        active instanceof HTMLElement &&
        active.isConnected &&
        active.matches(
          '.attendance-calendar-selection h3 a, .attendance-calendar-month-field select, .attendance-details-trigger, .attendance-calendar-error button',
        ) &&
        detailHost.contains(active)
      )
        pendingViewportFocus.current = {
          element: active,
          memberId: selectedMember?.memberId,
          revision: committedRevision.current,
        }
      detailHost.remove()
    }
  }, [desktop, detailHost, enabled, selectedMember?.memberId])

  const selectedRowIsVisible = useCallback(() => {
    const list = listRef.current
    const row = selectedRowRef.current
    if (!desktop || !list || !row) return false
    return selectedRowOffset(list, row) === 0
  }, [desktop])

  const revealSelectedRow = useCallback(() => {
    const list = listRef.current
    const row = selectedRowRef.current
    if (!desktop || !list || !row) return
    list.scrollTop += selectedRowOffset(list, row)
    selectionWasVisible.current = selectedRowIsVisible()
  }, [desktop, selectedRowIsVisible])

  useLayoutEffect(() => {
    const restoring = !wasEnabled.current && enabled
    wasEnabled.current = enabled
    if (enabled && result.members.length === 0) savedScroll.current = 0
    if (!enabled || !desktop || !listRef.current) return
    if (restoring) listRef.current.scrollTop = savedScroll.current
    exploring.current = false
    revealSelectedRow()
  }, [enabled, desktop, selectedMember?.memberId, result, revealSelectedRow])

  const handleDetailResize = useCallback(() => {
    trimUnusedSpace()
    if (!exploring.current || selectionWasVisible.current) revealSelectedRow()
  }, [revealSelectedRow, trimUnusedSpace])
  useAttendanceDetailResize(
    detailSlotRef,
    enabled && desktop,
    selectedMember?.memberId,
    handleDetailResize,
  )

  function handleTab(event: KeyboardEvent<HTMLDivElement>) {
    if (!desktop || event.key !== 'Tab' || !selectedRowRef.current) return
    const controls = detailHost.querySelectorAll<HTMLElement>(DETAIL_TAB_CONTROLS)
    const first = controls.item(0)
    const last = controls.item(controls.length - 1)
    if (!event.shiftKey && event.target === selectedRowRef.current && first) {
      event.preventDefault()
      first.focus()
      return
    }
    if (event.shiftKey && event.target === first) {
      event.preventDefault()
      selectedRowRef.current.focus()
      return
    }
    const selectedMemberElement = selectedRowRef.current.closest('.attendance-calendar-member')
    const nextRow = selectedMemberElement?.nextElementSibling?.querySelector<HTMLButtonElement>(
      '.attendance-calendar-member-choice',
    )
    if (event.shiftKey && event.target === nextRow && last) {
      event.preventDefault()
      last.focus()
      return
    }
    const lastRow = listRef.current?.querySelector<HTMLButtonElement>(
      '.attendance-calendar-member:last-child .attendance-calendar-member-choice',
    )
    if (!event.shiftKey && event.target === lastRow && lastRow !== selectedRowRef.current) {
      detailTabOrder.prepareTabExit(event.currentTarget)
      return
    }
    if (!event.shiftKey && event.target === last) {
      if (nextRow) {
        event.preventDefault()
        nextRow.focus()
        return
      }
      detailTabOrder.prepareTabExit(event.currentTarget, last)
    }
  }
  const selectedId = selectedMember?.memberId
  const showSelectionNotice = Boolean(result.excludedSelectedMemberId && !selectedMember)
  const preparedDetails =
    manuallySelectedResult !== result && result.selectedAttendance?.memberId === selectedId
      ? result.selectedAttendance
      : undefined

  if (!enabled) return null

  function renderMembers() {
    if (members.length === 0) return <p>검색 결과가 없습니다.</p>

    return (
      <div
        ref={workspaceRef}
        className="attendance-calendar-workspace"
        onKeyDown={handleTab}
        onFocusCapture={(event) => {
          if (!detailHost.contains(event.target)) return
          detailTabOrder.restore()
        }}
        onBlurCapture={(event) => {
          if (!desktop || !selectedRowRef.current) return
          if (!(event.relatedTarget instanceof HTMLElement)) return
          if (event.currentTarget.contains(event.relatedTarget)) return
          const selected = selectedRowRef.current.closest('.attendance-calendar-member')
          if (!selected) return
          const controls = detailHost.querySelectorAll<HTMLElement>(DETAIL_TAB_CONTROLS)
          const keep = selected.nextElementSibling ? null : controls.item(controls.length - 1)
          detailTabOrder.suppress(keep)
        }}
      >
        <div className="attendance-calendar-list-area">
          <div
            ref={attachList}
            className="attendance-calendar-members"
            data-admin-list="attendance-members"
            role="group"
            aria-label="회원별 출석 목록"
            onWheel={() => {
              exploring.current = true
            }}
            onTouchStart={() => {
              exploring.current = true
            }}
            onPointerDown={(event) => {
              if (event.target === event.currentTarget) exploring.current = true
            }}
            onScroll={() => {
              selectionWasVisible.current = selectedRowIsVisible()
            }}
            onFocusCapture={(event) => {
              detailTabOrder.restore()
              if (
                event.target instanceof HTMLElement &&
                event.target.classList.contains('attendance-calendar-member-choice') &&
                document.activeElement !== selectedRowRef.current
              )
                exploring.current = true
            }}
          >
            <div className="attendance-member-columns attendance-member-head" aria-hidden="true">
              <span>회원</span>
              <span>현재 회원권 유형</span>
              <span>남은 횟수</span>
              <span>주 출석 한도</span>
              <span>상태</span>
              <span>기간 전체 출석 횟수</span>
            </div>
            {members.map((member) => {
              const contract = member.contract
              const weeklyLimit =
                contract?.type === 'months' ? contract.weeklyAttendanceDays : undefined
              const selected = member.memberId === selectedId
              const descriptions = [`attendance-count-${member.memberId}`]
              if (member.contract) descriptions.push(`attendance-terms-${member.memberId}`)
              const status = member.status ?? (member.expired ? 'expired' : undefined)
              if (status) descriptions.push(`attendance-status-${member.memberId}`)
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
                  <div className="attendance-calendar-member-row">
                    <Button
                      size="lg"
                      variant="ghost"
                      ref={selected ? selectedRowRef : undefined}
                      type="button"
                      className="attendance-calendar-member-choice attendance-member-columns"
                      aria-label={`${member.name} 출석 기록 보기`}
                      aria-describedby={descriptions.join(' ')}
                      aria-pressed={selected}
                      onClick={() => {
                        if (!selected || preparedDetails) reserveBeforeSelection()
                        exploring.current = false
                        if (selected) revealSelectedRow()
                        setManuallySelectedResult(result)
                        onSelect(member)
                      }}
                    >
                      <TruncatedText text={member.name} />
                      <span>{memberContractType(contract)}</span>
                      <TruncatedText
                        text={
                          contract?.type === 'sessions' ? contract.remainingSessions + '회' : '—'
                        }
                      />
                      <span>
                        {memberWeeklyLimit(weeklyLimit)}
                        {contract && (
                          <span className="sr-only" id={'attendance-terms-' + member.memberId}>
                            {contract.type === 'sessions'
                              ? '횟수권 남은 ' + contract.remainingSessions + '회'
                              : '개월권 주 출석 한도 ' + memberWeeklyLimit(weeklyLimit)}
                          </span>
                        )}
                      </span>
                      <span
                        className="attendance-member-status"
                        data-status={status}
                        id={`attendance-status-${member.memberId}`}
                      >
                        {status ? <AdminStatusBadge status={status} /> : '—'}
                      </span>
                      <span
                        id={`attendance-count-${member.memberId}`}
                        className="attendance-calendar-member-count"
                      >
                        {member.count}회
                      </span>
                    </Button>
                  </div>
                  {selected &&
                    createPortal(
                      <SelectedMemberAttendance
                        key={selectionKey}
                        member={member}
                        summary={result}
                        revision={revision}
                        synchronizingAttempted={attemptedKeys.includes(selectionKey)}
                        preparedDetails={preparedDetails}
                        onSynchronize={synchronizeCounts}
                        onSynchronized={clearSynchronizationAttempt}
                        onRetry={retryCounts}
                      />,
                      detailHost,
                    )}
                </div>
              )
            })}
          </div>
        </div>
        <div ref={detailSlotRef} className="attendance-calendar-detail-slot">
          {!members.some((member) => member.memberId === selectedId) && (
            <InfoNotice className="attendance-calendar-selection-prompt">
              출석 기록을 확인할 회원을 선택해주세요.
            </InfoNotice>
          )}
        </div>
      </div>
    )
  }

  return (
    <div className="attendance-calendar-panel">
      <div className="attendance-calendar-heading">
        <h3 className="attendance-calendar-list-heading">회원별 출석 목록</h3>
      </div>
      {showSelectionNotice && (
        <InfoNotice className="attendance-calendar-selection-notice" role="status">
          선택한 회원이 만료 회원 제외 조건으로 목록에서 제외되었습니다.
          <br /> 만료 회원을 포함해 다시 조회한 뒤 회원을 선택해주세요.
        </InfoNotice>
      )}
      <div ref={spaceRef} className="attendance-calendar-space">
        {renderMembers()}
      </div>
    </div>
  )
}
