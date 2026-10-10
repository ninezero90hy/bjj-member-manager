import { useEffect, useId, useRef, type KeyboardEvent, type ReactNode } from 'react'
import { X } from 'lucide-react'

/** 업무 입력을 유지한 채 표시만 닫으며 미확정 저장 중에는 닫기를 차단한다. */
export function MemberActionDialog({
  open,
  title,
  description,
  closeDisabled,
  onClose,
  children,
}: {
  open: boolean
  title: string
  description: string
  closeDisabled: boolean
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

  function keepFocusInDialog(event: KeyboardEvent<HTMLDialogElement>) {
    if (event.key !== 'Tab') return
    const controls = Array.from(
      event.currentTarget.querySelectorAll<HTMLElement>(
        'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]',
      ),
    ).filter((control) => control.tabIndex >= 0 && control.getClientRects().length > 0)
    const first = controls[0]
    const last = controls[controls.length - 1]
    if (!first || !last) {
      event.preventDefault()
      return
    }
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault()
      last.focus()
      return
    }
    if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault()
      first.focus()
    }
  }

  return (
    <dialog
      ref={dialog}
      className="member-action-dialog"
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      onKeyDown={keepFocusInDialog}
      onCancel={(event) => {
        event.preventDefault()
        if (!closeDisabled) onClose()
      }}
    >
      <header className="member-action-dialog-heading">
        <div>
          <h2 id={titleId}>{title}</h2>
          <p id={descriptionId}>{description}</p>
        </div>
        <button
          type="button"
          className="button button-ghost member-action-dialog-close"
          aria-label="닫기"
          disabled={closeDisabled}
          onClick={onClose}
        >
          <X size={20} aria-hidden="true" />
        </button>
      </header>
      <div className="member-action-dialog-body">{children}</div>
    </dialog>
  )
}
