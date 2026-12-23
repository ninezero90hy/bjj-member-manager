import { createContext, useContext, useLayoutEffect, useId, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import { keepFocusInDialog } from './keepFocusInDialog'
import { Button } from './ui/button'
import '../styles/admin-dialog-details.css'

const DialogPortalContext = createContext(false)

/** 메뉴가 닫혀도 그 안에서 연 업무 창은 독립적으로 표시한다. */
export function PortalAdminActionDialogs({ children }: { children: ReactNode }) {
  return <DialogPortalContext value>{children}</DialogPortalContext>
}

/** native 작업 창을 열고 미확정 저장 중에는 닫기를 차단한다. */
export function AdminActionDialog({
  open,
  title,
  description,
  closeDisabled,
  saveUnconfirmed = closeDisabled,
  onClose,
  children,
}: {
  open: boolean
  title: string
  description?: ReactNode
  closeDisabled: boolean
  saveUnconfirmed?: boolean
  onClose: () => void
  children: ReactNode
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const portal = useContext(DialogPortalContext)
  const titleId = useId()
  const descriptionId = useId()

  useLayoutEffect(() => {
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
    const pathname = location.pathname
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = previousOverflow
      // 다른 화면으로 강제 이동할 때는 이전 진입 버튼으로 초점을 보내지 않는다.
      if (
        element.open &&
        location.pathname === pathname &&
        !element.hasAttribute('data-save-unconfirmed')
      )
        element.close()
    }
  }, [open])

  const content = (
    <dialog
      ref={dialog}
      className="admin-action-dialog"
      data-save-unconfirmed={saveUnconfirmed || undefined}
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
  return portal ? createPortal(content, document.body) : content
}
