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

export type BusinessStatusTone = 'neutral' | 'positive' | 'warning' | 'negative' | 'info'

/** 같은 의미의 관리자 업무 상태를 같은 태그로 표시한다. */
export function BusinessStatusBadge({
  tone = 'neutral',
  className,
  ...props
}: ComponentProps<'span'> & { tone?: BusinessStatusTone }) {
  return (
    <Badge
      {...props}
      className={cn('status-badge business-status', `business-status-${tone}`, className)}
    />
  )
}
