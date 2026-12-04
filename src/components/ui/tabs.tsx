import type { ComponentProps } from 'react'
import { cn } from '@/lib/utils'

/** 선택 상태와 키보드 전환은 업무 화면이 제어한다. */
export function TabsList({ className, ...props }: ComponentProps<'div'>) {
  return <div data-slot="tabs-list" className={cn('tw:flex', className)} {...props} />
}

/** 기존 roving tab index와 이벤트를 그대로 전달한다. */
export function TabsTrigger({ className, ...props }: ComponentProps<'button'>) {
  return (
    <button
      data-slot="tabs-trigger"
      className={cn('tw:inline-flex tw:items-center tw:justify-center', className)}
      {...props}
    />
  )
}
