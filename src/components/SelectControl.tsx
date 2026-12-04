import type { ComponentProps } from 'react'
import { NativeSelect } from './ui/native-select'

/** 기본 select의 레이블·키보드·선택 동작을 유지한다. */
export function SelectControl({ children, ...properties }: ComponentProps<'select'>) {
  return <NativeSelect {...properties}>{children}</NativeSelect>
}
