import type { ComponentProps } from 'react'
import { cn } from '@/lib/utils'

/** 기본 입력의 레이블과 브라우저 동작을 유지한다. */
export function Input({ className, ...props }: ComponentProps<'input'>) {
  return (
    <input
      data-slot="input"
      className={cn(
        'tw:flex tw:h-11 tw:w-full tw:rounded-md tw:border tw:border-solid tw:border-input tw:bg-background tw:px-3 tw:py-2 tw:text-sm tw:text-foreground tw:focus-visible:ring-2 tw:focus-visible:ring-ring tw:disabled:opacity-50',
        className,
      )}
      {...props}
    />
  )
}

/** 메모·사유를 편집할 때 Enter로 업무 저장을 실행하지 않는다. */
export function NoteInput(props: Omit<ComponentProps<'input'>, 'type' | 'onKeyDown'>) {
  return (
    <Input
      {...props}
      type="text"
      onKeyDown={(event) => {
        if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.preventDefault()
      }}
    />
  )
}
