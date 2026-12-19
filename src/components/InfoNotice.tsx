import { Info } from 'lucide-react'
import type { ComponentProps } from 'react'
import { cn } from '../lib/utils'

export function InfoNotice({ children, className, ...props }: ComponentProps<'p'>) {
  return (
    <p {...props} className={cn('admin-info-notice', className)}>
      <Info size={14} aria-hidden="true" />
      <span>{children}</span>
    </p>
  )
}
