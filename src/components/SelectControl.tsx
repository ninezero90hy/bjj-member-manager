import type { ComponentProps } from 'react'
import { ChevronDown } from 'lucide-react'

/** 기본 select의 레이블·키보드·선택 동작을 유지하며 MAT 표시를 공통 적용한다. */
export function SelectControl({ children, ...properties }: ComponentProps<'select'>) {
  return (
    <span className="select-control">
      <select {...properties}>{children}</select>
      <ChevronDown size={18} aria-hidden="true" />
    </span>
  )
}
