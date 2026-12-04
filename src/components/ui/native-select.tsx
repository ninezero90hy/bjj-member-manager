import type { ComponentProps } from 'react'
import { ChevronDown } from 'lucide-react'
import { cn } from '@/lib/utils'

/** 운영체제의 선택기와 네이티브 키보드 동작을 유지한다. */
export function NativeSelect({ children, className, ...props }: ComponentProps<'select'>) {
  return (
    <span className="select-control">
      <select
        data-slot="native-select"
        className={cn(
          'tw:w-full tw:rounded-md tw:border tw:border-solid tw:border-input tw:bg-background tw:text-foreground',
          className,
        )}
        {...props}
      >
        {children}
      </select>
      <ChevronDown size={18} aria-hidden="true" />
    </span>
  )
}
