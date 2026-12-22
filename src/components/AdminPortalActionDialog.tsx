import { useEffect, useId, useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react'
import { X } from 'lucide-react'
import { Button } from './ui/button'
import { markRetainedMaintenanceDraft } from '../services/maintenanceStatus'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from './ui/dialog'
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from './ui/alert-dialog'

type Props = {
  open: boolean
  title: string
  description: ReactNode
  closeDisabled: boolean
  preservesDraft?: boolean
  busy: boolean
  onClose: () => void
  children: ReactNode
  kind: 'dialog' | 'alert-dialog'
  openerRef?: RefObject<HTMLElement | null>
}

/** 지정한 업무 창의 초안은 호출부에 두고, 포털의 열림과 초점만 제어한다. */
export function AdminPortalActionDialog({
  open,
  title,
  description,
  closeDisabled,
  preservesDraft,
  busy,
  onClose,
  children,
  kind,
  openerRef,
}: Props) {
  const draftId = useId()
  useEffect(() => () => markRetainedMaintenanceDraft(draftId, false), [draftId, preservesDraft])
  const draftEvents = preservesDraft && {
    onChangeCapture: () => markRetainedMaintenanceDraft(draftId, true),
    onResetCapture: () => markRetainedMaintenanceDraft(draftId, false),
  }
  const content = useRef<HTMLDivElement>(null)
  const opener = useRef<HTMLElement | null>(null)
  const fallback = useRef<HTMLElement | null>(null)
  const returnScope = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    if (open && busy) content.current?.focus()
  }, [open, busy])
  function focusInitial(event: Event) {
    event.preventDefault()
    opener.current =
      openerRef?.current ??
      (document.activeElement instanceof HTMLElement ? document.activeElement : null)
    fallback.current = opener.current?.closest('main') ?? null
    returnScope.current = opener.current?.closest('[data-dialog-return-scope]') ?? null
    content.current
      ?.querySelector<HTMLElement>(
        'select:not(:disabled), input:not(:disabled), textarea:not(:disabled)',
      )
      ?.focus()
    if (content.current) content.current.scrollTop = 0
  }
  function restoreFocus(event: Event) {
    event.preventDefault()
    const savedNotice = returnScope.current?.querySelector<HTMLElement>('[data-dialog-return]')
    if (savedNotice?.isConnected && savedNotice.getClientRects().length) {
      savedNotice.focus()
      return
    }
    const element = opener.current
    if (
      element?.isConnected &&
      element.getClientRects().length &&
      !(element instanceof HTMLButtonElement && element.disabled)
    ) {
      element.focus()
      return
    }
    if (fallback.current?.isConnected) fallback.current.focus()
  }
  function changeOpen(nextOpen: boolean) {
    if (!nextOpen && !closeDisabled) onClose()
  }
  function handleEscape(event: KeyboardEvent) {
    if (closeDisabled || content.current?.querySelector('dialog:modal')) event.preventDefault()
  }
  const closeButton = (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      className="admin-action-dialog-close"
      aria-label="닫기"
      disabled={closeDisabled}
      onClick={onClose}
    >
      <X size={20} aria-hidden="true" />
    </Button>
  )
  if (kind === 'alert-dialog')
    return (
      <AlertDialog open={open} onOpenChange={changeOpen}>
        <AlertDialogContent
          ref={content}
          data-action-locked={closeDisabled || undefined}
          {...draftEvents}
          onOpenAutoFocus={focusInitial}
          onCloseAutoFocus={restoreFocus}
          onEscapeKeyDown={handleEscape}
        >
          <header className="admin-action-dialog-heading">
            <div>
              <AlertDialogTitle>{title}</AlertDialogTitle>
              <AlertDialogDescription>{description}</AlertDialogDescription>
            </div>
            {closeButton}
          </header>
          <div className="admin-action-dialog-body">{children}</div>
        </AlertDialogContent>
      </AlertDialog>
    )
  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogContent
        ref={content}
        data-action-locked={closeDisabled || undefined}
        {...draftEvents}
        onOpenAutoFocus={focusInitial}
        onCloseAutoFocus={restoreFocus}
        onPointerDownOutside={(event) => event.preventDefault()}
        onInteractOutside={(event) => event.preventDefault()}
        onEscapeKeyDown={handleEscape}
      >
        <header className="admin-action-dialog-heading">
          <div>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </div>
          {closeButton}
        </header>
        <div className="admin-action-dialog-body">{children}</div>
      </DialogContent>
    </Dialog>
  )
}
