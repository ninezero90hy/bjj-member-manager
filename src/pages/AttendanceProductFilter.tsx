import { InfoNotice } from '../components/InfoNotice'
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { Check, ChevronDown } from 'lucide-react'
import { BusinessStatusBadge } from '../components/ui/badge'
import { Button } from '../components/ui/button'
import { Input } from '../components/ui/input'
import type { ManagedProduct } from '../domain/productManagement'
import { useAdminAuth } from '../hooks/useAdminAuth'
import { requiresAdminSessionRefresh } from '../services/adminAuth'
import { productManagement } from '../services/productManagement'

/** 출석 조회 조건의 상품 초안만 변경하는 검색 가능한 멀티 셀렉트다. */
export function AttendanceProductFilter({
  branchId,
  value,
  onChange,
  maxSelections,
  descriptionId,
}: {
  branchId: string
  value: string[]
  onChange: (value: string[]) => void
  maxSelections?: number
  descriptionId?: string
}) {
  const { session, refreshSession } = useAdminAuth()
  const version = session?.admin.version
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [retry, setRetry] = useState(0)
  const [state, setState] = useState<{
    branchId: string
    version: number
    products?: ManagedProduct[]
    failed?: boolean
  }>()
  const box = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const field = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const listId = useId()
  const limitId = useId()
  const selectionLimitReached = maxSelections !== undefined && value.length >= maxSelections
  const productState = state?.branchId === branchId && state.version === version ? state : undefined
  const needsProducts = open || value.length > 0
  useEffect(() => {
    if (!needsProducts || version === undefined || productState) return
    const controller = new AbortController()
    void productManagement
      .list(branchId, version, controller.signal)
      .then(({ products }) => {
        if (!controller.signal.aborted) setState({ branchId, version, products })
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return
        if (requiresAdminSessionRefresh(error)) {
          void refreshSession()
          return
        }
        setState({ branchId, version, failed: true })
      })
    return () => controller.abort()
  }, [branchId, version, needsProducts, productState, refreshSession, retry])

  useEffect(() => {
    if (!open) return
    function outside(event: PointerEvent) {
      if (event.target instanceof Node && !box.current?.contains(event.target)) setOpen(false)
    }
    field.current?.focus()
    document.addEventListener('pointerdown', outside)
    return () => {
      document.removeEventListener('pointerdown', outside)
    }
  }, [open])

  function onKeyDown(event: KeyboardEvent) {
    if (event.key === 'Escape' && open) {
      event.preventDefault()
      setOpen(false)
      trigger.current?.focus()
      return
    }
    if (event.key === 'Enter' && event.target === field.current) {
      event.preventDefault()
      return
    }
    if (!open || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return
    const options = [
      ...(list.current?.querySelectorAll<HTMLButtonElement>('[role="option"]:not(:disabled)') ??
        []),
    ]
    const current = options.findIndex((option) => option === document.activeElement)
    const next =
      current === -1 ? options[0] : options[current + (event.key === 'ArrowDown' ? 1 : -1)]
    event.preventDefault()
    if (next) next.focus()
    if (!next && event.key === 'ArrowUp') field.current?.focus()
  }

  const products = productState?.products ?? []
  const first = products.find((product) => product.id === value[0])
  const selectedName = first?.name ?? value[0]
  const selectionLabel =
    value.length > 1 ? `${selectedName} 외 ${value.length - 1}개` : selectedName
  const visible = products.filter((product) =>
    product.name.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()),
  )
  return (
    <div
      className="date-filter-field attendance-product-field"
      ref={box}
      onKeyDown={onKeyDown}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false)
      }}
    >
      <span>회원권 상품</span>
      <Button
        ref={trigger}
        type="button"
        variant="outline"
        size="lg"
        className="attendance-product-trigger"
        aria-label={selectionLabel ? `회원권 상품, ${selectionLabel} 선택됨` : '회원권 상품, 전체'}
        aria-describedby={descriptionId}
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-controls={listId}
        onClick={() => {
          setSearch('')
          setOpen(!open)
        }}
      >
        <span>{selectionLabel ?? '전체'}</span>
        <ChevronDown size={16} aria-hidden="true" />
      </Button>
      {open && (
        <div className="attendance-product-popover">
          <Input
            ref={field}
            type="search"
            aria-label="상품명 검색"
            placeholder="상품명 검색"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          {value.length > 0 && (
            <div className="attendance-product-selection-summary">
              <span>{value.length}개 선택</span>
              <Button
                type="button"
                variant="link"
                onClick={() => {
                  field.current?.focus()
                  onChange([])
                }}
              >
                전체 해제
              </Button>
            </div>
          )}
          {selectionLimitReached && (
            <InfoNotice id={limitId} role="status">
              상품은 최대 {maxSelections}개까지 선택할 수 있습니다.
            </InfoNotice>
          )}
          {productState?.failed && (
            <div role="alert">
              상품 목록을 불러오지 못했습니다.
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setState(undefined)
                  setRetry(retry + 1)
                }}
              >
                다시 조회
              </Button>
            </div>
          )}
          {!productState && <p role="status">상품 목록을 불러오는 중입니다.</p>}
          {!!productState?.products && !visible.length && <p>일치하는 상품이 없습니다.</p>}
          <div
            ref={list}
            id={listId}
            role="listbox"
            aria-label="회원권 상품 목록"
            aria-describedby={selectionLimitReached ? limitId : undefined}
            aria-multiselectable="true"
          >
            {visible.map((product) => {
              const selected = value.includes(product.id)
              return (
                <button
                  key={product.id}
                  type="button"
                  role="option"
                  tabIndex={-1}
                  aria-selected={selected}
                  disabled={!selected && selectionLimitReached}
                  onClick={() =>
                    onChange(
                      selected ? value.filter((id) => id !== product.id) : [...value, product.id],
                    )
                  }
                >
                  <span className="attendance-product-option-check" aria-hidden="true">
                    {selected && <Check size={14} />}
                  </span>
                  <span className="attendance-product-option-name">{product.name}</span>
                  {!product.isActive && (
                    <BusinessStatusBadge tone="negative">판매 중지</BusinessStatusBadge>
                  )}
                </button>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}
