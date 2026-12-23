import { MAX_MEMBER_SEARCH_LENGTH } from '../domain/memberManagement'
import { useEffect, useMemo, useState } from 'react'
import { useAttendanceMembers } from './useAttendanceMembers'
import { addDays } from '../domain/membership'
import type { AttendanceRangePreset, AttendanceRangeSelection } from '../domain/adminAttendance'
import {
  DEFAULT_ATTENDANCE_PAGE_MEMBER_FILTERS,
  type AttendanceMemberFilters,
} from '../domain/attendanceMembers'
import { attendanceRouteSearch, type AttendanceRouteData } from '../services/attendanceRoutes'

type AttendanceRangeDraft = {
  period: AttendanceRangePreset | 'custom'
  startDate: string
  endDate: string
  q: string
  includeExpired: boolean
  productIds: string[]
  inheritedPeriod?: AttendanceRangePreset
}

const NAME_SEARCH_DELAY_MS = 300

function dateError(value: string, label: string) {
  if (!value) return label + '을 입력해주세요.'
  try {
    addDays(value, 0)
  } catch {
    return label + '을 확인해주세요.'
  }
  return ''
}

function filterKey(selection: AttendanceRangeSelection, filters: AttendanceMemberFilters) {
  return attendanceRouteSearch({
    resource: 'members',
    selection,
    filters: { ...filters, productIds: filters.productIds && [...filters.productIds].sort() },
    revision: 0,
  })
}

/** 브라우저 필터와 적용된 조회를 연결하며, 상세 불일치만 확정한 날짜로 재동기화한다. */
export function useAttendanceFilterApplication(
  branchId: string,
  initial: Extract<AttendanceRouteData, { resource: 'members' }> | undefined,
  selectedMemberId?: string,
) {
  const initialSelection = initial?.selection ?? { period: 'today' as const }
  const [draft, setDraft] = useState<AttendanceRangeDraft>({
    period: 'period' in initialSelection ? initialSelection.period : 'custom',
    startDate: 'startDate' in initialSelection ? initialSelection.startDate : '',
    endDate: 'endDate' in initialSelection ? initialSelection.endDate : '',
    q: initial?.filters?.q ?? '',
    includeExpired:
      initial?.filters?.includeExpired ?? DEFAULT_ATTENDANCE_PAGE_MEMBER_FILTERS.includeExpired,
    productIds: initial?.filters?.productIds ?? [],
  })
  const [applied, setApplied] = useState<{
    selection: AttendanceRangeSelection
    filters: AttendanceMemberFilters
    selectedMemberId?: string
    refreshRange?: { startDate: string; endDate: string }
    revision: number
  }>({
    selection: initialSelection,
    filters: initial?.filters ?? DEFAULT_ATTENDANCE_PAGE_MEMBER_FILTERS,
    selectedMemberId: initial?.selectedMemberId,
    revision: initial?.revision ?? 0,
  })
  const [composing, setComposing] = useState(false)
  const current = useAttendanceMembers(
    branchId,
    applied.refreshRange ?? applied.selection,
    applied.filters,
    applied.revision,
    true,
    applied.selectedMemberId,
  )
  const confirmedRange = current.result ?? applied.refreshRange
  const inheritsAppliedPeriod =
    draft.period === 'custom' &&
    draft.inheritedPeriod !== undefined &&
    'period' in applied.selection &&
    draft.inheritedPeriod === applied.selection.period
  const inheritedRange = inheritsAppliedPeriod ? confirmedRange : undefined
  const startDate = inheritedRange?.startDate ?? draft.startDate
  const endDate = inheritedRange?.endDate ?? draft.endDate
  const selection = useMemo<AttendanceRangeSelection>(
    () => (draft.period === 'custom' ? { startDate, endDate } : { period: draft.period }),
    [draft.period, startDate, endDate],
  )
  const filters = useMemo<AttendanceMemberFilters>(
    () => ({
      q: draft.q.trim(),
      includeExpired: draft.includeExpired,
      ...(draft.productIds.length ? { productIds: [...draft.productIds].sort() } : {}),
    }),
    [draft.q, draft.includeExpired, draft.productIds],
  )
  const baselineKey = filterKey(applied.selection, applied.filters)
  const datesMatchConfirmedRange =
    draft.period === 'custom' &&
    confirmedRange?.startDate === startDate &&
    confirmedRange.endDate === endDate
  const filtersMatch = filterKey(applied.selection, filters) === baselineKey
  const conditionKey =
    filtersMatch && (inheritsAppliedPeriod || datesMatchConfirmedRange)
      ? baselineKey
      : filterKey(selection, filters)
  const startError = draft.period === 'custom' ? dateError(startDate, '시작일') : ''
  const invalidEndDate = draft.period === 'custom' ? dateError(endDate, '종료일') : ''
  const orderInvalid =
    draft.period === 'custom' && !startError && !invalidEndDate && startDate > endDate
  const endError =
    invalidEndDate || (orderInvalid ? '종료일은 시작일과 같거나 이후여야 합니다.' : '')
  const nameError =
    filters.q.length > MAX_MEMBER_SEARCH_LENGTH
      ? '이름 검색은 ' + MAX_MEMBER_SEARCH_LENGTH + '자까지 입력할 수 있습니다.'
      : ''
  const readyToApply = !composing && !startError && !endError && !nameError
  const waiting = readyToApply && conditionKey !== baselineKey
  const appliedName = applied.filters.q
  useEffect(() => {
    if (!waiting) return
    const apply = () =>
      setApplied((previous) => {
        if (filterKey(previous.selection, previous.filters) === conditionKey) return previous
        return {
          selection,
          filters,
          selectedMemberId,
          revision: previous.revision + 1,
        }
      })
    if (filters.q === appliedName) {
      apply()
      return
    }
    const timer = window.setTimeout(apply, NAME_SEARCH_DELAY_MS)
    return () => window.clearTimeout(timer)
  }, [waiting, conditionKey, selection, filters, selectedMemberId, appliedName])

  function retry() {
    setApplied((current) => ({ ...current, revision: current.revision + 1 }))
  }

  function refreshRange(startDate: string, endDate: string) {
    setApplied((current) => ({
      ...current,
      refreshRange: { startDate, endDate },
      selectedMemberId,
      revision: current.revision + 1,
    }))
  }

  return {
    draft: { ...draft, startDate, endDate },
    setDraft,
    current,
    composing,
    setComposing,
    applied,
    waiting,
    startError,
    endError,
    nameError,
    retry,
    refreshRange,
  }
}
