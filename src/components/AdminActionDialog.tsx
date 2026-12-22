import { useEffect, useId, useRef, type ReactNode } from 'react'
import { X } from 'lucide-react'
import { keepFocusInDialog } from './keepFocusInDialog'
import { Button } from './ui/button'
import '../styles/admin-dialog-details.css'

/** 업무 입력을 유지한 채 표시만 닫으며 미확정 저장 중에는 닫기를 차단한다. */
export function AdminActionDialog({
  open,
  title,
  description,
  closeDisabled,
  preservesDraft,
  onClose,
  children,
}: {
  open: boolean
  title: string
  description?: ReactNode
  closeDisabled: boolean
  preservesDraft?: boolean
  onClose: () => void
  children: ReactNode
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const descriptionId = useId()

  useEffect(() => {
    const element = dialog.current
    if (!element) return
    if (!open) {
      if (element.open) element.close()
      return
    }
    if (!element.open) element.showModal()
    element
      .querySelector<HTMLElement>(
        'select:not(:disabled), input:not(:disabled), textarea:not(:disabled)',
      )
      ?.focus()
    element.scrollTop = 0
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = previousOverflow
      if (element.open) element.close()
    }
  }, [open])

  return (
    <dialog
      ref={dialog}
      className="admin-action-dialog"
      data-action-locked={closeDisabled || undefined}
      data-preserves-draft={preservesDraft || undefined}
      aria-labelledby={titleId}
      aria-describedby={description ? descriptionId : undefined}
      onKeyDown={keepFocusInDialog}
      onCancel={(event) => {
        event.preventDefault()
        if (!closeDisabled) onClose()
      }}
    >
      <header className="admin-action-dialog-heading">
        <div>
          <h2 id={titleId}>{title}</h2>
          {description && <p id={descriptionId}>{description}</p>}
        </div>
        <Button
          size="icon"
          variant="ghost"
          type="button"
          className="admin-action-dialog-close"
          aria-label="닫기"
          disabled={closeDisabled}
          onClick={onClose}
        >
          <X size={20} aria-hidden="true" />
        </Button>
      </header>
      <div className="admin-action-dialog-body">{children}</div>
    </dialog>
  )
}
