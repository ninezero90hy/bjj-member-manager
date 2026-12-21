import { PaymentDateCorrectionDialog } from './PaymentDateCorrectionDialog'
import { UNLIMITED_WEEKLY_ATTENDANCE_DAYS } from '../domain/membershipProductTerms'
import { BusinessStatusBadge, type BusinessStatusTone } from '../components/ui/badge'
import { MembershipPauseResolutionPanel } from './MembershipPauseResolutionPanel'
import { MembershipPurchaseCancellationDialog } from './MembershipPurchaseCancellationDialog'
import { membershipPurchaseIsPaused } from '../domain/membership'
import type { ManagedMember } from '../domain/memberManagement'
import { useEffect, useId, useRef, useState } from 'react'
import type { KeyboardEvent, ReactNode, RefObject } from 'react'
import { AdminStatusBadge, EmptyState } from '../components/shared'
import { Table } from '../components/ui/table'
import { Card } from '../components/ui/card'
import { Button } from '../components/ui/button'
import { TabsList, TabsTrigger } from '../components/ui/tabs'
import type {
  MemberHistory,
  MembershipChangeHistory,
  MembershipPauseHistory,
  MembershipPeriodHistory,
  MembershipPurchaseHistory,
  MembershipRefundHistory,
  MembershipSessionEndHistory,
  PaymentHistory,
  HistoryRecording,
} from '../domain/types'
import { useAdminAuth } from '../hooks/useAdminAuth'
import { useMemberHistory } from './useMemberHistory'
import { formatKoreanDateTime } from '../domain/dateTime'
import '../styles/member-history.css'

type MemberHistoryPanelProps = {
  branchId: string
  memberId: string
  currentPeriodId?: string
  managedMember?: ManagedMember
  today?: string
  onSaved?: () => void
  compact?: boolean
}

type HistoryColumn<Row> = { heading: string; value: (row: Row) => ReactNode; wrap?: boolean }
type PeriodChangeRow = MembershipChangeHistory | MembershipSessionEndHistory
type HistoryActionTab = '구매 이력' | '휴회 이력' | '기간 변경 이력'
type HistoryActionFocus = { version: number; scope: string; tab: HistoryActionTab }

const SESSION_HISTORY_TAB = '횟수권 통합 이력'
const historyTabs = [
  '구매 이력',
  SESSION_HISTORY_TAB,
  '결제 이력',
  '이용기간 이력',
  '휴회 이력',
  '환불 이력',
  '기간 변경 이력',
] as const
export type HistoryTab = (typeof historyTabs)[number]

const paymentMethodLabels: Record<PaymentHistory['method'], string> = {
  cash: '현금',
  card: '카드',
  bank_transfer: '계좌이체',
  other: '기타',
}
const pauseStatusLabels: Record<MembershipPauseHistory['status'], string> = {
  registered: '등록',
  cancelled: '취소',
  returned: '조기 복귀',
}
const pauseStatusTones: Record<MembershipPauseHistory['status'], BusinessStatusTone> = {
  registered: 'warning',
  cancelled: 'neutral',
  returned: 'positive',
}
const pauseRefundLabels: Record<NonNullable<MembershipPauseHistory['refundResolution']>, string> = {
  cancelled: '회원권 환불로 자동 취소',
  ended: '회원권 환불로 휴회 종료',
}
const changeKindLabels: Record<MembershipChangeHistory['kind'], string> = {
  registration: '가입',
  extension: '연장',
  pause: '휴회',
  pause_cancel: '휴회 취소',
  pause_return: '휴회 조기 복귀',
  compensation: '보상 연장',
  compensation_correction: '보상 정정',
  adjustment: '기간 조정',
  refund: '환불',
}

function formatPeriod(startDate: string | null, endDate: string | null): string {
  if (!startDate || !endDate) return '—'
  return `${startDate} ~ ${endDate}`
}

function sessionEndTitle(end: MembershipSessionEndHistory) {
  return end.source === 'attendance' ? '횟수 소진으로 만료' : '남은 횟수 변경으로 이용 종료'
}

function sessionEndDetail(end: MembershipSessionEndHistory) {
  return `종료일 ${end.beforeEndDate} → ${end.endedOn} · 남은 횟수 ${end.beforeRemainingSessions}회 → 0회`
}

function sessionEndSourceLabel(end: MembershipSessionEndHistory, history: MemberHistory) {
  if (end.source === 'adjustment') return '원본 남은 횟수 변경'
  const attendance = history.sessionAttendances?.find(
    (entry) => entry.id === end.attendanceId && entry.periodId === end.periodId,
  )
  if (attendance) return `마지막 출석 ${attendance.attendanceDate}`
  return '마지막 출석'
}

function periodChangeRecordedAt(change: PeriodChangeRow) {
  return 'source' in change ? change.recordedAt : change.createdAt
}

/** 인증 이력에만 처리자와 기록 시각을 표시하며 가상 미리보기의 빈 값을 보충하지 않는다. */
function withRecording<Row extends Partial<HistoryRecording>>(
  columns: HistoryColumn<Row>[],
  authenticated: boolean,
  actorHeading = '처리 관리자',
): HistoryColumn<Row>[] {
  if (!authenticated) return columns
  return [
    ...columns,
    {
      heading: actorHeading,
      wrap: true,
      value: (row) => (
        <span className="person-name history-person-name" title={row.recordedById}>
          {row.recordedBy ?? '—'}
        </span>
      ),
    },
    {
      heading: '기록 시각',
      value: (row) => (row.recordedAt ? formatKoreanDateTime(row.recordedAt) : '—'),
    },
  ]
}

const pauseResolutionColumns: HistoryColumn<MembershipPauseHistory>[] = [
  {
    heading: '휴회 처리 관리자',
    value: (row) => (
      <span className="person-name history-person-name">{row.resolvedBy ?? '—'}</span>
    ),
  },
  {
    heading: '휴회 처리 시각',
    value: (row) => (row.resolvedAt ? formatKoreanDateTime(row.resolvedAt) : '—'),
  },
]
const changeDetailColumns: HistoryColumn<PeriodChangeRow>[] = [
  {
    heading: '변경 일수',
    value: (row) => {
      if ('source' in row) return '—'
      if (row.correction)
        return `${row.correction.beforeAppliedDays}일 → ${row.correction.afterAppliedDays}일`
      if (row.daysDelta === null || row.daysDelta === undefined) return '—'
      if (row.kind === 'compensation') return `+${row.daysDelta}일`
      return `${row.daysDelta}일`
    },
  },
  {
    heading: '구매 개월 수',
    value: (row) =>
      'source' in row || row.durationMonths === null || row.durationMonths === undefined
        ? '—'
        : `${row.durationMonths}개월`,
  },
  {
    heading: '변경 후 이용 상태',
    value: (row) => {
      if ('source' in row) return <AdminStatusBadge status="expired" />
      if (row.afterStatus === 'refunded') return <AdminStatusBadge status="refunded" />
      return <BusinessStatusBadge>환불 없음</BusinessStatusBadge>
    },
  },
]

const purchaseColumns: HistoryColumn<MembershipPurchaseHistory>[] = [
  {
    heading: '구매 등록일',
    value: (purchase) =>
      purchase.purchasedAt === null ? '구매일 미확인' : formatKoreanDateTime(purchase.purchasedAt),
  },
  {
    heading: '상품',
    wrap: true,
    value: (purchase) => {
      if (purchase.durationMonths !== null)
        return `${purchase.productName} · ${purchase.durationMonths}개월`
      return `${purchase.productName} · 총 ${purchase.totalSessions}회 · 초기 ${purchase.initialRemainingSessions}회`
    },
  },
  {
    heading: '이용기간',
    value: (purchase) => (
      <>
        {formatPeriod(purchase.calculatedStartDate, purchase.calculatedEndDate)}
        {purchase.endDateReason && <div className="muted">{purchase.endDateReason}</div>}
      </>
    ),
  },
]
const weeklyPurchaseColumn: HistoryColumn<MembershipPurchaseHistory> = {
  heading: '당시 주 출석 한도',
  value: (purchase) => {
    if (purchase.weeklyAttendanceDays === undefined) return '—'
    if (purchase.weeklyAttendanceDays === UNLIMITED_WEEKLY_ATTENDANCE_DAYS) return '무제한'
    return `주 ${purchase.weeklyAttendanceDays}일`
  },
}
const paymentMethodColumn: HistoryColumn<PaymentHistory> = {
  heading: '결제 수단',
  value: (payment) => paymentMethodLabels[payment.method],
}
const previewPaymentColumns: HistoryColumn<PaymentHistory>[] = [
  { heading: '결제 등록일', value: (payment) => formatKoreanDateTime(payment.paidAt) },
  paymentMethodColumn,
]
function PaymentHistoryActions({
  payment,
  member,
  today,
  onSaved,
}: {
  payment: PaymentHistory
  member?: ManagedMember
  today?: string
  onSaved?: () => void
}) {
  const [open, setOpen] = useState(false)
  return (
    <>
      {!!payment.dateChanges?.length && (
        <details>
          <summary>정정 이력</summary>
          <ul>
            {payment.dateChanges.map((change) => (
              <li key={change.sequence}>
                <div>
                  {change.beforeDate ?? '미확인'} → {change.afterDate}
                </div>
                <div>{change.reason}</div>
                <div>
                  <span title={change.recordedById}>{change.recordedBy}</span> ·{' '}
                  {formatKoreanDateTime(change.recordedAt)}
                </div>
              </li>
            ))}
          </ul>
        </details>
      )}
      {payment.cancelled && <BusinessStatusBadge>취소됨</BusinessStatusBadge>}
      {member && !member.withdrawnAt && !payment.cancelled && today && onSaved && (
        <>
          <Button type="button" variant="outline" onClick={() => setOpen(true)}>
            결제일 정정
          </Button>
          {open && (
            <PaymentDateCorrectionDialog
              member={member}
              payment={payment}
              today={today}
              onClose={() => setOpen(false)}
              onSaved={() => {
                setOpen(false)
                onSaved()
              }}
            />
          )}
        </>
      )}
    </>
  )
}

function pauseStatusColumn(today?: string): HistoryColumn<MembershipPauseHistory> {
  return {
    heading: '처리 상태',
    value: (pause) => {
      if (pause.refundResolution)
        return (
          <BusinessStatusBadge tone="negative">
            {pauseRefundLabels[pause.refundResolution]}
          </BusinessStatusBadge>
        )
      if (pause.status === 'registered' && today) {
        if (today < pause.requestedStartDate)
          return <BusinessStatusBadge tone="info">예약 중</BusinessStatusBadge>
        if (today <= pause.requestedEndDate)
          return <BusinessStatusBadge tone="warning">휴회 중</BusinessStatusBadge>
        return <BusinessStatusBadge>휴회 종료</BusinessStatusBadge>
      }
      return (
        <BusinessStatusBadge tone={pauseStatusTones[pause.status]}>
          {pauseStatusLabels[pause.status]}
        </BusinessStatusBadge>
      )
    },
  }
}

const pauseColumns: HistoryColumn<MembershipPauseHistory>[] = [
  {
    heading: '신청한 휴회 기간',
    value: (pause) => formatPeriod(pause.requestedStartDate, pause.requestedEndDate),
  },
  {
    heading: '실제 휴회 기간',
    value: (pause) => formatPeriod(pause.actualStartDate, pause.actualEndDate),
  },
  { heading: '부여 일수', value: (pause) => `${pause.grantedDays}일` },
  { heading: '회수 일수', value: (pause) => `${pause.recoveredDays}일` },
  { heading: '사유', value: (pause) => pause.reason.trim() || '—', wrap: true },
]
const refundColumns: HistoryColumn<MembershipRefundHistory>[] = [
  { heading: '환불일', value: (refund) => refund.refundDate },
  { heading: '실제 이용 종료일', value: (refund) => refund.endedOn ?? '—' },
  { heading: '사유', value: (refund) => refund.reason.trim() || '—', wrap: true },
]
const scheduleChangeColumn: HistoryColumn<PeriodChangeRow> = {
  heading: '회원권별 일정',
  wrap: true,
  value: (change) =>
    'source' in change || !change.scheduledChanges
      ? '—'
      : change.scheduledChanges.map((schedule) => (
          <div key={schedule.id}>
            {schedule.productName ?? '회원권'} ·{' '}
            {formatPeriod(schedule.beforeStartDate, schedule.beforeEndDate)} →{' '}
            {formatPeriod(schedule.afterStartDate, schedule.afterEndDate)}
          </div>
        )),
}

const changeColumns: HistoryColumn<PeriodChangeRow>[] = [
  { heading: '기록일', value: (change) => formatKoreanDateTime(periodChangeRecordedAt(change)) },
  {
    heading: '변경 종류',
    value: (change) =>
      'source' in change ? sessionEndTitle(change) : changeKindLabels[change.kind],
  },
  {
    heading: '변경 전 이용기간',
    value: (change) =>
      'source' in change ? '—' : formatPeriod(change.beforeStartDate, change.beforeEndDate),
  },
  {
    heading: '변경 후 이용기간',
    value: (change) =>
      'source' in change ? '—' : formatPeriod(change.afterStartDate, change.afterEndDate),
  },
  { heading: '사유', value: (change) => change.reason.trim() || '—', wrap: true },
]

function HistoryTable<Row extends { id: string }>({
  title,
  rows,
  columns,
  headingRef,
  rowAnchor,
}: {
  title: string
  headingRef?: RefObject<HTMLHeadingElement | null>
  rowAnchor?: (row: Row) => string
  rows: Row[]
  columns: HistoryColumn<Row>[]
}) {
  if (!rows.length) {
    return (
      <section className="member-history-table">
        <h3 ref={headingRef} tabIndex={headingRef ? -1 : undefined}>
          {title}
        </h3>
        <p className="muted">{title}이 없습니다.</p>
      </section>
    )
  }

  return (
    <section className="member-history-table">
      <h3 ref={headingRef} tabIndex={headingRef ? -1 : undefined}>
        {title}
      </h3>
      <div className="table-scroll">
        <Table>
          <caption className="sr-only">{title}</caption>
          <thead>
            <tr>
              {columns.map((column) => (
                <th key={column.heading} scope="col">
                  {column.heading}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id} id={rowAnchor?.(row)}>
                {columns.map((column) => (
                  <td key={column.heading}>
                    {column.wrap ? (
                      <div className="table-text">{column.value(row)}</div>
                    ) : (
                      column.value(row)
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </Table>
      </div>
    </section>
  )
}

function HistoryGroup({
  title,
  compact,
  selectedTab,
  prefix,
  children,
}: {
  title: HistoryTab
  compact: boolean
  selectedTab?: HistoryTab
  prefix: string
  children: ReactNode
}) {
  if (selectedTab) {
    const index = historyTabs.indexOf(title)
    return (
      <div
        role="tabpanel"
        id={`${prefix}-panel-${index}`}
        aria-labelledby={`${prefix}-tab-${index}`}
        tabIndex={0}
        hidden={selectedTab !== title}
      >
        {children}
      </div>
    )
  }
  if (!compact) return children
  return (
    <details className="member-history-group">
      <summary>{title}</summary>
      <div className="member-history-group-body">{children}</div>
    </details>
  )
}

function purchaseCancellationInfo({ cancellation }: MembershipPurchaseHistory) {
  if (!cancellation) return '—'
  return (
    <dl className="purchase-cancellation-info">
      <div>
        <dt>취소 시각</dt>
        <dd>
          <time dateTime={cancellation.cancelledAt}>
            {formatKoreanDateTime(cancellation.cancelledAt)}
          </time>
        </dd>
      </div>
      <div>
        <dt>취소 사유</dt>
        <dd>{cancellation.reason}</dd>
      </div>
      <div>
        <dt>취소 관리자</dt>
        <dd>{cancellation.cancelledBy}</dd>
      </div>
    </dl>
  )
}

function PurchaseHistory({
  history,
  authenticated,
  member,
  today,
  headingRef,
  onSaved,
}: {
  history: MemberHistory
  authenticated: boolean
  member?: ManagedMember
  today?: string
  headingRef: RefObject<HTMLHeadingElement | null>
  onSaved?: () => void
}) {
  const [selection, setSelection] = useState<{
    purchase: MembershipPurchaseHistory
    opener: HTMLButtonElement
  }>()
  const periodVersion = member?.currentPeriodVersion
  const hasPreviousPeriod = history.periods.some((period) => period.id !== member?.membership?.id)
  const currentPurchases = history.purchases.filter(
    (purchase) => purchase.periodId === member?.membership?.id,
  )
  const canManage =
    authenticated &&
    member?.withdrawnAt === null &&
    member.status !== 'expired' &&
    member.status !== 'refunded' &&
    (!today || !membershipPurchaseIsPaused(member.membership, today)) &&
    periodVersion === 1 &&
    !hasPreviousPeriod &&
    !history.pauses.some((pause) => pause.periodId === member.membership?.id) &&
    currentPurchases.length === 1 &&
    onSaved

  function purchaseStatus(purchase: MembershipPurchaseHistory) {
    if (purchase.cancellation) return <BusinessStatusBadge>취소됨</BusinessStatusBadge>
    if (member?.membership?.id === purchase.periodId && member.status !== 'withdrawn') {
      const schedules = member.membership.schedules
      if (schedules && today && member.status !== 'refunded') {
        const schedule = schedules.find((entry) => entry.id === purchase.id)
        if (!schedule) return <BusinessStatusBadge>이전 구매</BusinessStatusBadge>
        if (schedule.startDate > today)
          return <AdminStatusBadge status="upcoming" label="시작 전" />
      }
      return <AdminStatusBadge status={member.status} />
    }
    if (
      history.periods.some(
        (period) => period.id === purchase.periodId && period.status === 'refunded',
      )
    )
      return <AdminStatusBadge status="refunded" />
    return <BusinessStatusBadge>이전 구매</BusinessStatusBadge>
  }

  const hasWeeklyTerms =
    authenticated &&
    history.purchases.some((purchase) => purchase.weeklyAttendanceDays !== undefined)
  const columns = withRecording(
    hasWeeklyTerms ? [...purchaseColumns, weeklyPurchaseColumn] : purchaseColumns,
    authenticated,
  )
  if (authenticated) {
    columns.push(
      { heading: '상태', value: purchaseStatus },
      { heading: '취소 정보', value: purchaseCancellationInfo, wrap: true },
      {
        heading: '관리',
        value: (purchase) => {
          if (
            !canManage ||
            purchase.cancellation ||
            purchase.purchasedAt === null ||
            purchase.periodId !== member.membership?.id
          )
            return null
          return (
            <Button
              size="lg"
              variant="outline"
              type="button"
              onClick={(event) => setSelection({ purchase, opener: event.currentTarget })}
            >
              구매 기록 취소
            </Button>
          )
        },
      },
    )
  }

  return (
    <>
      <HistoryTable
        title="구매 이력"
        rows={history.purchases}
        columns={columns}
        headingRef={headingRef}
      />
      {selection && canManage && (
        <MembershipPurchaseCancellationDialog
          member={member}
          purchase={selection.purchase}
          periodVersion={periodVersion}
          paymentMethods={history.payments
            .filter((payment) => payment.purchaseId === selection.purchase.id)
            .map((payment) => paymentMethodLabels[payment.method])}
          onClose={() => {
            const { opener } = selection
            setSelection(undefined)
            requestAnimationFrame(() => {
              if (opener.isConnected && opener.getClientRects().length) opener.focus()
            })
          }}
          onSaved={() => {
            setSelection(undefined)
            onSaved()
          }}
        />
      )}
    </>
  )
}

type SessionHistoryRow = {
  id: string
  title: string
  periodId: string
  productName?: string
  periodLabel?: string
  details: ReactNode
  recordedAt: string
  recordedBy?: string
}
const sessionHistoryColumns: HistoryColumn<SessionHistoryRow>[] = [
  { heading: '상품명', value: (row) => row.productName ?? '—', wrap: true },
  { heading: '이용기간', value: (row) => row.periodLabel ?? '—' },
  { heading: '처리', value: (row) => <BusinessStatusBadge>{row.title}</BusinessStatusBadge> },
  { heading: '변경 내용', value: (row) => row.details, wrap: true },
  {
    heading: '처리자',
    value: (row) => (
      <span className="person-name history-person-name">{row.recordedBy ?? '—'}</span>
    ),
  },
  {
    heading: '기록 시각',
    value: (row) => (row.recordedAt ? formatKoreanDateTime(row.recordedAt) : '—'),
  },
]

function sessionPauseHistoryDetail(
  pause: MembershipPauseHistory,
  kind: MembershipChangeHistory['kind'],
) {
  if (kind === 'pause')
    return `휴회 신청 ${formatPeriod(pause.requestedStartDate, pause.requestedEndDate)}`
  if (!pause.actualStartDate || !pause.actualEndDate) return '실제 휴회 없음'
  return `실제 휴회 ${formatPeriod(pause.actualStartDate, pause.actualEndDate)}`
}

function buildSessionHistoryRows(
  history: MemberHistory,
  anchorPrefix: string,
  membership?: ManagedMember['membership'],
): SessionHistoryRow[] {
  const rowAnchor = (row: { id: string }) => `${anchorPrefix}-${row.id}`
  const sessionPeriodIds = new Set(
    history.periods.filter((period) => period.type === 'sessions').map((period) => period.id),
  )
  if (membership?.terms?.type === 'sessions') sessionPeriodIds.add(membership.id)
  const pausesById = new Map(history.pauses.map((pause) => [pause.id, pause]))
  const refundsById = new Map(history.refunds.map((refund) => [refund.id, refund]))
  const rows: SessionHistoryRow[] = [
    ...history.purchases
      .filter((purchase) => purchase.durationMonths === null)
      .map((purchase) => ({
        id: purchase.id,
        periodId: purchase.periodId,
        productName: purchase.productName,
        title: purchase.cancellation ? '취소됨' : '구매·연장',
        details: [
          `총 ${purchase.totalSessions}회 · 초기 ${purchase.initialRemainingSessions}회`,
          formatPeriod(purchase.calculatedStartDate, purchase.calculatedEndDate),
          purchase.initialRemainingReason,
        ]
          .filter(Boolean)
          .join(' · '),
        recordedAt: purchase.recordedAt ?? purchase.purchasedAt ?? '',
        recordedBy: purchase.recordedBy,
      })),
    ...(history.sessionAdjustments ?? []).map((adjustment) => ({
      id: adjustment.id,
      periodId: adjustment.periodId,
      title: '남은 횟수 변경',
      details: `${adjustment.beforeRemainingSessions}회 → ${adjustment.afterRemainingSessions}회 · ${adjustment.reason}`,
      recordedAt: adjustment.recordedAt,
      recordedBy: adjustment.recordedBy,
    })),
    ...(history.sessionAttendances ?? []).map((attendance) => ({
      id: attendance.id,
      periodId: attendance.periodId,
      title: '출석 차감',
      details: `${attendance.attendanceDate} · ${attendance.remainingSessions + 1}회 → ${attendance.remainingSessions}회`,
      recordedAt: attendance.recordedAt,
      recordedBy: attendance.recordedBy,
    })),
    ...(history.sessionEnds ?? []).map((end) => {
      const sourceId = end.source === 'attendance' ? end.attendanceId : end.adjustmentId
      const sourceLabel = sessionEndSourceLabel(end, history)
      return {
        id: end.id,
        periodId: end.periodId,
        title: sessionEndTitle(end),
        details: (
          <>
            {sessionEndDetail(end)} · {end.reason} ·{' '}
            <a className="table-link" href={`#${encodeURIComponent(rowAnchor({ id: sourceId }))}`}>
              {sourceLabel}
            </a>
          </>
        ),
        recordedAt: end.recordedAt,
        recordedBy: end.recordedBy,
      }
    }),
    ...history.pauses.flatMap((pause) => {
      if (!pause.refundResolution || !pause.resolvedAt || !sessionPeriodIds.has(pause.periodId))
        return []
      return [
        {
          id: `refund-resolution-${pause.id}`,
          periodId: pause.periodId,
          title: pauseRefundLabels[pause.refundResolution],
          details: sessionPauseHistoryDetail(pause, 'refund'),
          recordedAt: pause.resolvedAt,
          recordedBy: pause.resolvedBy ?? undefined,
        },
      ]
    }),
    ...history.changes
      .filter(
        (change) =>
          sessionPeriodIds.has(change.periodId) &&
          change.kind !== 'registration' &&
          change.kind !== 'extension',
      )
      .map((change) => {
        const pause = change.pauseId ? pausesById.get(change.pauseId) : undefined
        const refund = change.refundId ? refundsById.get(change.refundId) : undefined
        return {
          id: change.id,
          periodId: change.periodId,
          title: changeKindLabels[change.kind],
          details: [
            pause ? sessionPauseHistoryDetail(pause, change.kind) : '',
            change.beforeStartDate === null
              ? ''
              : `이용기간 ${formatPeriod(change.beforeStartDate, change.beforeEndDate)} → ${formatPeriod(change.afterStartDate, change.afterEndDate)}`,
            refund ? `환불일 ${refund.refundDate}` : '',
            refund?.endedOn ? `실제 이용 종료일 ${refund.endedOn}` : '',
            change.reason,
          ]
            .filter(Boolean)
            .join(' · '),
          recordedAt: change.recordedAt ?? change.createdAt,
          recordedBy: change.recordedBy,
        }
      }),
  ]
  rows.sort(
    (left, right) =>
      right.recordedAt.localeCompare(left.recordedAt) || right.id.localeCompare(left.id),
  )
  const periods = new Map(history.periods.map((period) => [period.id, period]))
  const namesByPeriod = new Map<string, Set<string>>()
  for (const purchase of history.purchases) {
    if (purchase.durationMonths !== null) continue
    const names = namesByPeriod.get(purchase.periodId) ?? new Set<string>()
    names.add(purchase.productName)
    namesByPeriod.set(purchase.periodId, names)
  }
  return rows.map((row) => {
    const current =
      membership?.terms?.type === 'sessions' && membership.id === row.periodId
        ? membership
        : undefined
    const period = periods.get(row.periodId) ?? current
    const names = namesByPeriod.get(row.periodId)
    const name =
      row.productName ??
      (names?.size === 1 ? [...names][0] : undefined) ??
      current?.productName ??
      '—'
    return {
      ...row,
      productName: name,
      periodLabel: period ? formatPeriod(period.startDate, period.endDate) : '—',
    }
  })
}

function SessionMembershipHistory({
  rows,
  anchorPrefix,
  membership,
}: {
  rows: SessionHistoryRow[]
  anchorPrefix: string
  membership?: ManagedMember['membership']
}) {
  return (
    <>
      {membership?.terms?.type === 'sessions' && (
        <dl className="session-history-summary">
          <div>
            <dt>현재 남은 횟수</dt>
            <dd>{membership.terms.remainingSessions}회</dd>
          </div>
          <div>
            <dt>현재 이용기간</dt>
            <dd>{formatPeriod(membership.startDate, membership.endDate)}</dd>
          </div>
        </dl>
      )}
      <HistoryTable
        title="횟수권 통합 이력"
        rows={rows}
        columns={sessionHistoryColumns}
        rowAnchor={(row) => `${anchorPrefix}-${row.id}`}
      />
    </>
  )
}

function HistoryRecords({
  history,
  currentPeriodId,
  authenticated,
  compact,
  pauseNoticeSlot,
  pauseAction,
  selectedTab,
  prefix,
  pauseHeading,
  purchaseHeading,
  paymentHeading,
  changeHeading,
  managedMember,
  today,
  onPurchaseSaved,
  onPaymentSaved,
}: {
  pauseHeading: RefObject<HTMLHeadingElement | null>
  purchaseHeading: RefObject<HTMLHeadingElement | null>
  paymentHeading: RefObject<HTMLHeadingElement | null>
  changeHeading: RefObject<HTMLHeadingElement | null>
  managedMember?: ManagedMember
  today?: string
  onPurchaseSaved?: () => void
  onPaymentSaved?: () => void
  history: MemberHistory
  currentPeriodId?: string
  authenticated: boolean
  compact: boolean
  pauseNoticeSlot: ReactNode
  pauseAction?: (pause: MembershipPauseHistory) => ReactNode
  selectedTab?: HistoryTab
  prefix: string
}) {
  const groups = [
    history.periods,
    history.purchases,
    history.payments,
    history.pauses,
    history.refunds,
    history.changes,
  ]
  if (!selectedTab && groups.every((records) => !records.length)) {
    return <EmptyState title="저장된 이력이 없습니다" />
  }

  const cancelledPeriodIds = new Set(
    history.purchases
      .filter((purchase) => purchase.cancellation)
      .map((purchase) => purchase.periodId),
  )
  const periodColumns: HistoryColumn<MembershipPeriodHistory>[] = [
    {
      heading: '구분',
      value: (period) => {
        if (cancelledPeriodIds.has(period.id))
          return <BusinessStatusBadge>구매가 취소된 기간</BusinessStatusBadge>
        if (period.id === currentPeriodId)
          return <BusinessStatusBadge tone="info">현재 관리 기간</BusinessStatusBadge>
        return <BusinessStatusBadge>이전 관리 기간</BusinessStatusBadge>
      },
    },
    ...(authenticated
      ? [
          { heading: '시작일', value: (period: MembershipPeriodHistory) => period.startDate },
          { heading: '마지막 이용일', value: (period: MembershipPeriodHistory) => period.endDate },
        ]
      : [
          {
            heading: '이용기간',
            value: (period: MembershipPeriodHistory) =>
              formatPeriod(period.startDate, period.endDate),
          },
        ]),
    {
      heading: '환불 여부',
      value: (period) =>
        period.status === 'refunded' ? (
          <BusinessStatusBadge tone="negative">환불</BusinessStatusBadge>
        ) : (
          <BusinessStatusBadge>환불 없음</BusinessStatusBadge>
        ),
    },
  ]
  const sessionEnds = history.sessionEnds ?? []
  const periodChanges =
    sessionEnds.length > 0
      ? [...history.changes, ...sessionEnds].sort((left, right) =>
          periodChangeRecordedAt(right).localeCompare(periodChangeRecordedAt(left)),
        )
      : history.changes
  const baseChangeColumns = history.changes.some((change) => change.scheduledChanges?.length)
    ? [...changeColumns, scheduleChangeColumn]
    : changeColumns
  const periodChangeColumns = authenticated
    ? [...baseChangeColumns, ...changeDetailColumns]
    : baseChangeColumns
  const changeColumnsWithEndDetail: HistoryColumn<PeriodChangeRow>[] = sessionEnds.length
    ? [
        ...periodChangeColumns,
        {
          heading: '종료 내용',
          wrap: true,
          value: (change) => {
            if (!('source' in change)) return '—'
            return `${sessionEndDetail(change)} · ${sessionEndSourceLabel(change, history)}`
          },
        },
      ]
    : periodChangeColumns

  const recordedChangeColumns = withRecording(
    changeColumnsWithEndDetail,
    authenticated,
    sessionEnds.length ? '처리 주체' : '처리 관리자',
  )
  return (
    <>
      <HistoryGroup
        title="이용기간 이력"
        compact={compact}
        selectedTab={selectedTab}
        prefix={prefix}
      >
        <HistoryTable title="이용기간 이력" rows={history.periods} columns={periodColumns} />
      </HistoryGroup>
      <HistoryGroup title="구매 이력" compact={false} selectedTab={selectedTab} prefix={prefix}>
        <PurchaseHistory
          history={history}
          authenticated={authenticated}
          member={managedMember}
          today={today}
          headingRef={purchaseHeading}
          onSaved={onPurchaseSaved}
        />
      </HistoryGroup>
      <HistoryGroup title="결제 이력" compact={false} selectedTab={selectedTab} prefix={prefix}>
        <HistoryTable
          title="결제 이력"
          headingRef={paymentHeading}
          rows={history.payments}
          columns={withRecording(
            authenticated
              ? [
                  {
                    heading: '실제 결제일',
                    value: (payment) => payment.actualPaidDate ?? '미확인',
                  },
                  paymentMethodColumn,
                  {
                    heading: '정정',
                    value: (payment: PaymentHistory) => (
                      <PaymentHistoryActions
                        payment={payment}
                        member={managedMember}
                        today={today}
                        onSaved={onPaymentSaved}
                      />
                    ),
                  },
                  {
                    heading: '결제 메모',
                    value: (payment: PaymentHistory) => payment.note || '—',
                    wrap: true,
                  },
                ]
              : previewPaymentColumns,
            authenticated,
          )}
        />
      </HistoryGroup>
      <HistoryGroup title="휴회 이력" compact={compact} selectedTab={selectedTab} prefix={prefix}>
        <HistoryTable
          title="휴회 이력"
          headingRef={pauseHeading}
          rows={history.pauses}
          columns={[
            ...withRecording(
              [
                pauseStatusColumn(today),
                ...pauseColumns,
                ...(authenticated ? pauseResolutionColumns : []),
              ],
              authenticated,
            ),
            ...(pauseAction ? [{ heading: '관리', value: pauseAction }] : []),
          ]}
        />
        {pauseNoticeSlot}
      </HistoryGroup>
      <HistoryGroup title="환불 이력" compact={compact} selectedTab={selectedTab} prefix={prefix}>
        <HistoryTable
          title="환불 이력"
          rows={history.refunds}
          columns={withRecording(refundColumns, authenticated)}
        />
      </HistoryGroup>
      <HistoryGroup
        title="기간 변경 이력"
        compact={compact}
        selectedTab={selectedTab}
        prefix={prefix}
      >
        <HistoryTable
          title="기간 변경 이력"
          headingRef={changeHeading}
          rows={periodChanges}
          columns={recordedChangeColumns}
        />
      </HistoryGroup>
    </>
  )
}

function ScopedMemberHistoryPanel({
  branchId,
  memberId,
  currentPeriodId,
  managedMember,
  today,
  onSaved,
  compact = false,
  selectedTab: requestedTab,
  onSelectTab,
  pendingFocus,
  onFocusHandled,
  onHistorySaved,
}: MemberHistoryPanelProps & {
  selectedTab: HistoryTab
  onSelectTab: (tab: HistoryTab) => void
  pendingFocus: HistoryActionFocus | undefined
  onFocusHandled: () => void
  onHistorySaved: (tab: HistoryActionTab) => void
}) {
  const { mode, epoch } = useAdminAuth()
  const authenticated = mode === 'authenticated'
  const managedTabs = authenticated && Boolean(managedMember)
  const focusScope = JSON.stringify([branchId, memberId, epoch])
  const [revision, setRevision] = useState(0)
  const state = useMemberHistory(branchId, memberId, revision)
  const loading = !state
  const prefix = useId()
  const sessionRows =
    state?.status === 'ready'
      ? buildSessionHistoryRows(state.history, prefix, managedMember?.membership)
      : []
  const selectableTabs: readonly HistoryTab[] =
    state?.status !== 'ready' || sessionRows.length > 0
      ? historyTabs
      : historyTabs.filter((tab) => tab !== SESSION_HISTORY_TAB)
  const selectedTab = selectableTabs.includes(requestedTab) ? requestedTab : '구매 이력'
  const tabButtons = useRef(new Map<HistoryTab, HTMLButtonElement>())
  const pauseHeading = useRef<HTMLHeadingElement>(null)
  const purchaseHeading = useRef<HTMLHeadingElement>(null)
  const paymentHeading = useRef<HTMLHeadingElement>(null)
  const focusPaymentAfterSave = useRef(false)
  useEffect(() => {
    if (!focusPaymentAfterSave.current || selectedTab !== '결제 이력' || state?.status !== 'ready')
      return
    focusPaymentAfterSave.current = false
    if (document.activeElement === document.body) paymentHeading.current?.focus()
  }, [selectedTab, state])

  const changeHeading = useRef<HTMLHeadingElement>(null)
  const actionHeadings: Record<HistoryActionTab, RefObject<HTMLHeadingElement | null>> = {
    '구매 이력': purchaseHeading,
    '휴회 이력': pauseHeading,
    '기간 변경 이력': changeHeading,
  }
  const actionHeading =
    selectedTab === '구매 이력' || selectedTab === '휴회 이력' || selectedTab === '기간 변경 이력'
      ? actionHeadings[selectedTab]
      : undefined
  const [pauseNoticeSlot, setPauseNoticeSlot] = useState<HTMLDivElement | null>(null)
  const [selectedPause, setSelectedPause] = useState<string>()
  const [lastOpenedPause, setLastOpenedPause] = useState<string>()
  const [pauseDraftGeneration, setPauseDraftGeneration] = useState(0)
  useEffect(() => {
    if (!pendingFocus || pendingFocus.scope !== focusScope) return
    if (managedMember?.version === pendingFocus.version) return
    if (!state || selectedTab !== pendingFocus.tab) return
    actionHeading?.current?.focus()
    if (state.status === 'ready') onFocusHandled()
  }, [
    state,
    selectedTab,
    actionHeading,
    managedMember?.version,
    pendingFocus,
    focusScope,
    onFocusHandled,
  ])
  useEffect(() => {
    if (!managedTabs || state?.status !== 'ready' || selectedTab === requestedTab) return
    onSelectTab(selectedTab)
    if (document.activeElement === document.body) tabButtons.current.get(selectedTab)?.focus()
  }, [managedTabs, onSelectTab, requestedTab, selectedTab, state?.status])

  function navigateTabs(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const lastIndex = selectableTabs.length - 1
    const destinations: Record<string, number> = {
      ArrowLeft: (index + lastIndex) % selectableTabs.length,
      ArrowRight: (index + 1) % selectableTabs.length,
      Home: 0,
      End: lastIndex,
    }
    const nextIndex = destinations[event.key]
    if (nextIndex === undefined) return
    event.preventDefault()
    const nextTab = selectableTabs[nextIndex]
    if (!nextTab) return
    onSelectTab(nextTab)
    tabButtons.current.get(nextTab)?.focus()
  }

  function renderHistory() {
    if (!state) {
      return (
        <p role="status" className="muted">
          회원권 이력을 불러오는 중입니다.
        </p>
      )
    }
    if (state.status === 'error') {
      return (
        <div role="alert" className="form-error">
          {actionHeading && managedTabs && (
            <h3 ref={actionHeading} tabIndex={-1}>
              {selectedTab}
            </h3>
          )}
          <p>회원권 이력을 불러오지 못했습니다.</p>
          <Button
            size="lg"
            variant="outline"
            type="button"
            onClick={() => setRevision((value) => value + 1)}
          >
            이력 다시 조회
          </Button>
        </div>
      )
    }
    const canResolvePauses = authenticated && managedMember && today && onSaved
    return (
      <>
        {sessionRows.length > 0 && (
          <HistoryGroup
            title={SESSION_HISTORY_TAB}
            compact={false}
            selectedTab={managedTabs ? selectedTab : undefined}
            prefix={prefix}
          >
            {(!managedTabs || selectedTab === SESSION_HISTORY_TAB) && (
              <SessionMembershipHistory
                rows={sessionRows}
                anchorPrefix={prefix}
                membership={managedMember?.membership}
              />
            )}
          </HistoryGroup>
        )}
        <HistoryRecords
          history={state.history}
          currentPeriodId={currentPeriodId}
          authenticated={authenticated}
          compact={compact}
          selectedTab={managedTabs ? selectedTab : undefined}
          prefix={prefix}
          pauseHeading={pauseHeading}
          purchaseHeading={purchaseHeading}
          paymentHeading={paymentHeading}
          changeHeading={changeHeading}
          managedMember={managedMember}
          today={today}
          onPurchaseSaved={
            onSaved &&
            (() => {
              setRevision((value) => value + 1)
              onHistorySaved('구매 이력')
            })
          }
          onPaymentSaved={
            onSaved &&
            (() => {
              focusPaymentAfterSave.current = true
              setRevision((value) => value + 1)
              onSaved()
            })
          }
          pauseNoticeSlot={canResolvePauses && <div ref={setPauseNoticeSlot} />}
          pauseAction={
            canResolvePauses
              ? (pause) => (
                  <MembershipPauseResolutionPanel
                    key={`${pause.id}:${managedMember.version}:${managedMember.currentPeriodVersion}:${pauseDraftGeneration}`}
                    member={managedMember}
                    pause={pause}
                    today={today}
                    noticeSlot={pauseNoticeSlot}
                    open={selectedPause === pause.id}
                    onOpen={() => {
                      if (lastOpenedPause && lastOpenedPause !== pause.id)
                        setPauseDraftGeneration((value) => value + 1)
                      setLastOpenedPause(pause.id)
                      setSelectedPause(pause.id)
                    }}
                    onClose={() => setSelectedPause(undefined)}
                    onSaved={() => {
                      setSelectedPause(undefined)
                      onHistorySaved('휴회 이력')
                    }}
                  />
                )
              : undefined
          }
        />
      </>
    )
  }

  return (
    <Card asChild>
      <section className="panel" aria-label="회원권 이력" aria-busy={loading}>
        <div className="section-heading">
          <h2>회원권 이력</h2>
          {!authenticated && <span className="preview-tag">가상 이력 · 조회 전용</span>}
        </div>
        {managedTabs && state?.status === 'ready' && (
          <TabsList className="member-history-tabs" role="tablist" aria-label="회원권 이력 종류">
            {selectableTabs.map((tab, index) => (
              <TabsTrigger
                key={tab}
                ref={(button) => {
                  if (button) {
                    tabButtons.current.set(tab, button)
                    return
                  }
                  tabButtons.current.delete(tab)
                }}
                id={`${prefix}-tab-${historyTabs.indexOf(tab)}`}
                type="button"
                role="tab"
                className="member-detail-tab"
                aria-controls={`${prefix}-panel-${historyTabs.indexOf(tab)}`}
                aria-selected={selectedTab === tab}
                tabIndex={selectedTab === tab ? 0 : -1}
                onClick={() => onSelectTab(tab)}
                onKeyDown={(event) => navigateTabs(event, index)}
              >
                {tab}
              </TabsTrigger>
            ))}
          </TabsList>
        )}
        {renderHistory()}
      </section>
    </Card>
  )
}

export function MemberHistoryPanel(
  props: MemberHistoryPanelProps & {
    selectedTab?: HistoryTab
    onSelectTab?: (tab: HistoryTab) => void
  },
) {
  const [pendingFocus, setPendingFocus] = useState<HistoryActionFocus>()
  const { epoch } = useAdminAuth()
  return (
    <ScopedMemberHistoryPanel
      pendingFocus={pendingFocus}
      onFocusHandled={() => setPendingFocus(undefined)}
      onHistorySaved={(tab) => {
        if (props.managedMember) {
          setPendingFocus({
            version: props.managedMember.version,
            scope: JSON.stringify([props.branchId, props.memberId, epoch]),
            tab,
          })
        }
        props.onSaved?.()
      }}
      key={JSON.stringify([
        props.branchId,
        props.memberId,
        epoch,
        props.managedMember?.version,
        props.managedMember?.currentPeriodVersion,
        props.today,
      ])}
      {...props}
      selectedTab={props.selectedTab ?? '구매 이력'}
      onSelectTab={props.onSelectTab ?? (() => {})}
    />
  )
}
