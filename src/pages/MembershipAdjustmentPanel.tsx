import { InfoNotice } from '../components/InfoNotice'
import {
  RequiredReasonField,
  type RequiredReasonFieldHandle,
} from '../components/ui/required-reason-field'
import { AdminMutationFeedback } from '../components/AdminMutationFeedback'
import { Button } from '../components/ui/button'
import { Input } from '../components/ui/input'
import { SelectControl } from '../components/SelectControl'
import { useId, useRef, useState } from 'react'
import { AdminActionDialog } from '../components/AdminActionDialog'
import type { ManagedMember } from '../domain/memberManagement'
import { addDays, calculateMembershipEndDate, daysUntil } from '../domain/membership'
import {
  adjustmentNeighbors,
  adjustmentStartIssue,
  adjustmentStartRange,
  RESERVATION_STARTED,
  type AdjustmentDateField,
} from '../domain/membershipAdjustment'
import { membershipEditConflict } from '../domain/membershipEditConflict'
import { ADMIN_LATEST_LOOKUP_FAILURE, type AdminSaveConflict } from '../domain/adminSaveConflict'
import { AdminSaveConflictDialog } from '../components/AdminSaveConflictDialog'
import { useMembershipAdjustmentReload } from '../hooks/useMembershipAdjustmentReload'
import { handledAdminMutationRejection, useAdminMutation } from '../hooks/useAdminMutation'
import { AdminAuthError } from '../services/adminAuth'
import type { MemberProfile } from '../services/memberManagement'
import { MembershipDateRejection } from '../services/membershipDateRejection'
import { saveMembershipAdjustment } from '../services/membershipPurchase'

const TITLE = '이용기간 변경'
const NO_AVAILABLE_START = '구매한 기간 전체가 들어갈 수 있는 새 시작일이 없습니다.'
const UNEDITABLE = '현재 회원권의 이용기간을 변경할 수 없습니다.'

type AdjustmentDraft = {
  scheduleId: string
  startDate: string
  endDate: string
  reason: string
  confirmed: boolean
}

function availableSchedules(member: ManagedMember, today: string) {
  return (
    member.membership?.schedules?.filter(
      (schedule) =>
        schedule.endDate >= today &&
        (schedule.startDate <= today ||
          schedule.canCorrectStart ||
          (schedule.isAdvance && schedule.durationMonths)),
    ) ?? []
  )
}

function initialDraft(member: ManagedMember, today: string): AdjustmentDraft {
  const initial = availableSchedules(member, today)[0]
  return {
    scheduleId: initial?.id ?? '',
    startDate: initial?.startDate ?? member.membership?.startDate ?? '',
    endDate: initial?.endDate ?? member.membership?.endDate ?? '',
    reason: '',
    confirmed: false,
  }
}

type RejectedDates = {
  periodId: string
  pending: boolean
  field?: AdjustmentDateField
  message?: string
}

function adjustmentEndMinimum(
  currentStartDate: string,
  startDate: string,
  earlierLimit: string,
  today: string,
  sessionEnd: string,
  durationMonths?: number,
) {
  const protectedEnd =
    durationMonths && startDate !== currentStartDate
      ? calculateMembershipEndDate(startDate, durationMonths)
      : earlierLimit
  return [protectedEnd, today, startDate, sessionEnd].sort().at(-1) ?? today
}

function endDateIssue(
  endDate: string,
  startDate: string,
  minimum: string,
  maximum: string | undefined,
) {
  try {
    addDays(startDate, 0)
    addDays(endDate, 0)
  } catch {
    return '변경할 마지막 이용일을 선택해 주세요.'
  }
  if (endDate < minimum) return `마지막 이용일은 ${minimum} 이상으로 선택해 주세요.`
  if (maximum && endDate > maximum) return `다음 회원권과 겹칩니다. ${maximum}까지 선택해 주세요.`
  return undefined
}

function describeChangedDays(days: number) {
  if (days > 0) return `${days}일 연장`
  if (days < 0) return `${Math.abs(days)}일 단축`
  return '이용일수 유지'
}

/** 선택한 이용권의 변경 전후 날짜를 확인하고 적격한 일정만 저장한다. */
export function MembershipAdjustmentPanel({
  member,
  today,
  onSaved,
  pauseRestriction,
}: {
  member: ManagedMember
  today: string
  onSaved: () => void
  pauseRestriction?: string
}) {
  const reasonField = useRef<RequiredReasonFieldHandle>(null)
  const [open, setOpen] = useState(false)
  const [input, setInput] = useState(() => initialDraft(member, today))
  const [profile, setProfile] = useState<MemberProfile>()
  const [rejection, setRejection] = useState<RejectedDates>()
  const [fieldRejection, setFieldRejection] = useState<Pick<RejectedDates, 'field' | 'message'>>()
  const [conflict, setConflict] = useState<AdminSaveConflict>()
  const [started, setStarted] = useState(false)
  const [scheduleUnavailable, setScheduleUnavailable] = useState(false)
  const mutation = useAdminMutation()
  const {
    refresh,
    cancel,
    failed: refreshFailed,
    refreshing,
  } = useMembershipAdjustmentReload(member.branchId, member.id)
  const startId = useId()
  const startInput = useRef<HTMLInputElement>(null)
  const startIssueId = useId()
  const startHintId = useId()
  const endDateId = useId()
  const endIssueId = useId()
  const endHintId = useId()

  const latest =
    profile && profile.member.version >= member.version && profile.today >= today
      ? profile
      : undefined
  const current = latest?.member ?? member
  const currentDay = latest?.today ?? today
  const period = current.membership
  const periodVersion = current.currentPeriodVersion
  const options = availableSchedules(current, currentDay)
  const picked = options.find((schedule) => schedule.id === input.scheduleId)
  const target = picked ?? period ?? member.membership
  if (!target) return null

  const canCorrectStart = picked?.canCorrectStart === true
  const pending = !!picked?.isAdvance && target.startDate > currentDay
  const sessions = period?.terms?.type === 'sessions'
  const { previous, next } = picked ? adjustmentNeighbors(period?.schedules ?? [], picked) : {}
  const maximum = next ? addDays(next.startDate, -1) : undefined
  const startRange =
    pending && picked?.durationMonths
      ? adjustmentStartRange(currentDay, picked.durationMonths, previous?.endDate, next?.startDate)
      : undefined
  const hasAlternateStart =
    canCorrectStart ||
    (!!startRange && (startRange.min !== target.startDate || startRange.max !== target.startDate))
  const changedStart = input.startDate !== target.startDate
  const lostStartEditingMessage = picked?.isAdvance
    ? RESERVATION_STARTED
    : '최신 회원권 상태에서는 시작일을 변경할 수 없습니다.'
  const forecastStartIssue =
    changedStart && pending ? adjustmentStartIssue(input.startDate, startRange) : undefined
  const missingStartIssue = input.startDate ? undefined : '시작일을 입력해주세요.'
  const startIssue = started
    ? lostStartEditingMessage
    : (missingStartIssue ??
      forecastStartIssue ??
      (fieldRejection?.field === 'startDate' ? fieldRejection.message : undefined))
  const minimum = adjustmentEndMinimum(
    target.startDate,
    startIssue ? target.startDate : input.startDate,
    pending ? (picked?.protectedEndDate ?? target.endDate) : input.startDate,
    currentDay,
    sessions ? target.endDate : '',
    !startIssue && pending ? (picked?.durationMonths ?? undefined) : undefined,
  )
  const endIssue =
    fieldRejection?.field === 'endDate'
      ? fieldRejection.message
      : endDateIssue(input.endDate, input.startDate, minimum, maximum)
  const endHint = picked && !startIssue ? endHintId : undefined
  const startHint = pending && !hasAlternateStart ? startHintId : undefined
  const issue = startIssue ?? endIssue
  const unchanged = input.endDate === target.endDate && !changedStart
  const fixedEnd = !hasAlternateStart && maximum === minimum && target.endDate === minimum
  const restricted =
    (changedStart && !canCorrectStart && !pending) ||
    scheduleUnavailable ||
    (Boolean(input.scheduleId) && !picked) ||
    !period ||
    !periodVersion ||
    (current.status !== 'active' && !pending && !canCorrectStart) ||
    (Boolean(membershipEditConflict(period.id, current, currentDay)) &&
      !(canCorrectStart && current.status === 'upcoming')) ||
    period.pauses.some((pause) => pause.startDate >= currentDay)
  const valid =
    !issue &&
    !unchanged &&
    !restricted &&
    !rejection &&
    !refreshing &&
    !(!profile && pauseRestriction) &&
    input.confirmed &&
    Boolean(input.reason.trim())
  const changedDays = issue
    ? 0
    : daysUntil(input.endDate, input.startDate) - daysUntil(target.endDate, target.startDate)
  const canOpen =
    Boolean(member.currentPeriodVersion) &&
    (member.status === 'active' ||
      availableSchedules(member, today).some(
        (schedule) => schedule.isAdvance || schedule.canCorrectStart,
      ))

  function openDialog() {
    setInput(initialDraft(current, currentDay))
    setRejection(undefined)
    setFieldRejection(undefined)
    setConflict(undefined)
    setStarted(false)
    setScheduleUnavailable(false)
    setOpen(true)
  }

  function closeDialog() {
    mutation.resetSettled()
    cancel()
    setOpen(false)
  }

  function dismissDialog() {
    closeDialog()
    if (rejection) onSaved()
  }

  function finishSave() {
    setProfile(undefined)
    closeDialog()
    onSaved()
  }

  function refreshSchedule(rejected: RejectedDates) {
    return refresh((latest) => {
      if (latest.member.withdrawnAt) {
        finishSave()
        return
      }
      const latestPeriod = latest.member.membership
      const matching = latestPeriod?.schedules?.find((schedule) => schedule.id === input.scheduleId)
      setProfile(latest)
      setScheduleUnavailable(
        latestPeriod?.id !== rejected.periodId || (Boolean(input.scheduleId) && !matching),
      )
      const reservationStarted =
        rejected.pending && matching?.isAdvance && matching.startDate <= latest.today
      const lostStartEditing =
        matching &&
        input.startDate !== matching.startDate &&
        canCorrectStart &&
        !matching.canCorrectStart
      setStarted(Boolean(reservationStarted || lostStartEditing))
      setFieldRejection({ field: rejected.field, message: rejected.message })
      setRejection(undefined)
      setInput((currentInput) => ({ ...currentInput, confirmed: false }))
    }, closeDialog)
  }

  function changeStart(startDate: string) {
    const newDateIssue =
      pending && startDate !== target?.startDate
        ? adjustmentStartIssue(startDate, startRange)
        : undefined
    const existingEnd = target?.endDate ?? input.endDate
    if (newDateIssue || !startDate || !picked?.durationMonths) {
      setFieldRejection(undefined)
      setInput({ ...input, startDate, endDate: existingEnd, confirmed: false })
      return
    }
    try {
      const endDate = calculateMembershipEndDate(startDate, picked.durationMonths)
      setFieldRejection(undefined)
      setInput({ ...input, startDate, endDate, confirmed: false })
    } catch (failure) {
      if (!(failure instanceof RangeError)) throw failure
      setFieldRejection({
        field: 'startDate',
        message: '구매 개월 수를 계산할 수 있는 시작일을 선택해주세요.',
      })
      setInput({ ...input, startDate, endDate: existingEnd, confirmed: false })
    }
  }

  function acceptCurrentStart() {
    if (!target) return
    setStarted(false)
    setFieldRejection(undefined)
    setInput({ ...input, startDate: target.startDate, endDate: target.endDate, confirmed: false })
  }

  function submit() {
    if (mutation.locked) return
    if (!valid || !period || !periodVersion) return
    return mutation.submit((key, csrf, version, signal) =>
      saveMembershipAdjustment(
        member.branchId,
        member.id,
        {
          ...(picked ? { scheduleId: picked.id } : {}),
          ...(canCorrectStart && changedStart ? { startDate: input.startDate } : {}),
          ...(pending ? { startDate: input.startDate, expectedPending: true } : {}),
          endDate: input.endDate,
          reason: input.reason,
          memberVersion: current.version,
          periodId: period.id,
          periodVersion,
        },
        key,
        csrf,
        version,
        signal,
      ).catch((error: unknown) => {
        if (
          !(error instanceof AdminAuthError) ||
          !(error instanceof MembershipDateRejection || error.status === 409)
        )
          throw error
        if (signal.aborted) return handledAdminMutationRejection
        const field =
          error instanceof MembershipDateRejection ? (error.field ?? 'endDate') : undefined
        setRejection({
          periodId: period.id,
          pending,
          field,
          message: field ? error.message : undefined,
        })
        setConflict('schedule-rejected')
        return handledAdminMutationRejection
      }),
    )
  }

  return (
    <>
      <Button
        size="lg"
        variant="outline"
        disabled={!!pauseRestriction || !canOpen}
        onClick={openDialog}
      >
        {TITLE}
      </Button>
      <AdminActionDialog
        open={open}
        title={TITLE}
        closeDisabled={mutation.locked || mutation.busy}
        saveUnconfirmed={mutation.saveUnconfirmed}
        onClose={dismissDialog}
      >
        <form
          className="registration-form"
          aria-label={TITLE}
          noValidate
          onSubmit={(event) => {
            event.preventDefault()
            void submit()?.then((saved) => {
              if (saved) finishSave()
            })
          }}
        >
          <fieldset
            className="registration-fields"
            disabled={mutation.locked || !!rejection || refreshing}
          >
            {options.length <= 1 && (
              <dl className="detail-list admin-dialog-details">
                <div>
                  <dt>변경할 회원권</dt>
                  <dd>{target.productName ?? '현재 이용권'}</dd>
                </div>
              </dl>
            )}
            {options.length > 1 && (
              <label className="form-field-wide">
                변경할 회원권
                <SelectControl
                  value={input.scheduleId}
                  disabled={scheduleUnavailable || started}
                  onChange={(event) => {
                    const nextSchedule = options.find(
                      (schedule) => schedule.id === event.target.value,
                    )
                    if (!nextSchedule) return
                    setFieldRejection(undefined)
                    setStarted(false)
                    setInput({
                      ...input,
                      scheduleId: nextSchedule.id,
                      startDate: nextSchedule.startDate,
                      endDate: nextSchedule.endDate,
                      confirmed: false,
                    })
                  }}
                >
                  {options.map((option) => (
                    <option key={option.id} value={option.id}>
                      {option.productName ?? '회원권'} · {option.startDate} ~ {option.endDate} ·{' '}
                      {option.startDate > currentDay ? '시작 전' : '이용 중'}
                    </option>
                  ))}
                </SelectControl>
              </label>
            )}
            <dl className="detail-list admin-dialog-details">
              <div>
                <dt>변경 전 이용기간</dt>
                <dd>
                  {target.startDate} ~ {target.endDate}
                </dd>
              </div>
            </dl>
            <fieldset className="form-field-wide membership-adjustment-dates">
              <legend>변경할 이용기간</legend>
              <div className="membership-adjustment-date-fields">
                <div>
                  <label htmlFor={startId}>시작일</label>
                  <Input
                    ref={startInput}
                    id={startId}
                    type="date"
                    value={input.startDate}
                    readOnly={(!canCorrectStart && !pending) || !hasAlternateStart || restricted}
                    required
                    min={hasAlternateStart ? startRange?.min : undefined}
                    max={hasAlternateStart ? startRange?.max : undefined}
                    aria-invalid={!!startIssue}
                    aria-describedby={startIssue ? startIssueId : startHint}
                    onChange={(event) => changeStart(event.target.value)}
                  />
                  {pending && !hasAlternateStart && (
                    <InfoNotice id={startHintId} className="field-hint">
                      {NO_AVAILABLE_START}
                    </InfoNotice>
                  )}
                  {startIssue && (
                    <p id={startIssueId} className="form-error" role="status">
                      {startIssue}
                    </p>
                  )}
                  {started && (
                    <Button type="button" variant="outline" onClick={acceptCurrentStart}>
                      현재 시작일 {target.startDate} 확인
                    </Button>
                  )}
                </div>
                <div>
                  <label htmlFor={endDateId}>새 마지막 이용일</label>
                  <Input
                    id={endDateId}
                    type="date"
                    min={minimum}
                    max={maximum}
                    required
                    readOnly={
                      started || restricted || fixedEnd || Boolean(maximum && maximum < minimum)
                    }
                    aria-invalid={!!endIssue && !startIssue}
                    aria-describedby={endIssue && !startIssue ? endIssueId : endHint}
                    value={input.endDate}
                    onChange={(event) => {
                      if (fieldRejection?.field === 'endDate') setFieldRejection(undefined)
                      setInput({ ...input, endDate: event.target.value, confirmed: false })
                    }}
                  />
                  {picked && !startIssue && (
                    <InfoNotice id={endHintId} className="field-hint">
                      선택 가능 날짜 {minimum}
                      {maximum ? ` ~ ${maximum}` : '부터'}
                    </InfoNotice>
                  )}
                  {endIssue && !startIssue && (
                    <p id={endIssueId} className="form-error" role="status">
                      {endIssue}
                    </p>
                  )}
                </div>
              </div>
              {(pending || canCorrectStart) &&
                (changedStart || input.endDate !== target.endDate) && (
                  <div className="membership-adjustment-date-reset">
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => {
                        acceptCurrentStart()
                        startInput.current?.focus()
                      }}
                    >
                      두 날짜 되돌리기
                    </Button>
                    <InfoNotice className="field-hint">
                      시작일과 마지막 이용일을 변경 전 날짜로 되돌립니다.
                    </InfoNotice>
                  </div>
                )}
            </fieldset>
            {open && (
              <RequiredReasonField
                ref={reasonField}
                label="변경 사유"
                value={input.reason}
                onChange={(reason) => setInput({ ...input, reason, confirmed: false })}
              />
            )}
            {!issue && !restricted && (
              <dl className="detail-list admin-dialog-details membership-action-result">
                <div>
                  <dt>변경 후 이용기간</dt>
                  <dd>
                    {input.startDate} ~ {input.endDate}
                  </dd>
                </div>
                <div>
                  <dt>변경 일수</dt>
                  <dd>{describeChangedDays(changedDays)}</dd>
                </div>
                {input.endDate === input.startDate && (
                  <div>
                    <dt>이용 가능일</dt>
                    <dd>{input.startDate} 하루</dd>
                  </div>
                )}
              </dl>
            )}
            {(restricted || (!profile && pauseRestriction)) && (
              <p className="form-error" role="alert">
                {(!profile && pauseRestriction) || UNEDITABLE}
              </p>
            )}
            <label>
              <input
                type="checkbox"
                required
                checked={input.confirmed}
                onChange={(event) => {
                  const confirmed = event.target.checked
                  if (confirmed) reasonField.current?.revealError()
                  setInput({ ...input, confirmed })
                }}
              />
              변경 전후 날짜와 사유를 확인했습니다
            </label>
          </fieldset>
          <AdminMutationFeedback
            mutation={mutation}
            onRetrySaved={finishSave}
            open={open}
            onRefresh={finishSave}
          />
          {refreshing && <p role="status">최신 일정을 불러오고 있어요.</p>}
          {rejection && refreshFailed && (
            <>
              <p className="form-error" role="alert">
                {ADMIN_LATEST_LOOKUP_FAILURE}
              </p>
              <Button
                type="button"
                variant="outline"
                onClick={() => void refreshSchedule(rejection)}
              >
                다시 불러오기
              </Button>
            </>
          )}
          {conflict && (
            <AdminSaveConflictDialog
              conflict={conflict}
              onConfirm={() => {
                setConflict(undefined)
                if (rejection) void refreshSchedule(rejection)
              }}
            />
          )}
          <div className="toolbar admin-action-footer">
            <Button
              size="lg"
              type="button"
              variant="outline"
              disabled={mutation.locked || mutation.busy}
              onClick={dismissDialog}
            >
              취소
            </Button>
            <Button
              size="lg"
              type="submit"
              disabled={mutation.locked || mutation.refreshRequired || !valid}
            >
              저장
            </Button>
          </div>
        </form>
      </AdminActionDialog>
    </>
  )
}
