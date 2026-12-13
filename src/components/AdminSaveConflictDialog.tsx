import { useId, useLayoutEffect, useRef } from 'react'
import { Button } from './ui/button'
import { ADMIN_LATEST_LOOKUP_FAILURE, type AdminSaveConflict } from '../domain/adminSaveConflict'

/** 저장 폼 위에서 확인만 받으며 닫은 뒤 기존 초점 범위로 돌아간다. */
export function AdminSaveConflictDialog({
  conflict,
  onConfirm,
}: {
  conflict: AdminSaveConflict
  onConfirm: () => void
}) {
  const titleId = useId()
  const descriptionId = useId()
  const dialog = useRef<HTMLDialogElement>(null)
  const confirm = useRef<HTMLButtonElement>(null)

  useLayoutEffect(() => {
    const element = dialog.current
    if (!element) return
    element.showModal()
    confirm.current?.focus()
    return () => element.close()
  }, [])

  return (
    <dialog
      ref={dialog}
      role="alertdialog"
      className="admin-save-conflict-dialog"
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      onCancel={(event) => {
        event.preventDefault()
        event.stopPropagation()
      }}
      onKeyDown={(event) => {
        event.stopPropagation()
        if (event.key === 'Tab') event.preventDefault()
      }}
    >
      <h2 id={titleId}>이번 변경은 저장되지 않았어요.</h2>
      <p id={descriptionId}>
        {conflict === 'reload-failed' ? (
          ADMIN_LATEST_LOOKUP_FAILURE
        ) : (
          <>
            다른 화면에서 먼저 저장한 내용이 있어요.
            <br />
            최신 내용을 확인한 뒤 다시 저장해 주세요.
          </>
        )}
      </p>
      <div className="admin-save-conflict-actions">
        <Button type="button" ref={confirm} onClick={onConfirm}>
          확인
        </Button>
      </div>
    </dialog>
  )
}
