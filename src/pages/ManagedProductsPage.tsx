import { KioskDevicesPanel } from './KioskDevicesPanel'
import { useEffect, useState } from 'react'
import { PageHeading } from '../components/shared'
import { useBranch } from '../hooks/useBranch'
import { useAdminAuth } from '../hooks/useAdminAuth'
import { useAdminMutation } from '../hooks/useAdminMutation'
import { productManagement } from '../services/productManagement'
import { requiresAdminSessionRefresh } from '../services/adminAuth'
import type { ManagedProduct, ProductInput } from '../domain/productManagement'

const NEW_PRODUCT: ProductInput = {
  name: '',
  durationMonths: 1,
  price: 0,
  isActive: true,
  salesTerms: '',
}
type ProductList = Awaited<ReturnType<typeof productManagement.list>>
function ProductForm({
  branchId,
  product,
  onSaved,
}: {
  branchId: string
  product?: ManagedProduct
  onSaved: () => void
}) {
  const [input, setInput] = useState<ProductInput>(
    product
      ? {
          name: product.name,
          durationMonths: product.durationMonths,
          price: product.price,
          isActive: product.isActive,
          salesTerms: product.salesTerms,
        }
      : NEW_PRODUCT,
  )
  const mutation = useAdminMutation()
  return (
    <section className="panel" aria-label={product ? '상품 수정' : '상품 등록'}>
      <h2>{product ? '상품 수정' : '상품 등록'}</h2>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          const payload = product ? { ...input, version: product.version } : { ...input }
          void mutation
            .submit((key, csrf, version, signal) =>
              productManagement.save(branchId, product?.id, payload, key, csrf, version, signal),
            )
            .then((saved) => {
              if (saved) onSaved()
            })
        }}
      >
        <fieldset className="registration-fields" disabled={mutation.locked}>
          <label>
            상품명
            <input
              required
              maxLength={100}
              value={input.name}
              onChange={(event) => setInput({ ...input, name: event.target.value })}
            />
          </label>
          <label>
            이용 개월 수
            <input
              type="number"
              required
              min={1}
              step={1}
              value={input.durationMonths}
              onChange={(event) =>
                setInput({ ...input, durationMonths: Number(event.target.value) })
              }
            />
          </label>
          <label>
            기본 금액(원)
            <input
              type="number"
              required
              min={0}
              step={1}
              value={input.price}
              onChange={(event) => setInput({ ...input, price: Number(event.target.value) })}
            />
          </label>
          <label>
            별도 약정 혜택·판매 조건
            <textarea
              maxLength={2000}
              value={input.salesTerms}
              onChange={(event) => setInput({ ...input, salesTerms: event.target.value })}
            />
          </label>
          <label>
            <input
              type="checkbox"
              checked={input.isActive}
              onChange={(event) => setInput({ ...input, isActive: event.target.checked })}
            />
            판매 중
          </label>
        </fieldset>
        <p className="helper-text">
          달력 개월로 계산하며 시작일을 포함합니다. 토요일·공휴일 자동 연장 제외 조건은 새 구매
          계약에 명시합니다. 기존 구매 조건과 확정 종료일은 바뀌지 않습니다.
        </p>
        {mutation.error && (
          <p className="form-error" role="alert">
            {mutation.error}
          </p>
        )}
        <div className="toolbar">
          <button className="button button-primary" disabled={mutation.busy} type="submit">
            {mutation.locked ? '같은 요청 다시 확인' : '상품 저장'}
          </button>
          <button
            className="button button-outline"
            type="button"
            disabled={mutation.busy || mutation.locked}
            onClick={onSaved}
          >
            닫고 최신 목록 확인
          </button>
        </div>
      </form>
    </section>
  )
}

export function ManagedProductsPage() {
  const branch = useBranch()
  const { session, refreshSession } = useAdminAuth()
  const [page, setPage] = useState(1)
  const [revision, setRevision] = useState(0)
  const [editor, setEditor] = useState<{ product?: ManagedProduct }>()
  const key = JSON.stringify([branch.id, session?.admin.version, page, revision])
  const [state, setState] = useState<{ key: string; result?: ProductList; error?: string }>()
  const result = state?.key === key ? state.result : undefined
  const error = state?.key === key ? state.error : undefined
  useEffect(() => {
    if (!session) return
    const controller = new AbortController()
    void productManagement
      .list(branch.id, page, session.admin.version, controller.signal)
      .then((saved) => {
        if (!controller.signal.aborted) setState({ key, result: saved })
      })
      .catch((failure: unknown) => {
        if (controller.signal.aborted) return
        if (requiresAdminSessionRefresh(failure)) {
          void refreshSession()
          return
        }
        setState({ key, error: '상품 목록을 불러오지 못했습니다. 다시 확인해주세요.' })
      })
    return () => controller.abort()
  }, [branch.id, page, session, refreshSession, key])
  function reload() {
    setEditor(undefined)
    setRevision(revision + 1)
  }
  return (
    <>
      <PageHeading
        eyebrow="SETTINGS"
        title="기본 설정"
        description="허용 지점의 상품을 등록하고 판매 조건을 관리합니다."
        action={
          <button
            className="button button-primary"
            disabled={!result}
            onClick={() => setEditor({})}
          >
            상품 등록
          </button>
        }
      />
      {editor && (
        <ProductForm
          key={`${branch.id}:${editor.product?.id ?? 'new'}`}
          branchId={branch.id}
          product={editor.product}
          onSaved={reload}
        />
      )}
      <section className="panel settings-panel">
        <div className="section-heading">
          <h2>기간형 회원권 상품</h2>
          <button className="button button-outline" onClick={reload}>
            다시 불러오기
          </button>
        </div>
        {error && <p role="alert">{error}</p>}
        {!error && !result && <p role="status">상품을 불러오는 중입니다.</p>}
        {result && !result.products.length && (
          <p>
            등록된 상품이 없습니다. 기본 상품은 1개월권·3개월권이며 이 지점에 필요한 상품을
            등록해주세요.
          </p>
        )}
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>상품명</th>
                <th>기간</th>
                <th>기본 금액</th>
                <th>판매 상태</th>
                <th>관리</th>
              </tr>
            </thead>
            <tbody>
              {result?.products.map((product) => (
                <tr key={product.id}>
                  <td>{product.name}</td>
                  <td>{product.durationMonths}개월</td>
                  <td>{product.price.toLocaleString('ko-KR')}원</td>
                  <td>{product.isActive ? '판매 중' : '판매 중지'}</td>
                  <td>
                    <button
                      className="button button-outline"
                      onClick={() => setEditor({ product })}
                      aria-label={`${product.name} 수정`}
                    >
                      수정
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <nav className="pagination" aria-label="상품 목록 페이지">
          <button
            className="button button-outline"
            disabled={!result || page === 1}
            onClick={() => {
              setEditor(undefined)
              setPage(page - 1)
            }}
            aria-label="이전 상품 페이지"
          >
            이전
          </button>
          <span className="pagination-current" aria-current="page">
            {page}페이지
          </span>
          <button
            className="button button-outline"
            disabled={!result?.hasMore}
            onClick={() => {
              setEditor(undefined)
              setPage(page + 1)
            }}
            aria-label="다음 상품 페이지"
          >
            다음
          </button>
        </nav>
        <p className="helper-text">
          판매 중지 상품은 신규 구매에 사용할 수 없습니다. 기존 구매·결제와 약정 혜택은 보존합니다.
        </p>
      </section>
      <KioskDevicesPanel />
    </>
  )
}
