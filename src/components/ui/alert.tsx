import { cva, type VariantProps } from 'class-variance-authority'
import type { ComponentProps } from 'react'
import { cn } from '@/lib/utils'

const alertVariants = cva(
  'tw:relative tw:w-full tw:rounded-lg tw:border tw:border-solid tw:px-4 tw:py-3 tw:text-sm',
  {
    variants: {
      variant: {
        default: 'tw:border-border tw:bg-background tw:text-foreground',
        destructive: 'tw:border-destructive tw:bg-background tw:text-destructive',
      },
    },
    defaultVariants: { variant: 'default' },
  },
)

function Alert({
  className,
  variant,
  ...props
}: ComponentProps<'div'> & VariantProps<typeof alertVariants>) {
  return (
    <div
      data-slot="alert"
      role="alert"
      className={cn(alertVariants({ variant, className }))}
      {...props}
    />
  )
}

export { Alert }
