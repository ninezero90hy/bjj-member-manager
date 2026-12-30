import {
  RequiredReasonField,
  type RequiredReasonFieldHandle,
} from '../components/ui/required-reason-field'
import { TriangleAlert } from 'lucide-react'
import { Button } from '../components/ui/button'
import { Input, NoteInput } from '../components/ui/input'
import { useSearchParams } from 'react-router'
import { useEffect, useId, useRef, useState } from 'react'
import { ReservationStart, SessionReservationFields } from './SessionReservationFields'
import { SelectControl } from '../components/SelectControl'
import { AdminActionDialog } from '../components/AdminActionDialog'
import { AdminSaveRetryDialog } from '../components/AdminSaveRetryDialog'
import { AdminSaveConflictDialog } from '../components/AdminSaveConflictDialog'
import type { ManagedMember } from '../domain/memberManagement'
import { InfoNotice } from '../components/InfoNotice'
import {
  PAYMENT_METHODS,
  parseSessionReservationTerm,
  SESSION_MEMBERSHIP_CONTRACT_NOTICE,
  type PurchaseInput,
} from '../domain/membershipPurchase'
import { UNLIMITED_WEEKLY_ATTENDANCE_DAYS } from '../domain/membershipProductTerms'
import {
  MEMBERSHIP_PURCHASE_START_OVERLAP,
  planSessionReservation,
  type SessionReservationTerm,
  calculateMembershipEndDate,
  type MembershipPurchasePlan,
  defaultMembershipPurchaseStart,
  membershipPurchaseBaseForProduct,
  membershipPurchaseExtendsPeriod,
  membershipPurchaseIsPaused,
  membershipPurchaseStartOverlaps,
  minimumMembershipPurchaseStart,
  minimumPurchaseEndDate,
  nextMembershipPurchaseStart,
  planMembershipPurchase,
  planMonthlyPurchaseDates,
  planPrepaidMonthlyMembership,
  sessionPurchaseBlockReason,
  sessionPurchaseEndDateError,
} from '../domain/membership'
import { productManagement } from '../services/productManagement'
import type { MemberProfile } from '../services/memberManagement'
import { requiresAdminSessionRefresh } from '../services/adminAuth'
import { useAdminAuth } from '../hooks/useAdminAuth'
import {
  useMembershipPurchaseMutation,
  type PurchaseConflict,
} from '../hooks/useMembershipPurchaseMutation'

type ProductList = Awaited<ReturnType<typeof productManagement.list>>
const paymentLabels = { cash: '현금', card: '카드', bank_transfer: '계좌이체', other: '기타' }

function canRequestReservation(member: ManagedMember) {
  const type = member.membership?.terms?.type
  if (member.status === 'paused') return type === 'months'
  return member.status === 'active' && (type === 'months' || type === 'sessions')
}

function hasPendingPurchase(member: ManagedMember, today: string) {
  if (member.reservation?.type === 'membership') return true
  return (
    canRequestReservation(member) &&
    member.membership?.schedules?.some((schedule) => schedule.startDate > today) === true
  )
}

function purchasePresentation(member: ManagedMember) {
  if (!member.membership) return { title: '회원권 등록', variant: 'initial' }
  if (member.reservation?.type === 'membership')
    return { title: '회원권 예약 구매', variant: 'reservation' }
  if (member.status === 'expired' || member.status === 'refunded')
    return { title: '새 회원권 등록', variant: 'renewal' }
  if (canRequestReservation(member)) return { title: '회원권 예약 구매', variant: 'reservation' }
  return { title: '회원권 추가 구매', variant: 'additional' }
}

const SESSION_OPTION_BATCH_SIZE = 100

function InitialSessionsField({
  total,
  value,
  onChange,
}: {
  total: number
  value: number | null
  onChange: (value: number) => void
}) {
  const [first, setFirst] = useState(1)
  const currentFirst = Math.min(
    first,
    Math.floor((total - 1) / SESSION_OPTION_BATCH_SIZE) * SESSION_OPTION_BATCH_SIZE + 1,
  )
  const count = Math.min(SESSION_OPTION_BATCH_SIZE, total - currentFirst + 1)
  const choices = Array.from({ length: count }, (_, index) => currentFirst + index)
  const outsideTotal = value !== null && (value < 1 || value > total)
  if (value !== null && !outsideTotal && !choices.includes(value)) choices.push(value)
  return (
    <div>
      <label>
        초기 남은 횟수
        <SelectControl
          required
          value={value ?? ''}
          ref={(element) => {
            if (element && value === null) element.selectedIndex = -1
          }}
          onChange={(event) => onChange(Number(event.target.value))}
        >
          {outsideTotal && (
            <option value={value} disabled>
              {value}회 (기존 입력)
            </option>
          )}
          {choices.map((choice) => (
            <option key={choice} value={choice}>
              {choice}회
            </option>
          ))}
        </SelectControl>
      </label>
      {(value === null || outsideTotal) && (
        <p className="form-error">초기 남은 횟수를 다시 선택해주세요.</p>
      )}
      {total > SESSION_OPTION_BATCH_SIZE && (
        <div className="toolbar">
          <Button
            type="button"
            variant="outline"
            disabled={currentFirst === 1}
            onClick={() => setFirst(currentFirst - SESSION_OPTION_BATCH_SIZE)}
          >
            이전 횟수
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={total - currentFirst < SESSION_OPTION_BATCH_SIZE}
            onClick={() => setFirst(currentFirst + SESSION_OPTION_BATCH_SIZE)}
          >
            다음 횟수
          </Button>
        </div>
      )}
    </div>
  )
}

function PurchaseForm({
  member: initialMember,
  today: initialToday,
  onSaved,
  onReload,
  open,
  onClose,
}: {
  member: ManagedMember
  today: string
  onSaved: () => void
  onReload: () => void
  open: boolean
  onClose: () => void
}) {
  const { session, refreshSession } = useAdminAuth()
  const reasonField = useRef<RequiredReasonFieldHandle>(null)
  const [revision, setRevision] = useState(0)
  const productField = useRef<HTMLSelectElement>(null)
  const reloadButton = useRef<HTMLButtonElement>(null)
  const [conflict, setConflict] = useState<{
    profile?: MemberProfile
    startOverlaps: boolean
  }>()
  const member = conflict?.profile?.member ?? initialMember
  const today = conflict?.profile?.today ?? initialToday
  const [selection, setSelection] = useState({
    id: '',
    productName: '',
    productVersion: 0,
    method: 'cash',
    actualPaidDate: today,
    monthlyEndDate: undefined as string | undefined,
    endDateReason: '',
    note: '',
    confirmed: false,
    startDate: today,
    endDate: '',
    reservationMode: undefined as SessionReservationTerm['mode'] | undefined,
    reservationValue: '',
    initialRemainingSessions: undefined as number | null | undefined,
    initialRemainingReason: '',
  })
  const [confirmedSummaryKey, setConfirmedSummaryKey] = useState<string>()
  const key = JSON.stringify([member.branchId, session?.admin.version, revision])
  const [state, setState] = useState<{ key: string; result?: ProductList; error?: string }>()
  const result = state?.key === key ? state.result : undefined
  const error = state?.key === key ? state.error : undefined
  const membership = member.membership
  const currentCanExtend = membershipPurchaseExtendsPeriod(membership, today)
  const paused = membershipPurchaseIsPaused(membership, today)
  const reserveNext = canRequestReservation(initialMember)
  const reservationPending = hasPendingPurchase(member, today)
  const membershipRestriction =
    (reserveNext ? undefined : sessionPurchaseBlockReason(membership, today)) ??
    (reservationPending ? '이미 예약된 회원권이 있습니다.' : undefined) ??
    ((!reserveNext && currentCanExtend) || (reserveNext && !canRequestReservation(member))
      ? '최신 이용 상태에서 구매 가능한 회원권을 확인해주세요.'
      : undefined)
  const availableProducts =
    membershipRestriction || paused
      ? []
      : (result?.products.filter((product) => product.isActive) ?? [])
  const selected = availableProducts.find(
    (product) => product.id === selection.id && product.version === selection.productVersion,
  )
  const purchaseBase = membershipPurchaseBaseForProduct(membership, selected?.type, today)
  const minimumStart = minimumMembershipPurchaseStart(purchaseBase)
  const showStartDate = !!selected
  const estimatedStart = reserveNext && membership?.terms?.type === 'sessions'
  const reservationStart =
    reserveNext && membership ? nextMembershipPurchaseStart(membership.endDate) : undefined
  const sessionReservation = (() => {
    if (!reservationStart || selected?.type !== 'sessions' || !selection.reservationMode)
      return undefined
    try {
      return parseSessionReservationTerm(
        selection.reservationMode === 'fixed'
          ? { mode: 'fixed', endDate: selection.reservationValue }
          : { mode: selection.reservationMode, value: Number(selection.reservationValue) },
      )
    } catch {
      return undefined
    }
  })()
  const reservationDates = (() => {
    if (!reserveNext || !membership || !selected) return undefined
    try {
      if (selected.type === 'months')
        return planPrepaidMonthlyMembership(membership.endDate, selected.durationMonths)
      if (sessionReservation) return planSessionReservation(membership.endDate, sessionReservation)
    } catch {
      return undefined
    }
  })()
  const reservationDaysError =
    selection.reservationMode === 'days' && selection.reservationValue && !reservationDates
      ? '이용 가능한 날짜 범위에 맞춰 1일 이상의 정수로 입력해 주세요.'
      : undefined
  const startDate = reservationStart ?? selection.startDate
  const hasStartOverlap =
    showStartDate &&
    !reserveNext &&
    (conflict?.startOverlaps || membershipPurchaseStartOverlaps(purchaseBase, startDate ?? ''))
  const sessionEndDateError = sessionPurchaseEndDateError(startDate, selection.endDate, today)
  const sessionMinimumStart = selected?.type === 'sessions' ? minimumStart : undefined
  const startDescription = hasStartOverlap
    ? 'purchase-start-overlap'
    : sessionMinimumStart && 'purchase-session-minimum-start'
  const outsideDateRange = purchaseBase?.status === 'active' && minimumStart === undefined
  const reservedPause = currentCanExtend
    ? membership?.pauses.find((pause) => pause.startDate > today)
    : undefined
  const pauseNotice = paused ? '휴회 중에는 회원권을 추가 구매할 수 없습니다.' : undefined
  const reservationNotice = reservedPause
    ? `예약 휴회(${reservedPause.startDate} ~ ${reservedPause.endDate})가 있는 동안 회원권을 추가 구매할 수 없습니다.`
    : undefined
  const blockReason =
    pauseNotice ??
    reservationNotice ??
    membershipRestriction ??
    (outsideDateRange ? '구매 시작일이 지원 날짜 범위를 벗어납니다.' : undefined)
  const initialRemaining =
    selection.initialRemainingSessions === 0 ? null : selection.initialRemainingSessions
  const sessionPurchase =
    selected?.type === 'sessions' && !reserveNext
      ? {
          startDate: startDate ?? '',
          endDate: selection.endDate,
          initialRemainingSessions: initialRemaining ?? selected.totalSessions,
          initialRemainingReason: selection.initialRemainingReason,
        }
      : undefined
  const mutation = useMembershipPurchaseMutation(member.branchId, member.id, applyConflict)
  function purchasePlan(): (MembershipPurchasePlan & { defaultEndDate?: string }) | undefined {
    if (!selected || blockReason || hasStartOverlap || (reserveNext && !reservationDates))
      return undefined
    if (selected.type === 'sessions' && initialRemaining === null) return undefined
    try {
      if (selected.type === 'months') {
        const dates = planMonthlyPurchaseDates(
          startDate,
          selected.durationMonths,
          today,
          reservationDates?.endDate ?? selection.monthlyEndDate,
        )
        return {
          ...dates,
          extending: false,
          calculatedStartDate: startDate,
          periodStartDate: startDate,
          periodEndDate: dates.calculatedEndDate,
        }
      }
      if (reservationDates)
        return {
          extending: false,
          calculatedStartDate: reservationDates.startDate,
          calculatedEndDate: reservationDates.endDate,
          periodStartDate: reservationDates.startDate,
          periodEndDate: reservationDates.endDate,
          daysDelta: 0,
        }
      if (sessionPurchase) return planMembershipPurchase(purchaseBase, sessionPurchase, today)
    } catch {
      return undefined
    }
  }
  const plan = purchasePlan()
  const monthlyEndReasonRequired =
    !!plan?.defaultEndDate && plan.calculatedEndDate !== plan.defaultEndDate
  let automaticEndDate = ''
  if (selected?.type === 'months' && startDate) {
    try {
      automaticEndDate = calculateMembershipEndDate(startDate, selected.durationMonths)
    } catch {
      automaticEndDate = ''
    }
  }
  const monthlyEndValue = reservationDates?.endDate ?? selection.monthlyEndDate ?? automaticEndDate
  const minimumEndDate = minimumPurchaseEndDate(startDate, today)
  const invalidMonthlyEnd =
    selected?.type === 'months' && Boolean(monthlyEndValue && monthlyEndValue < minimumEndDate)
  const purchaseSummary =
    plan && selected
      ? {
          productId: selected.id,
          productVersion: selected.version,
          currentPeriod: membership ? `${membership.startDate} ~ ${membership.endDate}` : '없음',
          calculatedStartDate: plan.calculatedStartDate,
          calculatedEndDate: plan.calculatedEndDate,
          savedPeriod: `${plan.periodStartDate} ~ ${plan.periodEndDate} (새 기간 등록)`,
          initialRemainingSessions: sessionPurchase?.initialRemainingSessions,
        }
      : undefined
  const summaryKey = purchaseSummary ? JSON.stringify(purchaseSummary) : undefined
  const confirmationChanged =
    selection.confirmed && summaryKey !== undefined && summaryKey !== confirmedSummaryKey
  const selectionUnavailable = Boolean(
    result && !mutation.reloadRequired && selection.id && !selected,
  )
  if (confirmationChanged || (selectionUnavailable && selection.confirmed))
    setSelection({ ...selection, confirmed: false })
  const confirmed = selection.confirmed && !confirmationChanged && !selectionUnavailable
  const initialReasonRequired =
    selected?.type === 'sessions' &&
    !!sessionPurchase &&
    sessionPurchase.initialRemainingSessions !== selected.totalSessions
  const ready =
    !!purchaseSummary &&
    !mutation.reloadRequired &&
    !mutation.saveConflict &&
    member.withdrawnAt === null &&
    member.currentPeriodVersion !== undefined &&
    confirmed &&
    !!selection.actualPaidDate &&
    selection.actualPaidDate <= today &&
    (!monthlyEndReasonRequired || !!selection.endDateReason.trim()) &&
    (selected?.type !== 'sessions' ||
      (reserveNext
        ? !!sessionReservation
        : sessionPurchase && sessionPurchase.initialRemainingSessions <= selected.totalSessions)) &&
    (!initialReasonRequired || !!selection.initialRemainingReason.trim())
  useEffect(() => {
    if (!session) return
    const controller = new AbortController()
    void productManagement
      .list(member.branchId, session.admin.version, controller.signal)
      .then((saved) => {
        if (!controller.signal.aborted) setState({ key, result: saved })
      })
      .catch((failure: unknown) => {
        if (controller.signal.aborted) return
        if (requiresAdminSessionRefresh(failure)) {
          void refreshSession()
          return
        }
        setState({ key, error: '구매 상품을 불러오지 못했습니다.' })
      })
    return () => controller.abort()
  }, [member.branchId, session, refreshSession, key])

  function applyConflict({
    profile,
    productList,
    productId,
    submittedStart,
    startOverlaps,
    requestedByUser,
  }: PurchaseConflict) {
    const displayedStart = showStartDate ? startDate : undefined
    const attemptedStart = requestedByUser ? displayedStart : submittedStart
    const expiredAfterRefresh = profile?.member.status === 'expired'
    const refreshedBase = profile
      ? membershipPurchaseBaseForProduct(profile.member.membership, selected?.type, profile.today)
      : undefined
    const refreshedDefault = profile
      ? defaultMembershipPurchaseStart(refreshedBase, profile.today)
      : undefined
    const draftStart = attemptedStart ?? (expiredAfterRefresh ? refreshedDefault : undefined)
    const serverStartOverlap =
      startOverlaps && selection.id === productId && draftStart === submittedStart
    setConflict((previous) => ({
      profile: profile ?? previous?.profile,
      startOverlaps: serverStartOverlap,
    }))
    const latestProduct = productList?.products.find((product) => product.id === selection.id)
    if (productList) setState({ key, result: productList })
    const productChanged = latestProduct && latestProduct.version !== selection.productVersion
    const needsNewConfirmation =
      productChanged ||
      (selected?.type !== 'sessions' && profile !== undefined && profile.today !== today) ||
      (member.status !== 'expired' && expiredAfterRefresh)
    if (draftStart || needsNewConfirmation)
      setSelection((current) => ({
        ...current,
        ...(draftStart ? { startDate: draftStart } : {}),
        ...(productChanged ? { productVersion: latestProduct.version } : {}),
        ...(needsNewConfirmation ? { confirmed: false } : {}),
      }))
  }
  function closeDialog() {
    onClose()
    if (conflict?.profile || mutation.reloadRequired) onReload()
  }

  const unavailableValues = {
    시작일: selection.startDate,
    '마지막 이용일': selection.endDate || selection.monthlyEndDate,
    '마지막 이용일 변경 사유': selection.endDateReason,
    '초기 남은 횟수': selection.initialRemainingSessions,
    '초기 남은 횟수 변경 사유': selection.initialRemainingReason,
  }
  const { title, variant } = purchasePresentation(initialMember)
  return (
    <AdminActionDialog
      open={open}
      title={title}
      closeDisabled={mutation.locked || !!mutation.saveConflict}
      saveUnconfirmed={mutation.saveUnconfirmed}
      onClose={closeDialog}
    >
      <section aria-label="회원권 구매">
        {error && (
          <div className="form-error" role="alert">
            <p>{error}</p>
            <Button
              size="lg"
              variant="outline"
              type="button"
              onClick={() => setRevision((current) => current + 1)}
            >
              상품 다시 조회
            </Button>
          </div>
        )}
        {!error && !result && <p role="status">판매 상품을 불러오는 중입니다.</p>}
        {result && availableProducts.length === 0 && (
          <InfoNotice>
            등록 가능한 상품이 없습니다.
            <br /> 기본 설정에서 확인해주세요.
          </InfoNotice>
        )}
        <form
          className="registration-form membership-purchase-form"
          onSubmit={(event) => {
            event.preventDefault()
            if (mutation.locked) return
            const method = PAYMENT_METHODS.find((candidate) => candidate === selection.method)
            if (!selected || !method || !ready) return
            const input: PurchaseInput = {
              productId: selected.id,
              productVersion: selected.version,
              memberVersion: member.version,
              periodId: member.membership?.id ?? null,
              periodVersion: member.currentPeriodVersion ?? null,
              method,
              actualPaidDate: selection.actualPaidDate,
              note: selection.note,
              expectedToday: today,
              termsConfirmed: true,
              ...(sessionPurchase ? { sessionPurchase } : {}),
              ...(sessionReservation ? { sessionReservation } : {}),
              ...(reserveNext ? { reserveNext: true } : {}),
              ...(selected.type === 'months' && !reserveNext
                ? {
                    startDate,
                    ...(monthlyEndReasonRequired
                      ? { endDate: monthlyEndValue, endDateReason: selection.endDateReason }
                      : {}),
                  }
                : {}),
            }
            void mutation.submit(input).then((saved) => {
              if (saved) onSaved()
            })
          }}
        >
          <fieldset
            className="registration-fields"
            disabled={mutation.locked || mutation.reloading}
          >
            <div className="purchase-product-field">
              <label>
                상품
                <SelectControl
                  ref={productField}
                  required
                  value={selection.id}
                  aria-describedby={
                    blockReason || selectionUnavailable ? 'purchase-product-restriction' : undefined
                  }
                  onChange={(event) => {
                    const product = availableProducts.find(
                      (candidate) => candidate.id === event.target.value,
                    )
                    if (conflict) setConflict({ ...conflict, startOverlaps: false })
                    const productBase = membershipPurchaseBaseForProduct(
                      membership,
                      product?.type,
                      today,
                    )
                    setSelection({
                      ...selection,
                      id: product?.id ?? '',
                      productName: product?.name ?? '',
                      productVersion: product?.version ?? 0,
                      confirmed: false,
                      startDate: defaultMembershipPurchaseStart(productBase, today),
                      endDate: '',
                      reservationMode: undefined,
                      reservationValue: '',
                      monthlyEndDate: undefined,
                      endDateReason: '',
                      initialRemainingSessions: undefined,
                      initialRemainingReason: '',
                    })
                  }}
                >
                  <option value="">상품을 선택해주세요</option>
                  {selection.id && !selected && (
                    <option value={selection.id} disabled>
                      {selection.productName} (구매 불가)
                    </option>
                  )}
                  {availableProducts.map((product) => (
                    <option key={product.id} value={product.id}>
                      {product.name} ·{' '}
                      {product.type === 'months'
                        ? `${product.durationMonths}개월`
                        : `${product.totalSessions}회`}
                    </option>
                  ))}
                </SelectControl>
              </label>
              {(blockReason || selectionUnavailable) && (
                <InfoNotice id="purchase-product-restriction">
                  {blockReason || '선택한 상품을 구매할 수 없습니다. 다른 상품을 선택해주세요.'}
                </InfoNotice>
              )}
            </div>
            {selectionUnavailable && (
              <dl
                className="detail-list admin-dialog-details form-field-wide"
                aria-label="입력한 구매 정보"
              >
                {Object.entries(unavailableValues).map(([label, value]) =>
                  value ? (
                    <div key={label}>
                      <dt>{label}</dt>
                      <dd>{value}</dd>
                    </div>
                  ) : null,
                )}
              </dl>
            )}
            <label>
              결제 수단
              <SelectControl
                value={selection.method}
                onChange={(event) => setSelection({ ...selection, method: event.target.value })}
              >
                {PAYMENT_METHODS.map((method) => (
                  <option key={method} value={method}>
                    {paymentLabels[method]}
                  </option>
                ))}
              </SelectControl>
            </label>
            <label>
              실제 결제일
              <Input
                type="date"
                required
                max={today}
                value={selection.actualPaidDate}
                onChange={(event) =>
                  setSelection({
                    ...selection,
                    actualPaidDate: event.target.value,
                    confirmed: false,
                  })
                }
              />
            </label>
            {selected?.type === 'months' && (
              <dl className="detail-list admin-dialog-details">
                <div>
                  <dt>주 출석 가능일</dt>
                  <dd>
                    {selected.weeklyAttendanceDays === UNLIMITED_WEEKLY_ATTENDANCE_DAYS
                      ? '7일 (무제한, 상품 기준)'
                      : `${selected.weeklyAttendanceDays}일 (상품 기준)`}
                  </dd>
                </div>
              </dl>
            )}
            {reservationStart && selected?.type === 'sessions' && (
              <SessionReservationFields
                key={selected.id}
                start={reservationStart}
                estimated={estimatedStart}
                mode={selection.reservationMode}
                value={selection.reservationValue}
                daysError={reservationDaysError}
                onChange={(reservationMode, reservationValue) =>
                  setSelection({
                    ...selection,
                    reservationMode,
                    reservationValue,
                    confirmed: false,
                  })
                }
              />
            )}
            {reservationStart && selected?.type !== 'sessions' && estimatedStart && (
              <ReservationStart start={reservationStart} estimated={estimatedStart} />
            )}
            {showStartDate &&
              (!reserveNext || (selected?.type === 'months' && !estimatedStart)) && (
                <div>
                  <label>
                    시작일
                    <Input
                      type="date"
                      required
                      min={minimumStart}
                      value={startDate ?? ''}
                      readOnly={reserveNext}
                      aria-invalid={Boolean(hasStartOverlap)}
                      aria-describedby={startDescription}
                      onChange={(event) => {
                        if (conflict?.startOverlaps)
                          setConflict({ ...conflict, startOverlaps: false })
                        setSelection({
                          ...selection,
                          startDate: event.target.value,
                          monthlyEndDate: undefined,
                          endDateReason: '',
                          confirmed: false,
                        })
                      }}
                    />
                  </label>
                  {hasStartOverlap && (
                    <p
                      id="purchase-start-overlap"
                      className="form-error tw:flex tw:items-center tw:gap-1"
                      role="alert"
                    >
                      <TriangleAlert size={14} aria-hidden="true" />
                      {MEMBERSHIP_PURCHASE_START_OVERLAP}
                    </p>
                  )}
                  {!hasStartOverlap && sessionMinimumStart && (
                    <InfoNotice id="purchase-session-minimum-start" className="field-hint">
                      {sessionMinimumStart}부터 선택할 수 있습니다.
                    </InfoNotice>
                  )}
                </div>
              )}
            {selected?.type === 'months' && !estimatedStart && (
              <>
                <div>
                  <label>
                    마지막 이용일
                    <Input
                      type="date"
                      required
                      min={minimumEndDate}
                      value={monthlyEndValue}
                      readOnly={reserveNext}
                      aria-invalid={invalidMonthlyEnd}
                      aria-describedby={
                        invalidMonthlyEnd ? 'purchase-monthly-end-error' : undefined
                      }
                      onChange={(event) =>
                        setSelection({
                          ...selection,
                          monthlyEndDate: event.target.value,
                          confirmed: false,
                        })
                      }
                    />
                  </label>
                  {invalidMonthlyEnd && (
                    <p id="purchase-monthly-end-error" className="form-error" role="alert">
                      마지막 이용일은 오늘과 시작일보다 앞설 수 없습니다.
                    </p>
                  )}
                </div>
                {monthlyEndReasonRequired && (
                  <RequiredReasonField
                    label="마지막 이용일 변경 사유"
                    value={selection.endDateReason}
                    onChange={(endDateReason) => setSelection({ ...selection, endDateReason })}
                  />
                )}
              </>
            )}
            {selected?.type === 'sessions' && sessionPurchase && (
              <>
                <div>
                  <label>
                    마지막 이용일
                    <Input
                      type="date"
                      required
                      min={minimumEndDate}
                      value={selection.endDate}
                      aria-invalid={!!sessionEndDateError}
                      aria-describedby={
                        sessionEndDateError ? 'purchase-session-end-error' : undefined
                      }
                      onChange={(event) =>
                        setSelection({
                          ...selection,
                          endDate: event.target.value,
                          confirmed: false,
                        })
                      }
                    />
                  </label>
                  {sessionEndDateError && (
                    <p id="purchase-session-end-error" className="form-error" role="alert">
                      {sessionEndDateError}
                    </p>
                  )}
                </div>
                <dl className="detail-list admin-dialog-details">
                  <div>
                    <dt>총 횟수</dt>
                    <dd>{selected.totalSessions}회</dd>
                  </div>
                </dl>
                <InitialSessionsField
                  key={selected.id}
                  total={selected.totalSessions}
                  value={
                    initialRemaining === null ? null : sessionPurchase.initialRemainingSessions
                  }
                  onChange={(value) =>
                    setSelection({
                      ...selection,
                      initialRemainingSessions: value,
                      initialRemainingReason: '',
                      confirmed: false,
                    })
                  }
                />
                {open && initialReasonRequired && (
                  <RequiredReasonField
                    key={`${selected.id}:${sessionPurchase.initialRemainingSessions}`}
                    ref={reasonField}
                    label="초기 남은 횟수 변경 사유"
                    value={selection.initialRemainingReason}
                    onChange={(reason) =>
                      setSelection({ ...selection, initialRemainingReason: reason })
                    }
                  />
                )}
              </>
            )}
            <label className="form-field-wide">
              메모 (선택)
              <NoteInput
                maxLength={2000}
                placeholder="선택 입력"
                value={selection.note}
                onChange={(event) => setSelection({ ...selection, note: event.target.value })}
              />
            </label>
            {plan && purchaseSummary && (
              <div className="purchase-period-review form-field-wide">
                <h3>이용기간 확인</h3>
                <dl className="detail-list admin-dialog-details">
                  {membership && (
                    <div>
                      <dt>현재 이용기간</dt>
                      <dd>{purchaseSummary.currentPeriod}</dd>
                    </div>
                  )}
                  <div>
                    <dt>{estimatedStart ? '예상 시작일' : '이번 구매 시작일'}</dt>
                    <dd>{plan.calculatedStartDate}</dd>
                  </div>
                  {(!estimatedStart || sessionReservation?.mode === 'fixed') && (
                    <div>
                      <dt>이번 구매 마지막 이용일</dt>
                      <dd>{plan.calculatedEndDate}</dd>
                    </div>
                  )}
                  {sessionPurchase && (
                    <div>
                      <dt>초기 남은 횟수</dt>
                      <dd>{sessionPurchase.initialRemainingSessions}회</dd>
                    </div>
                  )}
                  {!reserveNext && (
                    <div className="purchase-period-result">
                      <dt>저장 후 전체 이용기간</dt>
                      <dd>{purchaseSummary.savedPeriod}</dd>
                    </div>
                  )}
                </dl>
              </div>
            )}
            <div
              className={
                variant === 'additional'
                  ? 'purchase-contract purchase-contract-compact form-field-wide'
                  : 'purchase-contract form-field-wide'
              }
            >
              <h3>판매 조건</h3>
              {selected && (
                <dl className="detail-list admin-dialog-details">
                  <div>
                    <dt>상품</dt>
                    <dd>{selected.name}</dd>
                  </div>
                  <div>
                    <dt>상품 약정</dt>
                    <dd>
                      {selected.type === 'months'
                        ? `달력 기준 ${selected.durationMonths}개월`
                        : `${selected.totalSessions}회`}
                    </dd>
                  </div>
                  <div>
                    <dt>별도 약정 혜택</dt>
                    <dd>{selected.salesTerms || '—'}</dd>
                  </div>
                </dl>
              )}
              {selected?.type === 'sessions' ? (
                <InfoNotice>{SESSION_MEMBERSHIP_CONTRACT_NOTICE.replace('. ', '.\n')}</InfoNotice>
              ) : (
                <InfoNotice>
                  시작일과 종료일을 포함해 달력 개월로 계산합니다. 시작일에서 약정 개월 뒤 같은
                  날짜가 있으면 그 전날까지, 없으면 해당 월 말일까지입니다. 매월 1일 시작은 마지막
                  이용월 말일까지입니다.
                  <br /> 종료일은 마지막 이용 가능일이며 시설 운영시간 내에 이용할 수 있습니다.
                  종료일이 토요일·공휴일이라는 이유만으로 자동 연장되지는 않습니다. 휴회·휴관 조정은
                  별도 규정을 따릅니다.
                </InfoNotice>
              )}
            </div>
            <InfoNotice>이미 받은 결제 내용을 기록합니다.</InfoNotice>
            <label>
              <input
                type="checkbox"
                required
                checked={confirmed}
                onChange={(event) => {
                  const checked = event.target.checked
                  if (checked) reasonField.current?.revealError()
                  setConfirmedSummaryKey(checked ? summaryKey : undefined)
                  setSelection({ ...selection, confirmed: checked })
                }}
              />
              {selected?.type === 'sessions'
                ? '이용기간·횟수·실제 결제와 판매 조건을 회원 계약에 명시했음을 확인했습니다'
                : '구매 기간·실제 결제·판매 조건과 시작일 포함·토요일/공휴일 자동 연장 제외 조건을 회원 계약에 명시했음을 확인했습니다'}
            </label>
          </fieldset>
          {mutation.dateChanged && (selected?.type === 'sessions' || !hasStartOverlap) && (
            <p className="form-error" role="alert">
              이용 날짜가 바뀌었어요. 구매 조건을 확인한 뒤 다시 저장해 주세요.
            </p>
          )}
          {mutation.error && !hasStartOverlap && (
            <p className="form-error" role="alert">
              {mutation.error}
            </p>
          )}
          {mutation.reloadRequired && (
            <div className="form-error" role="status">
              <InfoNotice tone="error">
                최신 회원 정보와 상품 조건을 확인하지 못했습니다.
              </InfoNotice>
              <Button
                type="button"
                variant="outline"
                ref={reloadButton}
                disabled={mutation.reloading}
                onClick={() => {
                  void mutation.reload().then(() => {
                    requestAnimationFrame(() => {
                      if (document.activeElement === document.body)
                        (reloadButton.current ?? productField.current)?.focus()
                    })
                  })
                }}
              >
                최신 정보 다시 조회
              </Button>
            </div>
          )}
          <div className="toolbar admin-action-footer">
            <Button
              size="lg"
              variant="outline"
              type="button"
              disabled={mutation.locked}
              onClick={closeDialog}
            >
              취소
            </Button>
            <Button size="lg" variant="default" type="submit" disabled={mutation.locked || !ready}>
              저장
            </Button>
          </div>
        </form>
      </section>
      {open && mutation.retryState && (
        <AdminSaveRetryDialog
          state={mutation.retryState}
          onRetry={() => {
            void mutation.retry().then((saved) => {
              if (saved) onSaved()
            })
          }}
        />
      )}
      {open && mutation.saveConflict && (
        <AdminSaveConflictDialog
          conflict={mutation.saveConflict}
          onConfirm={() => {
            if (
              mutation.saveConflict === 'purchase-paused' ||
              mutation.saveConflict === 'withdrawn'
            ) {
              onSaved()
              return
            }
            mutation.dismissSaveConflict()
            requestAnimationFrame(() => (reloadButton.current ?? productField.current)?.focus())
          }}
        />
      )}
    </AdminActionDialog>
  )
}

export function MembershipPurchasePanel({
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
  const noticeId = useId()
  const sessionRestriction = canRequestReservation(member)
    ? undefined
    : sessionPurchaseBlockReason(member.membership, today)
  const purchaseRestriction =
    sessionRestriction ??
    (hasPendingPurchase(member, today) ? '이미 예약된 회원권이 있습니다.' : undefined) ??
    (member.status === 'paused' ? '휴회 중에는 회원권을 예약 구매할 수 없습니다.' : undefined) ??
    (!canRequestReservation(member) && membershipPurchaseExtendsPeriod(member.membership, today)
      ? '등록된 회원권의 이용이 종료된 뒤 새 회원권을 구매할 수 있습니다.'
      : undefined)
  const purchaseNotice = pauseRestriction ? undefined : purchaseRestriction
  const [query, setQuery] = useSearchParams()
  const [opened, setOpened] = useState(query.get('purchase') === '1')
  function close() {
    setOpened(false)
    if (query.get('purchase') !== '1') return
    const nextQuery = new URLSearchParams(query)
    nextQuery.delete('purchase')
    setQuery(nextQuery, { replace: true })
  }
  if (member.withdrawnAt !== null) return null
  if (member.currentPeriodVersion === undefined)
    return <InfoNotice tone="warning">구매 전 최신 회원 정보를 다시 확인해주세요.</InfoNotice>
  const { title, variant } = purchasePresentation(member)
  return (
    <>
      <Button
        size="lg"
        variant="default"
        data-summary-purchase={variant}
        disabled={!!pauseRestriction || !!purchaseRestriction}
        aria-describedby={purchaseNotice ? noticeId : undefined}
        aria-description={pauseRestriction}
        onClick={() => setOpened(true)}
      >
        {title}
      </Button>
      {purchaseNotice && (
        <InfoNotice id={noticeId} className="member-summary-session-purchase-notice">
          {purchaseNotice}
        </InfoNotice>
      )}
      {opened && !purchaseRestriction && !pauseRestriction && (
        <PurchaseForm
          key={member.version}
          member={member}
          today={today}
          open
          onClose={close}
          onReload={onSaved}
          onSaved={() => {
            close()
            onSaved()
          }}
        />
      )}
    </>
  )
}
