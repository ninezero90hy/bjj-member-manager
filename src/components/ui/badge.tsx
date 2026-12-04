import type { ComponentProps } from 'react'
import { cn } from '@/lib/utils'

/** 회원 상태의 텍스트를 유지하는 배지다. */
export function Badge({ className, ...props }: ComponentProps<'span'>) {
  return (
    <span
      data-slot="badge"
      className={cn(
        'tw:inline-flex tw:items-center tw:rounded-md tw:text-sm tw:font-medium',
        className,
      )}
      {...props}
    />
  )
}
