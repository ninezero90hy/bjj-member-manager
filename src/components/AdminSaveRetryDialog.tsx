import { useId, useLayoutEffect, useRef } from 'react'
import type { AdminSaveRetryState } from '../hooks/useAdminMutation'
import { InfoNotice } from './InfoNotice'
import { keepFocusInDialog } from './keepFocusInDialog'
import { Button } from './ui/button'

/** 미확정 저장 안내를 먼저 읽고 관리자가 재전송을 선택할 때까지 기다린다. */
export function AdminSaveRetryDialog({
  state,
  onRetry,
}: {
  state: AdminSaveRetryState
  onRetry: () => void
}) {
  const titleId = useId()
  const descriptionId = useId()
  const dialog = useRef<HTMLDialogElement>(null)
  const title = useRef<HTMLHeadingElement>(null)
  const sending = state === 'sending'

  useLayoutEffect(() => {
    const element = dialog.current
    if (!element) return
    element.showModal()
    return () => element.close()
  }, [])

  useLayoutEffect(() => {
    title.current?.focus()
  }, [state])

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
        keepFocusInDialog(event)
      }}
    >
      <h2 id={titleId} ref={title} tabIndex={-1}>
        저장 결과를 확인하지 못했습니다
      </h2>
      <InfoNotice id={descriptionId}>
        이미 저장됐다면 기존 결과를 보여줍니다.
        <br />
        저장되지 않았다면 처음 입력한 내용으로 저장을 시도합니다.
      </InfoNotice>
      {state === 'failed' && <p role="status">아직 저장 결과를 확인하지 못했습니다.</p>}
      <div className="admin-save-conflict-actions">
        <Button type="button" disabled={sending} onClick={onRetry}>
          {sending ? '다시 보내는 중…' : '같은 요청 다시 보내기'}
        </Button>
      </div>
    </dialog>
  )
}
