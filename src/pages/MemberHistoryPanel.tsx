import { MembershipPauseResolutionPanel } from './MembershipPauseResolutionPanel'
import type { ManagedMember } from '../domain/memberManagement'
import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { EmptyState } from '../components/shared'
import type {
  MemberHistory,
  MembershipChangeHistory,
  MembershipPauseHistory,
  MembershipPeriodHistory,
  MembershipPurchaseHistory,
  MembershipRefundHistory,
  PaymentHistory,
  HistoryRecording,
} from '../domain/types'
import { memberRepository } from '../services/memberRepository'
import { requiresAdminSessionRefresh } from '../services/adminAuth'
import { useAdminAuth } from '../hooks/useAdminAuth'
import { memberManagement } from '../services/memberManagement'
import { readSalesTermsSnapshot } from '../services/memberHistory'

type MemberHistoryPanelProps = {
  branchId: string
  memberId: string
  currentPeriodId?: string
  managedMember?: ManagedMember
  today?: string
  onSaved?: () => void
  compact?: boolean
}

type HistoryRequest = {
  branchId: string
  memberId: string
  page: number
  adminVersion?: number
  authenticated: boolean
}
type HistoryState = HistoryRequest &
  ({ status: 'ready'; history: MemberHistory } | { status: 'error' })
type HistoryColumn<Row> = { heading: string; value: (row: Row) => ReactNode }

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
const changeKindLabels: Record<MembershipChangeHistory['kind'], string> = {
  registration: '가입',
  extension: '연장',
  pause: '휴회',
  pause_cancel: '휴회 취소',
  pause_return: '휴회 조기 복귀',
  compensation: '보상 연장',
  adjustment: '기간 조정',
  refund: '환불',
}
const recordedAtFormatter = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})

function formatPeriod(startDate: string | null, endDate: string | null): string {
  if (!startDate || !endDate) return '-'
  return `${startDate} ~ ${endDate}`
}

function formatRecordedAt(recordedAt: string): string {
  const instant = new Date(recordedAt)
  if (!Number.isFinite(instant.getTime())) return '-'
  return recordedAtFormatter.format(instant)
}

function SalesTerms({ purchase }: { purchase: MembershipPurchaseHistory }) {
  if (!purchase.salesTermsSnapshotJson) return purchase.salesTerms.trim() || '-'
  const terms = readSalesTermsSnapshot(purchase.salesTermsSnapshotJson)
  return (
    <div>
      {terms.description || '-'}
      <details>
        <summary>당시 기간 계산 기준</summary>
        <ul>
          <li>시작일 {terms.startDayIncluded ? '포함' : '제외'}</li>
          <li>주말·공휴일 자동 연장 {terms.weekendHolidayAutoExtension ? '있음' : '없음'}</li>
          <li>최소 일수 보장 {terms.minimumDaysGuaranteed ? '있음' : '없음'}</li>
        </ul>
      </details>
    </div>
  )
}

/** 인증 이력에만 처리자와 기록 시각을 표시하며 가상 미리보기의 빈 값을 보충하지 않는다. */
function withRecording<Row extends Partial<HistoryRecording>>(
  columns: HistoryColumn<Row>[],
  authenticated: boolean,
): HistoryColumn<Row>[] {
  if (!authenticated) return columns
  return [
    ...columns,
    {
      heading: '처리 관리자',
      value: (row) => <span title={row.recordedById}>{row.recordedBy ?? '-'}</span>,
    },
    {
      heading: '기록 시각',
      value: (row) => (row.recordedAt ? formatRecordedAt(row.recordedAt) : '-'),
    },
  ]
}

const pauseResolutionColumns: HistoryColumn<MembershipPauseHistory>[] = [
  { heading: '취소·복귀 관리자', value: (row) => row.resolvedBy ?? '-' },
  {
    heading: '취소·복귀 시각',
    value: (row) => (row.resolvedAt ? formatRecordedAt(row.resolvedAt) : '-'),
  },
]
const changeDetailColumns: HistoryColumn<MembershipChangeHistory>[] = [
  {
    heading: '변경 일수',
    value: (row) =>
      row.daysDelta === null || row.daysDelta === undefined ? '-' : `${row.daysDelta}일`,
  },
  {
    heading: '구매 개월 수',
    value: (row) =>
      row.durationMonths === null || row.durationMonths === undefined
        ? '-'
        : `${row.durationMonths}개월`,
  },
  {
    heading: '변경 후 이용 상태',
    value: (row) => (row.afterStatus === 'refunded' ? '환불 · 이용 중지' : '환불 없음'),
  },
]

const purchaseColumns: HistoryColumn<MembershipPurchaseHistory>[] = [
  { heading: '구매일', value: (purchase) => formatRecordedAt(purchase.purchasedAt) },
  {
    heading: '당시 상품',
    value: (purchase) => `${purchase.productName} · ${purchase.durationMonths}개월`,
  },
  {
    heading: '당시 계산한 이용기간',
    value: (purchase) => formatPeriod(purchase.calculatedStartDate, purchase.calculatedEndDate),
  },
  { heading: '구매 금액', value: (purchase) => `${purchase.amount.toLocaleString('ko-KR')}원` },
  { heading: '당시 판매 조건', value: (purchase) => <SalesTerms purchase={purchase} /> },
]
const paymentColumns: HistoryColumn<PaymentHistory>[] = [
  { heading: '결제일', value: (payment) => formatRecordedAt(payment.paidAt) },
  { heading: '결제 수단', value: (payment) => paymentMethodLabels[payment.method] },
  { heading: '결제 금액', value: (payment) => `${payment.amount.toLocaleString('ko-KR')}원` },
]
const pauseColumns: HistoryColumn<MembershipPauseHistory>[] = [
  { heading: '처리 상태', value: (pause) => pauseStatusLabels[pause.status] },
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
  { heading: '사유', value: (pause) => pause.reason.trim() || '-' },
]
const refundColumns: HistoryColumn<MembershipRefundHistory>[] = [
  { heading: '환불일', value: (refund) => refund.refundDate },
  { heading: '환불 금액', value: (refund) => `${refund.amount.toLocaleString('ko-KR')}원` },
  { heading: '사유', value: (refund) => refund.reason.trim() || '-' },
]
const changeColumns: HistoryColumn<MembershipChangeHistory>[] = [
  { heading: '기록일', value: (change) => formatRecordedAt(change.createdAt) },
  { heading: '변경 종류', value: (change) => changeKindLabels[change.kind] },
  {
    heading: '변경 전 이용기간',
    value: (change) => formatPeriod(change.beforeStartDate, change.beforeEndDate),
  },
  {
    heading: '변경 후 이용기간',
    value: (change) => formatPeriod(change.afterStartDate, change.afterEndDate),
  },
  { heading: '사유', value: (change) => change.reason.trim() || '-' },
]

/** 조회 범위가 바뀌면 이전 요청을 취소하고 지점·회원·페이지가 일치하는 이력만 반영한다. */
function useMemberHistory(branchId: string, memberId: string, page: number) {
  const { mode, session, refreshSession } = useAdminAuth()
  const authenticated = mode === 'authenticated'
  const adminVersion = session?.admin.version
  const [state, setState] = useState<HistoryState>()

  useEffect(() => {
    const controller = new AbortController()
    const scope = { branchId, memberId, page, adminVersion, authenticated }
    if (authenticated && adminVersion === undefined) return

    const operation =
      authenticated && adminVersion !== undefined
        ? memberManagement.history(branchId, memberId, page, adminVersion, controller.signal)
        : memberRepository.history(branchId, memberId, page, controller.signal, adminVersion)
    operation
      .then((history) => {
        if (controller.signal.aborted) return
        if (
          history.branchId !== branchId ||
          history.memberId !== memberId ||
          history.pagination.page !== page
        ) {
          setState({ ...scope, status: 'error' })
          return
        }
        setState({ ...scope, status: 'ready', history })
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return
        if (requiresAdminSessionRefresh(error)) {
          controller.abort()
          setState(undefined)
          void refreshSession()
          return
        }
        setState({ ...scope, status: 'error' })
      })

    return () => controller.abort()
  }, [branchId, memberId, page, adminVersion, authenticated, refreshSession])

  if (
    state?.branchId !== branchId ||
    state.memberId !== memberId ||
    state.page !== page ||
    state.adminVersion !== adminVersion ||
    state.authenticated !== authenticated
  ) {
    return undefined
  }
  return state
}

function HistoryTable<Row extends { id: string }>({
  title,
  rows,
  columns,
}: {
  title: string
  rows: Row[]
  columns: HistoryColumn<Row>[]
}) {
  if (!rows.length) {
    return (
      <section className="member-history-table">
        <h3>{title}</h3>
        <p className="muted">이 페이지에 표시할 {title}이 없습니다.</p>
      </section>
    )
  }

  return (
    <section className="member-history-table">
      <h3>{title}</h3>
      <div className="table-scroll">
        <table>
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
              <tr key={row.id}>
                {columns.map((column) => (
                  <td key={column.heading}>{column.value(row)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )
}

function HistoryGroup({
  title,
  compact,
  children,
}: {
  title: string
  compact: boolean
  children: ReactNode
}) {
  if (!compact) return children
  return (
    <details className="member-history-group">
      <summary>{title}</summary>
      <div className="member-history-group-body">{children}</div>
    </details>
  )
}

function HistoryRecords({
  history,
  currentPeriodId,
  authenticated,
  compact,
  pauseActions,
}: {
  history: MemberHistory
  currentPeriodId?: string
  authenticated: boolean
  compact: boolean
  pauseActions: ReactNode
}) {
  const groups = [
    history.periods,
    history.purchases,
    history.payments,
    history.pauses,
    history.refunds,
    history.changes,
  ]
  if (groups.every((records) => !records.length)) {
    return (
      <EmptyState title="저장된 이력이 없습니다">
        이 회원에게 표시할 저장된 이력이 없습니다.
      </EmptyState>
    )
  }

  const periodColumns: HistoryColumn<MembershipPeriodHistory>[] = [
    {
      heading: '구분',
      value: (period) => (period.id === currentPeriodId ? '현재 관리 기간' : '이전 관리 기간'),
    },
    { heading: '이용기간', value: (period) => formatPeriod(period.startDate, period.endDate) },
    {
      heading: '환불 여부',
      value: (period) => (period.status === 'refunded' ? '환불' : '환불 없음'),
    },
  ]

  return (
    <>
      <HistoryGroup title="이용기간 이력" compact={compact}>
        <HistoryTable title="이용기간 이력" rows={history.periods} columns={periodColumns} />
      </HistoryGroup>
      <HistoryTable
        title="구매 이력"
        rows={history.purchases}
        columns={withRecording(purchaseColumns, authenticated)}
      />
      <HistoryTable
        title="결제 이력"
        rows={history.payments}
        columns={withRecording(
          authenticated
            ? [
                ...paymentColumns,
                { heading: '결제 메모', value: (payment: PaymentHistory) => payment.note || '-' },
              ]
            : paymentColumns,
          authenticated,
        )}
      />
      <HistoryGroup title="휴회 이력" compact={compact}>
        <HistoryTable
          title="휴회 이력"
          rows={history.pauses}
          columns={withRecording(
            authenticated ? [...pauseColumns, ...pauseResolutionColumns] : pauseColumns,
            authenticated,
          )}
        />
        {pauseActions}
      </HistoryGroup>
      <HistoryGroup title="환불 이력" compact={compact}>
        <HistoryTable
          title="환불 이력"
          rows={history.refunds}
          columns={withRecording(refundColumns, authenticated)}
        />
      </HistoryGroup>
      <HistoryGroup title="기간 변경 이력" compact={compact}>
        <HistoryTable
          title="기간 변경 이력"
          rows={history.changes}
          columns={withRecording(
            authenticated ? [...changeColumns, ...changeDetailColumns] : changeColumns,
            authenticated,
          )}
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
}: MemberHistoryPanelProps) {
  const [page, setPage] = useState(1)
  const { mode } = useAdminAuth()
  const authenticated = mode === 'authenticated'
  const state = useMemberHistory(branchId, memberId, page)
  const loading = !state
  const hasMore = state?.status === 'ready' && state.history.pagination.hasMore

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
        <p role="alert" className="form-error">
          회원권 이력을 불러오지 못했습니다. 새로고침 후 다시 확인해주세요.
        </p>
      )
    }
    return (
      <>
        <HistoryRecords
          history={state.history}
          currentPeriodId={currentPeriodId}
          authenticated={authenticated}
          compact={compact}
          pauseActions={
            authenticated &&
            managedMember &&
            today &&
            onSaved &&
            state.history.pauses.map((pause) => (
              <MembershipPauseResolutionPanel
                key={`${pause.id}:${managedMember.version}`}
                member={managedMember}
                pause={pause}
                today={today}
                onSaved={onSaved}
              />
            ))
          }
        />
      </>
    )
  }

  return (
    <section className="panel" aria-label="회원권 이력" aria-busy={loading}>
      <div className="section-heading">
        <h2>회원권 이력</h2>
        {!authenticated && <span className="preview-tag">가상 이력 · 조회 전용</span>}
      </div>
      {renderHistory()}
      <nav className="pagination" aria-label="회원권 이력 페이지">
        <button
          type="button"
          className="button button-outline"
          disabled={loading || page === 1}
          onClick={() => setPage(page - 1)}
          aria-label="이전 페이지"
        >
          이전
        </button>
        <span className="pagination-current" aria-current="page" aria-live="polite">
          {page}페이지
        </span>
        <button
          type="button"
          className="button button-outline"
          disabled={loading || !hasMore}
          onClick={() => setPage(page + 1)}
          aria-label="다음 페이지"
        >
          다음
        </button>
      </nav>
      <p className="table-caption">
        {authenticated && managedMember
          ? '종류별 보존 이력을 페이지 단위로 확인합니다. 현재 휴회의 취소·복귀는 별도 확인 항목에서 처리합니다.'
          : '종류별 보존 이력을 페이지 단위로 확인합니다. 이 화면은 조회 전용입니다.'}
      </p>
    </section>
  )
}

export function MemberHistoryPanel(props: MemberHistoryPanelProps) {
  return (
    <ScopedMemberHistoryPanel
      key={JSON.stringify([
        props.branchId,
        props.memberId,
        props.managedMember?.version,
        props.today,
      ])}
      {...props}
    />
  )
}
