import { useAdminListBudget } from '../hooks/useAdminListBudget'
import { EmptyState } from '../components/shared'
import { TruncatedText } from '../components/TruncatedText'
import { AdminMutationFeedback } from '../components/AdminMutationFeedback'
import { InfoNotice } from '../components/InfoNotice'
import { Button } from '../components/ui/button'
import { BusinessStatusBadge } from '../components/ui/badge'
import { Table } from '../components/ui/table'
import { TabsList, TabsTrigger } from '../components/ui/tabs'
import { Input, NoteInput } from '../components/ui/input'
import { SelectControl } from '../components/SelectControl'
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { Plus } from 'lucide-react'
import { AdminActionDialog } from '../components/AdminActionDialog'
import { PageHeading } from '../components/shared'
import { useBranch } from '../hooks/useBranch'
import { useAdminAuth } from '../hooks/useAdminAuth'
import { useProductAdminMutation } from '../hooks/useProductAdminMutation'
import { useAdminRouteFetcher } from '../hooks/useAdminRouteFetcher'
import { productManagement } from '../services/productManagement'
import { settingsRouteSearch } from '../services/settingsRoutes'
import {
  UNLIMITED_WEEKLY_ATTENDANCE_DAYS,
  WEEKLY_ATTENDANCE_DAYS,
} from '../domain/membershipProductTerms'
import type { ManagedProduct, ProductInput } from '../domain/productManagement'
import { KioskDevicesPanel } from './KioskDevicesPanel'
import '../styles/settings-design.css'

type ProductDraft = Pick<ProductInput, 'name' | 'isActive' | 'salesTerms'> &
  (
    | { type: 'months'; durationMonths: string; weeklyAttendanceDays: number }
    | { type: 'sessions'; totalSessions: string }
  )

const NEW_PRODUCT: ProductDraft = {
  name: '',
  type: 'months',
  durationMonths: '1',
  weeklyAttendanceDays: UNLIMITED_WEEKLY_ATTENDANCE_DAYS,
  isActive: true,
  salesTerms: '',
}
const settingsTabs = [
  { id: 'products', label: '회원권 상품' },
  { id: 'devices', label: '출석 태블릿' },
] as const
type SettingsTab = (typeof settingsTabs)[number]['id']
type ProductList = Awaited<ReturnType<typeof productManagement.list>>

function productFormDraft(product?: ManagedProduct): ProductDraft {
  if (!product) return NEW_PRODUCT
  const common = { name: product.name, isActive: product.isActive, salesTerms: product.salesTerms }
  if (product.type === 'months')
    return {
      ...common,
      type: 'months',
      durationMonths: String(product.durationMonths),
      weeklyAttendanceDays: product.weeklyAttendanceDays,
    }
  return { ...common, type: 'sessions', totalSessions: String(product.totalSessions) }
}

function productSubmission(draft: ProductDraft): ProductInput | undefined {
  const quantity = draft.type === 'months' ? draft.durationMonths : draft.totalSessions
  if (!/^\d+$/.test(quantity)) return undefined
  const count = Number(quantity)
  if (!Number.isSafeInteger(count) || count < 1) return undefined
  return draft.type === 'months'
    ? { ...draft, durationMonths: count }
    : { ...draft, totalSessions: count }
}

function ProductForm({
  branchId,
  branchName,
  product,
  open,
  onClose,
  onSaved,
  onConflictRefresh,
  refreshingConflict,
  conflictRefreshFailed,
}: {
  branchId: string
  branchName: string
  product?: ManagedProduct
  open: boolean
  onClose: () => void
  onSaved: () => void
  onConflictRefresh: () => void
  refreshingConflict: boolean
  conflictRefreshFailed: boolean
}) {
  const [draft, setDraft] = useState(() => productFormDraft(product))
  const mutation = useProductAdminMutation(branchId, product)
  const weeklyDaysHint = useId()
  const quantityInput = useRef<HTMLInputElement>(null)
  const title = product ? '상품 수정' : '상품 등록'
  function closeDialog() {
    onClose()
    if (mutation.refreshRequired) onConflictRefresh()
  }
  return (
    <AdminActionDialog
      open={open}
      title={title}
      description={product ? `${branchName} · ${product.name}` : branchName}
      closeDisabled={mutation.locked || mutation.busy || refreshingConflict}
      saveUnconfirmed={mutation.saveUnconfirmed}
      onClose={closeDialog}
    >
      <section aria-label={title}>
        <form
          className="registration-form"
          onSubmit={(event) => {
            event.preventDefault()
            if (mutation.locked) return
            const input = productSubmission(draft)
            if (!input) {
              quantityInput.current?.focus()
              return
            }
            const payload = product ? { ...input, version: product.version } : input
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
              <Input
                required
                maxLength={100}
                value={draft.name}
                onChange={(event) => setDraft({ ...draft, name: event.target.value })}
              />
            </label>
            <label className="form-field-wide">
              상품 유형
              <SelectControl
                value={draft.type}
                onChange={(event) => {
                  const common = {
                    name: draft.name,
                    isActive: draft.isActive,
                    salesTerms: draft.salesTerms,
                  }
                  if (event.target.value === 'sessions') {
                    setDraft({ ...common, type: 'sessions', totalSessions: '1' })
                    return
                  }
                  setDraft({
                    ...common,
                    type: 'months',
                    durationMonths: '1',
                    weeklyAttendanceDays: UNLIMITED_WEEKLY_ATTENDANCE_DAYS,
                  })
                }}
              >
                <option value="months">개월권</option>
                <option value="sessions">횟수권</option>
              </SelectControl>
            </label>
            {draft.type === 'months' ? (
              <>
                <label>
                  이용 개월 수
                  <Input
                    type="number"
                    required
                    min={1}
                    step={1}
                    max={Number.MAX_SAFE_INTEGER}
                    ref={quantityInput}
                    value={draft.durationMonths}
                    onChange={(event) => setDraft({ ...draft, durationMonths: event.target.value })}
                  />
                </label>
                <div className="settings-weekly-days-field">
                  <label>
                    주 출석 가능일
                    <SelectControl
                      aria-describedby={weeklyDaysHint}
                      value={draft.weeklyAttendanceDays}
                      onChange={(event) =>
                        setDraft({ ...draft, weeklyAttendanceDays: Number(event.target.value) })
                      }
                    >
                      {WEEKLY_ATTENDANCE_DAYS.map((days) => (
                        <option key={days} value={days}>
                          {days === UNLIMITED_WEEKLY_ATTENDANCE_DAYS
                            ? `${days}일 (무제한)`
                            : `${days}일`}
                        </option>
                      ))}
                    </SelectControl>
                  </label>
                  <InfoNotice id={weeklyDaysHint} className="field-hint">
                    한국 시간 월요일~일요일 기준
                  </InfoNotice>
                </div>
              </>
            ) : (
              <label>
                총 횟수
                <Input
                  type="number"
                  required
                  min={1}
                  step={1}
                  max={Number.MAX_SAFE_INTEGER}
                  ref={quantityInput}
                  value={draft.totalSessions}
                  onChange={(event) => setDraft({ ...draft, totalSessions: event.target.value })}
                />
              </label>
            )}
            <label className="form-field-wide">
              별도 약정 혜택·판매 조건
              <NoteInput
                maxLength={2000}
                value={draft.salesTerms.replace(/\r\n?|\n/g, ' ')}
                onChange={(event) => setDraft({ ...draft, salesTerms: event.target.value })}
              />
            </label>
            {draft.type === 'months' && (
              <InfoNotice className="form-field-wide helper-text">
                달력 개월·시작일 포함. 새 구매 계약에 토요일·공휴일 자동 연장 제외 조건을
                명시하세요. 기존 계약·확정 종료일은 유지됩니다.
              </InfoNotice>
            )}
            <label className="settings-confirmation">
              <input
                type="checkbox"
                checked={draft.isActive}
                onChange={(event) => setDraft({ ...draft, isActive: event.target.checked })}
              />
              판매 중
            </label>
          </fieldset>
          <AdminMutationFeedback
            mutation={mutation}
            onRetrySaved={onSaved}
            open={open}
            onRefresh={onConflictRefresh}
            refreshing={refreshingConflict}
            refreshFailed={conflictRefreshFailed}
          />
          <div className="toolbar admin-action-footer">
            <Button
              size="lg"
              variant="outline"
              type="button"
              disabled={mutation.locked || mutation.busy || refreshingConflict}
              onClick={closeDialog}
            >
              취소
            </Button>
            <Button
              size="lg"
              variant="default"
              disabled={mutation.locked || mutation.refreshRequired}
              type="submit"
            >
              저장
            </Button>
          </div>
        </form>
      </section>
    </AdminActionDialog>
  )
}

/** 상품 목록과 작업 창을 관리하고 저장이 확인되면 목록을 갱신한다. */
function ProductCatalog() {
  const branch = useBranch()
  const { epoch, mode } = useAdminAuth()
  const [revision, setRevision] = useState(0)
  const [editor, setEditor] = useState<{
    product?: ManagedProduct
    epoch: number
  }>()
  const [savedEpoch, setSavedEpoch] = useState<number>()
  const [conflictRefresh, setConflictRefresh] = useState(false)
  const retryPending = useRef(false)
  const retryButton = useRef<HTMLButtonElement>(null)
  const saveNotice = useRef<HTMLParagraphElement>(null)
  const queryKey = settingsRouteSearch({ resource: 'products', revision })
  const state = useAdminRouteFetcher<ProductList>({
    branchId: branch.id,
    href: `/admin/${branch.slug}/settings?${queryKey}`,
    queryKey,
  })
  const result = state.result
  const error = state.error ? '상품 목록을 불러오지 못했습니다. 다시 확인해주세요.' : undefined
  const saved = mode === 'authenticated' && savedEpoch === epoch
  useEffect(() => {
    if (!retryPending.current || state.loading) return
    retryPending.current = false
    if (document.activeElement !== document.body) return
    if (error) retryButton.current?.focus()
    if (result && saved) saveNotice.current?.focus()
  }, [state.loading, error, result, saved])
  const conflictRefreshComplete = conflictRefresh && !state.loading && Boolean(result)
  function refreshAfterConflict() {
    setConflictRefresh(true)
    setRevision((current) => current + 1)
  }
  function openEditor(product?: ManagedProduct) {
    setConflictRefresh(false)
    setSavedEpoch(undefined)
    setEditor({ product, epoch })
  }
  function closeEditor() {
    setEditor(undefined)
  }
  function finishSave(savedAtEpoch: number) {
    setEditor(undefined)
    setSavedEpoch(savedAtEpoch)
    setRevision((current) => current + 1)
  }
  return (
    <section className="settings-list settings-products-list" aria-label="회원권 상품 관리">
      <div className="settings-list-heading">
        <h2>회원권 상품</h2>
        <Button size="lg" variant="default" disabled={!result} onClick={() => openEditor()}>
          <Plus size={18} aria-hidden="true" /> 상품 등록
        </Button>
      </div>
      {!conflictRefreshComplete && editor && editor.epoch === epoch && mode === 'authenticated' && (
        <ProductForm
          key={`${editor.product?.id ?? 'new'}:${editor.product?.version ?? 'new'}`}
          branchId={branch.id}
          branchName={branch.name}
          product={editor.product}
          open
          onClose={closeEditor}
          onSaved={() => finishSave(editor.epoch)}
          onConflictRefresh={refreshAfterConflict}
          refreshingConflict={conflictRefresh && state.loading}
          conflictRefreshFailed={conflictRefresh && Boolean(error)}
        />
      )}
      {saved && (
        <p ref={saveNotice} role="status" tabIndex={-1}>
          상품 저장이 완료되었습니다.
        </p>
      )}
      {error && (
        <div className="form-error" role="alert">
          <p>{error}</p>
          <Button
            size="lg"
            ref={retryButton}
            variant="outline"
            type="button"
            onClick={() => {
              retryPending.current = true
              setRevision((current) => current + 1)
            }}
          >
            목록 다시 조회
          </Button>
        </div>
      )}
      {!error && !result && <p role="status">상품을 불러오는 중입니다.</p>}
      {result && !result.products.length && (
        <EmptyState title="등록된 상품이 없습니다.">상품 등록을 눌러주세요.</EmptyState>
      )}
      <div className="settings-list-table">
        <div
          className="table-scroll"
          data-admin-list="settings-products"
          data-admin-list-fit
          role="region"
          aria-label="회원권 상품 표 스크롤"
          tabIndex={0}
        >
          <Table aria-label="회원권 상품 목록">
            <thead>
              <tr>
                <th>상품명</th>
                <th>유형</th>
                <th>이용 조건</th>
                <th>판매 상태</th>
                <th>관리</th>
              </tr>
            </thead>
            <tbody>
              {result?.products.map((product) => (
                <tr key={product.id}>
                  <td>
                    <strong>
                      <TruncatedText text={product.name} />
                    </strong>
                  </td>
                  <td>{product.type === 'months' ? '개월권' : '횟수권'}</td>
                  <td>
                    {product.type === 'months'
                      ? `${product.durationMonths}개월`
                      : `${product.totalSessions}회`}
                  </td>
                  <td>
                    <BusinessStatusBadge tone={product.isActive ? 'positive' : 'negative'}>
                      {product.isActive ? '판매 중' : '판매 중지'}
                    </BusinessStatusBadge>
                  </td>
                  <td>
                    <Button
                      size="lg"
                      variant="outline"
                      onClick={() => openEditor(product)}
                      aria-label={`${product.name} 수정`}
                    >
                      수정
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        </div>
      </div>
      <InfoNotice className="settings-list-help">
        상품 변경은 새 구매부터 적용되며, 기존 구매와 이용기간은 변경되지 않습니다.
      </InfoNotice>
    </section>
  )
}

/** 탭은 표시만 바꾸고 두 목록의 조회·초안은 같은 권한 범위 안에서 유지한다. */
function SettingsWorkspace() {
  const listGroup = useAdminListBudget(true)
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
    <div ref={listGroup} className="admin-list-group settings-workspace">
      <PageHeading eyebrow="SETTINGS" title="기본 설정" />
      <TabsList className="settings-tabs" role="tablist" aria-label="기본 설정 보기">
        {settingsTabs.map((tab, index) => (
          <TabsTrigger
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
          </TabsTrigger>
        ))}
      </TabsList>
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
