import { Button } from '../components/ui/button'
import { Input } from '../components/ui/input'
import { Textarea } from '../components/ui/textarea'
import { useSearchParams } from 'react-router'
import { useEffect, useState } from 'react'
import { SelectControl } from '../components/SelectControl'
import { AdminActionDialog } from '../components/AdminActionDialog'
import type { ManagedMember } from '../domain/memberManagement'
import { MemberDialogDescription } from '../components/shared'
import {
  PAYMENT_METHODS,
  SESSION_MEMBERSHIP_CONTRACT_NOTICE,
  type PurchaseInput,
} from '../domain/membershipPurchase'
import { UNLIMITED_WEEKLY_ATTENDANCE_DAYS } from '../domain/membershipProductTerms'
import { nextMembershipPurchaseStart, planMembershipPurchase } from '../domain/membership'
import { productManagement } from '../services/productManagement'
import { saveMembershipPurchase } from '../services/membershipPurchase'
import { requiresAdminSessionRefresh } from '../services/adminAuth'
import { useAdminAuth } from '../hooks/useAdminAuth'
import { useAdminMutation } from '../hooks/useAdminMutation'

type ProductList = Awaited<ReturnType<typeof productManagement.list>>
const paymentLabels = { cash: '현금', card: '카드', bank_transfer: '계좌이체', other: '기타' }

function purchaseTitle(member: ManagedMember) {
  if (!member.membership) return '회원권 등록'
  if (member.status === 'expired' || member.status === 'refunded') return '새 회원권 등록'
  return '회원권 추가 구매'
}

function purchaseBlockReason(member: ManagedMember, selectedType?: 'months' | 'sessions') {
  if (member.status === 'paused') return '휴회 중에는 회원권을 추가 구매할 수 없습니다.'
  if (
    selectedType &&
    member.membership?.status === 'active' &&
    selectedType !== (member.membership.terms?.type ?? 'months')
  )
    return '다른 유형은 기존 회원권을 환불한 뒤 등록할 수 있습니다.'
  return undefined
}

const SESSION_OPTION_BATCH_SIZE = 100

function InitialSessionsField({
  total,
  value,
  onChange,
}: {
  total: number
  value: number
  onChange: (value: number) => void
}) {
  const [first, setFirst] = useState(1)
  const count = Math.min(SESSION_OPTION_BATCH_SIZE, total - first + 1)
  const choices = Array.from({ length: count }, (_, index) => first + index)
  if (!choices.includes(value)) choices.push(value)
  return (
    <div>
      <label>
        초기 남은 횟수
        <SelectControl value={value} onChange={(event) => onChange(Number(event.target.value))}>
          {choices.map((choice) => (
            <option key={choice} value={choice}>
              {choice}회
            </option>
          ))}
        </SelectControl>
      </label>
      {total > SESSION_OPTION_BATCH_SIZE && (
        <div className="toolbar">
          <Button
            type="button"
            variant="outline"
            disabled={first === 1}
            onClick={() => setFirst(first - SESSION_OPTION_BATCH_SIZE)}
          >
            이전 횟수
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={total - first < SESSION_OPTION_BATCH_SIZE}
            onClick={() => setFirst(first + SESSION_OPTION_BATCH_SIZE)}
          >
            다음 횟수
          </Button>
        </div>
      )}
    </div>
  )
}

function PurchaseForm({
  member,
  today,
  onSaved,
  open,
  onClose,
}: {
  member: ManagedMember
  today: string
  onSaved: () => void
  open: boolean
  onClose: () => void
}) {
  const { session, refreshSession } = useAdminAuth()
  const [revision, setRevision] = useState(0)
  const [selection, setSelection] = useState({
    id: '',
    productVersion: 0,
    method: 'cash',
    note: '',
    confirmed: false,
    startDate: today,
    endDate: '',
    initialRemainingSessions: 0,
    initialRemainingReason: '',
  })
  const mutation = useAdminMutation()
  const key = JSON.stringify([member.branchId, session?.admin.version, revision])
  const [state, setState] = useState<{ key: string; result?: ProductList; error?: string }>()
  const result = state?.key === key ? state.result : undefined
  const error = state?.key === key ? state.error : undefined
  const availableProducts = result?.products.filter((product) => product.isActive) ?? []
  const selected = availableProducts.find(
    (product) => product.id === selection.id && product.version === selection.productVersion,
  )
  const membership = member.membership
  const currentType = membership?.terms?.type ?? 'months'
  const extending = membership?.status === 'active' && membership.endDate >= today
  const sessionStartDate =
    extending && membership ? nextMembershipPurchaseStart(membership.endDate) : selection.startDate
  const blockReason =
    sessionStartDate === undefined
      ? '추가 구매 시작일이 지원 날짜 범위를 벗어납니다.'
      : purchaseBlockReason(member, selected?.type)
  const sessionPurchase =
    selected?.type === 'sessions'
      ? {
          startDate: sessionStartDate ?? '',
          endDate: selection.endDate,
          initialRemainingSessions: selection.initialRemainingSessions || selected.totalSessions,
          initialRemainingReason: selection.initialRemainingReason,
        }
      : undefined
  function purchasePlan() {
    if (!selected || blockReason) return undefined
    try {
      return planMembershipPurchase(
        membership,
        selected.type === 'months'
          ? selected.durationMonths
          : {
              startDate: sessionStartDate ?? '',
              endDate: selection.endDate,
            },
        today,
      )
    } catch {
      return undefined
    }
  }
  const plan = purchasePlan()
  const initialReasonRequired =
    selected?.type === 'sessions' &&
    !!sessionPurchase &&
    sessionPurchase.initialRemainingSessions !== selected.totalSessions
  const ready =
    !!plan &&
    selection.confirmed &&
    (!initialReasonRequired || !!selection.initialRemainingReason.trim())
  const existingSessions =
    extending && membership?.terms?.type === 'sessions' ? membership.terms.remainingSessions : 0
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
  return (
    <AdminActionDialog
      open={open}
      title={purchaseTitle(member)}
      description={<MemberDialogDescription name={member.name} phone={member.phone} />}
      closeDisabled={mutation.locked}
      onClose={onClose}
    >
      <section aria-label="회원권 구매">
        <p className="helper-text">이미 받은 결제 내용을 기록합니다.</p>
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
          <p>등록 가능한 상품이 없습니다. 기본 설정에서 확인해주세요.</p>
        )}
        <form
          className="registration-form membership-purchase-form"
          onSubmit={(event) => {
            event.preventDefault()
            if (mutation.locked) {
              void mutation.submit().then((saved) => {
                if (saved) onSaved()
              })
              return
            }
            const method = PAYMENT_METHODS.find((candidate) => candidate === selection.method)
            if (!selected || !method || !ready) return
            const input: PurchaseInput = {
              productId: selected.id,
              productVersion: selected.version,
              memberVersion: member.version,
              periodId: member.membership?.id ?? null,
              periodVersion: member.currentPeriodVersion ?? null,
              method,
              note: selection.note,
              expectedToday: today,
              termsConfirmed: true,
              ...(sessionPurchase ? { sessionPurchase } : {}),
            }
            void mutation
              .submit((requestKey, csrf, version, signal) =>
                saveMembershipPurchase(
                  member.branchId,
                  member.id,
                  input,
                  requestKey,
                  csrf,
                  version,
                  signal,
                ),
              )
              .then((saved) => {
                if (saved) onSaved()
              })
          }}
        >
          <fieldset className="registration-fields" disabled={mutation.locked}>
            <label>
              상품
              <SelectControl
                required
                value={selection.id}
                onChange={(event) => {
                  const product = availableProducts.find(
                    (candidate) => candidate.id === event.target.value,
                  )
                  setSelection({
                    ...selection,
                    id: product?.id ?? '',
                    productVersion: product?.version ?? 0,
                    confirmed: false,
                    startDate: today,
                    endDate: '',
                    initialRemainingSessions: 0,
                    initialRemainingReason: '',
                  })
                }}
              >
                <option value="">상품을 선택해주세요</option>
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
            {blockReason && <p className="membership-action-notice">{blockReason}</p>}
            {selected?.type === 'months' && (!extending || currentType !== 'months') && (
              <dl className="detail-list form-field-wide">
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
            {selected?.type === 'sessions' && sessionPurchase && (
              <>
                <label>
                  시작일
                  <Input
                    type="date"
                    required
                    value={sessionStartDate ?? ''}
                    readOnly={extending}
                    onChange={(event) =>
                      setSelection({
                        ...selection,
                        startDate: event.target.value,
                        confirmed: false,
                      })
                    }
                  />
                </label>
                <label>
                  종료일
                  <Input
                    type="date"
                    required
                    min={sessionStartDate}
                    value={selection.endDate}
                    onChange={(event) =>
                      setSelection({ ...selection, endDate: event.target.value, confirmed: false })
                    }
                  />
                </label>
                <dl className="detail-list form-field-wide">
                  <div>
                    <dt>총 횟수</dt>
                    <dd>{selected.totalSessions}회</dd>
                  </div>
                </dl>
                <InitialSessionsField
                  key={selected.id}
                  total={selected.totalSessions}
                  value={sessionPurchase.initialRemainingSessions}
                  onChange={(value) =>
                    setSelection({
                      ...selection,
                      initialRemainingSessions: value,
                      initialRemainingReason: '',
                      confirmed: false,
                    })
                  }
                />
                {initialReasonRequired && (
                  <label className="form-field-wide">
                    초기 남은 횟수 변경 사유
                    <Textarea
                      required
                      maxLength={2000}
                      value={selection.initialRemainingReason}
                      onChange={(event) =>
                        setSelection({ ...selection, initialRemainingReason: event.target.value })
                      }
                    />
                  </label>
                )}
              </>
            )}
            <label>
              메모 (선택)
              <Textarea
                maxLength={2000}
                placeholder="선택 입력"
                value={selection.note}
                onChange={(event) => setSelection({ ...selection, note: event.target.value })}
              />
            </label>
            {plan && (
              <div className="purchase-period-review form-field-wide">
                <h3>이용기간 확인</h3>
                <dl className="detail-list">
                  <div>
                    <dt>현재 이용기간</dt>
                    <dd>
                      {member.membership
                        ? `${member.membership.startDate} ~ ${member.membership.endDate}`
                        : '없음'}
                    </dd>
                  </div>
                  <div>
                    <dt>이번 구매 이용기간</dt>
                    <dd>
                      {plan.calculatedStartDate} ~ {plan.calculatedEndDate}
                    </dd>
                  </div>
                  <div className="purchase-period-result">
                    <dt>저장 후 전체 이용기간</dt>
                    <dd>
                      {plan.periodStartDate} ~ {plan.periodEndDate} (
                      {plan.extending ? '기존 기간 연장' : '새 기간 등록'})
                    </dd>
                  </div>
                  {sessionPurchase && (
                    <div>
                      <dt>저장 후 남은 횟수</dt>
                      <dd>
                        {existingSessions}회 + {sessionPurchase.initialRemainingSessions}회 ={' '}
                        {existingSessions + sessionPurchase.initialRemainingSessions}회
                      </dd>
                    </div>
                  )}
                </dl>
              </div>
            )}
            <div className="purchase-contract form-field-wide">
              <h3>판매 조건</h3>
              {selected && (
                <p>
                  {selected.name} ·{' '}
                  {selected.type === 'months'
                    ? `달력 기준 ${selected.durationMonths}개월`
                    : `${selected.totalSessions}회`}{' '}
                  · 별도 약정 혜택: {selected.salesTerms || '없음'}
                </p>
              )}
              {selected?.type === 'sessions' ? (
                <p>{SESSION_MEMBERSHIP_CONTRACT_NOTICE}</p>
              ) : (
                <p>
                  시작일과 종료일을 포함해 달력 개월로 계산합니다. 시작일에서 약정 개월 뒤 같은
                  날짜가 있으면 그 전날까지, 없으면 해당 월 말일까지입니다. 매월 1일 시작은 마지막
                  이용월 말일까지입니다. 종료일은 마지막 이용 가능일이며 시설 운영시간 내에 이용할
                  수 있습니다. 종료일이 토요일·공휴일이라는 이유만으로 자동 연장되지는 않습니다.
                  휴회·휴관 조정은 별도 규정을 따릅니다.
                </p>
              )}
            </div>
            <label>
              <input
                type="checkbox"
                required
                checked={selection.confirmed}
                onChange={(event) =>
                  setSelection({ ...selection, confirmed: event.target.checked })
                }
              />
              {selected?.type === 'sessions'
                ? '이용기간·횟수·실제 결제와 판매 조건을 회원 계약에 명시했음을 확인했습니다'
                : '구매 기간·실제 결제·판매 조건과 시작일 포함·토요일/공휴일 자동 연장 제외 조건을 회원 계약에 명시했음을 확인했습니다'}
            </label>
          </fieldset>
          {mutation.error && (
            <p className="form-error" role="alert">
              {mutation.error}
            </p>
          )}
          <div className="toolbar admin-action-footer">
            <Button
              size="lg"
              variant="outline"
              type="button"
              disabled={mutation.locked}
              onClick={onClose}
            >
              취소
            </Button>
            <Button
              size="lg"
              variant="default"
              type="submit"
              disabled={mutation.busy || (!mutation.locked && !ready)}
            >
              {mutation.locked ? '저장 결과 확인' : '저장'}
            </Button>
          </div>
        </form>
      </section>
    </AdminActionDialog>
  )
}

export function MembershipPurchasePanel({
  member,
  today,
  onSaved,
}: {
  member: ManagedMember
  today: string
  onSaved: () => void
}) {
  const [query, setQuery] = useSearchParams()
  const [opened, setOpened] = useState(query.get('purchase') === '1')
  const [started, setStarted] = useState(opened)
  function close() {
    setOpened(false)
    if (query.get('purchase') !== '1') return
    const nextQuery = new URLSearchParams(query)
    nextQuery.delete('purchase')
    setQuery(nextQuery, { replace: true })
  }
  if (member.withdrawnAt !== null) return null
  if (member.currentPeriodVersion === undefined)
    return <p>구매 전 최신 회원 정보를 다시 확인해주세요.</p>
  return (
    <>
      <Button
        size="lg"
        variant="default"
        onClick={() => {
          setStarted(true)
          setOpened(true)
        }}
      >
        {purchaseTitle(member)}
      </Button>
      {started && (
        <PurchaseForm
          key={member.version}
          member={member}
          today={today}
          open={opened}
          onClose={close}
          onSaved={() => {
            close()
            onSaved()
          }}
        />
      )}
    </>
  )
}
