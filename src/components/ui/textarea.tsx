import type { ComponentProps } from 'react'
import { cn } from '@/lib/utils'

/** 여러 줄 입력의 기본 브라우저 동작을 유지한다. */
export function Textarea({ className, ...props }: ComponentProps<'textarea'>) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        'tw:flex tw:min-h-20 tw:w-full tw:rounded-md tw:border tw:border-solid tw:border-input tw:bg-background tw:px-3 tw:py-2 tw:text-sm tw:text-foreground tw:focus-visible:ring-2 tw:focus-visible:ring-ring tw:disabled:opacity-50',
        className,
      )}
      {...props}
    />
  )
}
