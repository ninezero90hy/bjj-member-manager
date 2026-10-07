import { useSearchParams } from 'react-router'
import { useEffect, useState } from 'react'
import { SelectControl } from '../components/SelectControl'
import type { ManagedMember } from '../domain/memberManagement'
import {
  MEMBERSHIP_CONTRACT_NOTICE,
  PAYMENT_METHODS,
  type PurchaseInput,
} from '../domain/membershipPurchase'
import { planMembershipPurchase } from '../domain/membership'
import { productManagement } from '../services/productManagement'
import { saveMembershipPurchase } from '../services/membershipPurchase'
import { requiresAdminSessionRefresh } from '../services/adminAuth'
import { useAdminAuth } from '../hooks/useAdminAuth'
import { useAdminMutation } from '../hooks/useAdminMutation'

type ProductList = Awaited<ReturnType<typeof productManagement.list>>
const paymentLabels = { cash: '현금', card: '카드', bank_transfer: '계좌이체', other: '기타' }
function PurchaseForm({
  member,
  today,
  onSaved,
}: {
  member: ManagedMember
  today: string
  onSaved: () => void
}) {
  const { session, refreshSession } = useAdminAuth()
  const [page, setPage] = useState(1)
  const [revision, setRevision] = useState(0)
  const [selection, setSelection] = useState({
    id: '',
    productVersion: 0,
    amount: 0,
    method: 'cash',
    note: '',
    confirmed: false,
  })
  const mutation = useAdminMutation()
  const key = JSON.stringify([member.branchId, session?.admin.version, page, revision])
  const [state, setState] = useState<{ key: string; result?: ProductList; error?: string }>()
  const result = state?.key === key ? state.result : undefined
  const error = state?.key === key ? state.error : undefined
  const selected = result?.products.find(
    (product) =>
      product.id === selection.id &&
      product.isActive &&
      product.version === selection.productVersion,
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
      .list(member.branchId, page, session.admin.version, controller.signal)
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
  }, [member.branchId, session, refreshSession, page, key])
  return (
    <section className="panel" aria-label="회원권 구매">
      <h2>회원권 등록·추가 구매</h2>
      {error && <p role="alert">{error}</p>}
      {!error && !result && <p role="status">판매 상품을 불러오는 중입니다.</p>}
      {result && !result.products.some((product) => product.isActive) && (
        <p>이 페이지에는 판매 중인 상품이 없습니다. 다른 페이지나 기본 설정에서 확인해주세요.</p>
      )}
      <form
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
            amount: selection.amount,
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
            구매 상품
            <SelectControl
              required
              value={selection.id}
              onChange={(event) => {
                const product = result?.products.find(
                  (candidate) => candidate.id === event.target.value,
                )
                setSelection({
                  ...selection,
                  id: product?.id ?? '',
                  productVersion: product?.version ?? 0,
                  amount: product?.price ?? 0,
                  confirmed: false,
                })
              }}
            >
              <option value="">상품을 선택해주세요</option>
              {result?.products
                .filter((product) => product.isActive)
                .map((product) => (
                  <option key={product.id} value={product.id}>
                    {product.name} · {product.durationMonths}개월 ·{' '}
                    {product.price.toLocaleString('ko-KR')}원
                  </option>
                ))}
            </SelectControl>
          </label>
          <label>
            실제 결제 금액(원)
            <input
              type="number"
              required
              min={0}
              step={1}
              value={selection.amount}
              onChange={(event) =>
                setSelection({ ...selection, amount: Number(event.target.value) })
              }
            />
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
            결제 메모
            <textarea
              maxLength={2000}
              value={selection.note}
              onChange={(event) => setSelection({ ...selection, note: event.target.value })}
            />
          </label>
          {selected && <p>별도 약정 혜택·판매 조건: {selected.salesTerms || '없음'}</p>}
          {plan && (
            <dl className="detail-list">
              <div>
                <dt>변경 전 현재 기간</dt>
                <dd>
                  {member.membership
                    ? `${member.membership.startDate} ~ ${member.membership.endDate}`
                    : '없음'}
                </dd>
              </div>
              <div>
                <dt>이번 구매 계산 기간</dt>
                <dd>
                  {plan.calculatedStartDate} ~ {plan.calculatedEndDate}
                </dd>
              </div>
              <div>
                <dt>저장 후 현재 기간</dt>
                <dd>
                  {plan.periodStartDate} ~ {plan.periodEndDate} (
                  {plan.extending ? '기존 기간 연장' : '새 기간 등록'})
                </dd>
              </div>
            </dl>
          )}
          <p>{MEMBERSHIP_CONTRACT_NOTICE}</p>
          <label>
            <input
              type="checkbox"
              required
              checked={selection.confirmed}
              onChange={(event) => setSelection({ ...selection, confirmed: event.target.checked })}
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
        <div className="toolbar">
          <button
            className="button button-primary"
            type="submit"
            disabled={
              mutation.busy || (!mutation.locked && (!selected || !plan || !selection.confirmed))
            }
          >
            {mutation.locked ? '같은 요청 다시 확인' : '구매 기록 저장'}
          </button>
          <button
            className="button button-outline"
            type="button"
            disabled={mutation.locked}
            onClick={onSaved}
          >
            최신 회원 정보 다시 확인
          </button>
        </div>
      </form>
      <nav className="pagination" aria-label="구매 상품 목록 페이지">
        <button
          className="button button-outline"
          disabled={mutation.locked || page === 1 || !result}
          onClick={() => {
            setSelection({ ...selection, id: '', confirmed: false })
            setPage(page - 1)
          }}
          aria-label="이전 구매 상품"
        >
          이전
        </button>
        <span className="pagination-current" aria-current="page">
          {page}페이지
        </span>
        <button
          className="button button-outline"
          disabled={mutation.locked || !result?.hasMore}
          onClick={() => {
            setSelection({ ...selection, id: '', confirmed: false })
            setPage(page + 1)
          }}
          aria-label="다음 구매 상품"
        >
          다음
        </button>
      </nav>
      <div className="pagination-tools">
        <button
          className="button button-outline"
          disabled={mutation.locked}
          onClick={() => {
            setSelection({ ...selection, id: '', confirmed: false })
            setRevision(revision + 1)
          }}
        >
          상품 다시 확인
        </button>
      </div>
      <p className="helper-text">
        결제는 수기로 기록합니다. 카드 승인·자동 결제는 연결되지 않습니다. 불명확한 저장은 같은
        입력과 키로 다시 확인합니다.
      </p>
    </section>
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
  const [query] = useSearchParams()
  const [opened, setOpened] = useState(query.get('purchase') === '1')
  if (member.withdrawnAt !== null) return <p>탈퇴 회원은 새 회원권을 구매할 수 없습니다.</p>
  if (member.currentPeriodVersion === undefined)
    return <p>구매 전 최신 회원 정보를 다시 확인해주세요.</p>
  if (!opened)
    return (
      <button className="button button-primary" onClick={() => setOpened(true)}>
        회원권 등록·추가 구매
      </button>
    )
  return <PurchaseForm member={member} today={today} onSaved={onSaved} />
}
