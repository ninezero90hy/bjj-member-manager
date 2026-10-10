import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { Info, Plus } from 'lucide-react'
import { AdminActionDialog } from '../components/AdminActionDialog'
import { PageHeading } from '../components/shared'
import { useBranch } from '../hooks/useBranch'
import { useAdminAuth } from '../hooks/useAdminAuth'
import { useAdminMutation } from '../hooks/useAdminMutation'
import { productManagement } from '../services/productManagement'
import { requiresAdminSessionRefresh } from '../services/adminAuth'
import type { ManagedProduct, ProductInput } from '../domain/productManagement'
import { KioskDevicesPanel } from './KioskDevicesPanel'

const NEW_PRODUCT: ProductInput = {
  name: '',
  durationMonths: 1,
  price: 0,
  isActive: true,
  salesTerms: '',
}
const settingsTabs = [
  { id: 'products', label: '회원권 상품' },
  { id: 'devices', label: '출석 태블릿' },
] as const
type SettingsTab = (typeof settingsTabs)[number]['id']
type ProductList = Awaited<ReturnType<typeof productManagement.list>>

function ProductForm({
  branchId,
  branchName,
  product,
  open,
  onClose,
  onSaved,
}: {
  branchId: string
  branchName: string
  product?: ManagedProduct
  open: boolean
  onClose: () => void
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
  const title = product ? '상품 수정' : '상품 등록'
  return (
    <AdminActionDialog
      open={open}
      title={title}
      description={product ? `${branchName} · ${product.name}` : branchName}
      closeDisabled={mutation.locked}
      onClose={onClose}
    >
      <section aria-label={title}>
        <form
          className="registration-form"
          onSubmit={(event) => {
            event.preventDefault()
            if (mutation.locked) {
              void mutation.submit().then((saved) => {
                if (saved) onSaved()
              })
              return
            }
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
            <label className="form-field-wide">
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
          <div className="toolbar admin-action-footer">
            <button
              className="button button-outline"
              type="button"
              disabled={mutation.locked}
              onClick={onClose}
            >
              취소
            </button>
            <button className="button button-primary" disabled={mutation.busy} type="submit">
              {mutation.locked ? '저장 결과 확인' : '상품 저장'}
            </button>
          </div>
        </form>
      </section>
    </AdminActionDialog>
  )
}

/** 목록과 편집 표시를 구분해 닫기는 초안을 유지하고 저장 성공만 목록을 갱신한다. */
function ProductCatalog() {
  const branch = useBranch()
  const { session, refreshSession } = useAdminAuth()
  const [page, setPage] = useState(1)
  const [revision, setRevision] = useState(0)
  const [editor, setEditor] = useState<{ product?: ManagedProduct; opened: boolean }>()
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
  function openEditor(product?: ManagedProduct) {
    if (
      editor &&
      editor.product?.id === product?.id &&
      editor.product?.version === product?.version
    ) {
      setEditor({ ...editor, opened: true })
      return
    }
    setEditor({ product, opened: true })
  }
  function closeEditor() {
    setEditor((current) => (current ? { ...current, opened: false } : current))
  }
  function finishSave() {
    setEditor(undefined)
    setRevision((current) => current + 1)
  }
  function changePage(nextPage: number) {
    setEditor(undefined)
    setPage(nextPage)
  }
  return (
    <section className="settings-list settings-products-list" aria-label="회원권 상품 관리">
      <div className="settings-list-heading">
        <h2>회원권 상품</h2>
        <button className="button button-primary" disabled={!result} onClick={() => openEditor()}>
          <Plus size={18} aria-hidden="true" /> 상품 등록
        </button>
      </div>
      {editor && (
        <ProductForm
          key={`${editor.product?.id ?? 'new'}:${editor.product?.version ?? 'new'}`}
          branchId={branch.id}
          branchName={branch.name}
          product={editor.product}
          open={editor.opened}
          onClose={closeEditor}
          onSaved={finishSave}
        />
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {!error && !result && <p role="status">상품을 불러오는 중입니다.</p>}
      {result && !result.products.length && (
        <p className="settings-list-empty">
          등록된 상품이 없습니다. 이 지점에서 판매할 회원권 상품을 등록해주세요.
        </p>
      )}
      <div className="settings-list-table">
        <div className="table-scroll">
          <table aria-label="회원권 상품 목록">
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
                  <td>
                    <strong>{product.name}</strong>
                  </td>
                  <td>{product.durationMonths}개월</td>
                  <td>{product.price.toLocaleString('ko-KR')}원</td>
                  <td>
                    <span
                      className={`status-badge ${product.isActive ? 'mat-badge-success' : 'mat-badge-danger'}`}
                    >
                      {product.isActive ? '판매 중' : '판매 중지'}
                    </span>
                  </td>
                  <td>
                    <button
                      className="button button-outline"
                      onClick={() => openEditor(product)}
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
            onClick={() => changePage(page - 1)}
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
            onClick={() => changePage(page + 1)}
            aria-label="다음 상품 페이지"
          >
            다음
          </button>
        </nav>
      </div>
      <p className="settings-list-help">
        <Info size={18} aria-hidden="true" />
        <span>상품 변경은 새 구매부터 적용되며, 기존 구매와 이용기간은 변경되지 않습니다.</span>
      </p>
    </section>
  )
}

/** 탭은 표시만 바꾸고 두 목록의 조회·페이지·초안은 같은 권한 범위 안에서 유지한다. */
function SettingsWorkspace() {
  const branch = useBranch()
  const prefix = useId()
  const [selectedTab, setSelectedTab] = useState<SettingsTab>('products')
  const tabButtons = useRef(new Map<SettingsTab, HTMLButtonElement>())
  function navigateTabs(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const lastIndex = settingsTabs.length - 1
    const destinations: Record<string, number> = {
      ArrowLeft: (index + lastIndex) % settingsTabs.length,
      ArrowRight: (index + 1) % settingsTabs.length,
      Home: 0,
      End: lastIndex,
    }
    const destination = destinations[event.key]
    if (destination === undefined) return
    const tab = settingsTabs[destination]
    if (!tab) return
    event.preventDefault()
    setSelectedTab(tab.id)
    tabButtons.current.get(tab.id)?.focus()
  }
  return (
    <div className="settings-workspace">
      <PageHeading
        eyebrow="SETTINGS"
        title="기본 설정"
        description={`${branch.name}의 회원권 상품과 출석 태블릿을 관리합니다.`}
      />
      <div className="settings-tabs" role="tablist" aria-label="기본 설정 보기">
        {settingsTabs.map((tab, index) => (
          <button
            key={tab.id}
            ref={(button) => {
              if (button) {
                tabButtons.current.set(tab.id, button)
                return
              }
              tabButtons.current.delete(tab.id)
            }}
            type="button"
            role="tab"
            className="settings-tab"
            id={`${prefix}-${tab.id}-tab`}
            aria-controls={`${prefix}-${tab.id}-panel`}
            aria-selected={selectedTab === tab.id}
            tabIndex={selectedTab === tab.id ? 0 : -1}
            onClick={() => setSelectedTab(tab.id)}
            onKeyDown={(event) => navigateTabs(event, index)}
          >
            {tab.label}
          </button>
        ))}
      </div>
      <div
        className="settings-tabpanel"
        id={`${prefix}-products-panel`}
        role="tabpanel"
        aria-labelledby={`${prefix}-products-tab`}
        tabIndex={0}
        hidden={selectedTab !== 'products'}
      >
        <ProductCatalog />
      </div>
      <div
        className="settings-tabpanel"
        id={`${prefix}-devices-panel`}
        role="tabpanel"
        aria-labelledby={`${prefix}-devices-tab`}
        tabIndex={0}
        hidden={selectedTab !== 'devices'}
      >
        <KioskDevicesPanel />
      </div>
    </div>
  )
}

export function ManagedProductsPage() {
  const branch = useBranch()
  const { session } = useAdminAuth()
  return <SettingsWorkspace key={`${branch.id}:${session?.admin.id}:${session?.admin.version}`} />
}
