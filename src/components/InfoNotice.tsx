import { CircleAlert, CircleCheck, Info, TriangleAlert } from 'lucide-react'
import type { ComponentProps } from 'react'
import { cn } from '../lib/utils'

const noticeIcons = {
  info: Info,
  warning: TriangleAlert,
  error: CircleAlert,
  success: CircleCheck,
}

type InfoNoticeProps = ComponentProps<'p'> & { tone?: keyof typeof noticeIcons }

export function InfoNotice({ children, className, tone = 'info', ...props }: InfoNoticeProps) {
  const Icon = noticeIcons[tone]
  return (
    <p {...props} className={cn('admin-info-notice', className)} data-notice-tone={tone}>
      <Icon size={14} aria-hidden="true" />
      <span>{children}</span>
    </p>
  )
}
