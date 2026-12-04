import type { ComponentProps } from 'react'
import { cn } from '@/lib/utils'

/** 스크롤 영역은 호출자가 정하고 표의 기본 접근성 의미를 유지한다. */
export function Table({ className, ...props }: ComponentProps<'table'>) {
  return <table data-slot="table" className={cn('tw:w-full tw:text-sm', className)} {...props} />
}
