import { Button } from '../components/ui/button'
import { Textarea } from '../components/ui/textarea'
import { useSearchParams } from 'react-router'
import { useEffect, useState } from 'react'
import { SelectControl } from '../components/SelectControl'
import { AdminActionDialog } from '../components/AdminActionDialog'
import type { ManagedMember } from '../domain/memberManagement'
import { MemberDialogDescription } from '../components/shared'
import { PAYMENT_METHODS, type PurchaseInput } from '../domain/membershipPurchase'
import { UNLIMITED_WEEKLY_ATTENDANCE_DAYS } from '../domain/membershipProductTerms'
import { planMembershipPurchase } from '../domain/membership'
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
  })
  const mutation = useAdminMutation()
  const key = JSON.stringify([member.branchId, session?.admin.version, revision])
  const [state, setState] = useState<{ key: string; result?: ProductList; error?: string }>()
  const result = state?.key === key ? state.result : undefined
  const error = state?.key === key ? state.error : undefined
  const availableProducts =
    result?.products
      .filter((product) => product.type === 'months')
      .filter(
        (product) =>
          product.isActive && product.weeklyAttendanceDays === UNLIMITED_WEEKLY_ATTENDANCE_DAYS,
      ) ?? []
  const selected = availableProducts.find(
    (product) => product.id === selection.id && product.version === selection.productVersion,
  )
  function purchasePlan() {
    if (!selected) return undefined
    try {
      return planMembershipPurchase(member.membership, selected.durationMonths, today)
    } catch {
      return undefined
    }
  }
  const plan = purchasePlan()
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
            if (!selected || !method || !selection.confirmed || !plan) return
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
                  })
                }}
              >
                <option value="">상품을 선택해주세요</option>
                {availableProducts.map((product) => (
                  <option key={product.id} value={product.id}>
                    {product.name} · {product.durationMonths}개월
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
                </dl>
              </div>
            )}
            <div className="purchase-contract form-field-wide">
              <h3>판매 조건</h3>
              {selected && (
                <p>
                  {selected.name} · 달력 기준 {selected.durationMonths}개월 · 별도 약정 혜택:{' '}
                  {selected.salesTerms || '없음'}
                </p>
              )}
              <p>
                시작일과 종료일을 포함해 달력 개월로 계산합니다. 시작일에서 약정 개월 뒤 같은 날짜가
                있으면 그 전날까지, 없으면 해당 월 말일까지입니다. 매월 1일 시작은 마지막 이용월
                말일까지입니다. 종료일은 마지막 이용 가능일이며 시설 운영시간 내에 이용할 수
                있습니다. 종료일이 토요일·공휴일이라는 이유만으로 자동 연장되지는 않습니다.
                휴회·휴관 조정은 별도 규정을 따릅니다.
              </p>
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
              구매 기간·실제 결제·판매 조건과 시작일 포함·토요일/공휴일 자동 연장 제외 조건을 회원
              계약에 명시했음을 확인했습니다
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
              disabled={
                mutation.busy || (!mutation.locked && (!selected || !plan || !selection.confirmed))
              }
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
