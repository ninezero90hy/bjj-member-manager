import { useId, useLayoutEffect, useRef } from 'react'
import { InfoNotice } from './InfoNotice'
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

  const needsLatest = conflict === 'changed' || conflict === 'schedule-rejected'
  const messages: Partial<Record<AdminSaveConflict, string>> = {
    'schedule-rejected': '최신 회원권 일정을 확인한 뒤 다시 저장해 주세요.',
    paused: '회원권이 휴회 중이어서 변경할 수 없어요. 휴회 이력에서 처리 내용을 확인해 주세요.',
    'purchase-paused':
      '회원권이 휴회 중이어서 추가 구매할 수 없어요. 휴회 이력에서 처리 내용을 확인해 주세요.',
    expired: '이용이 종료된 회원권은 변경할 수 없어요.',
    'expired-sessions': '이용이 종료된 회원권은 남은 횟수를 변경할 수 없어요.',
    refunded: '이미 환불 처리된 회원권이에요. 환불 이력에서 처리 내용을 확인해 주세요.',
    withdrawn: '탈퇴한 회원은 변경할 수 없어요.',
  }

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
      <InfoNotice id={descriptionId}>
        {conflict === 'reload-failed' && ADMIN_LATEST_LOOKUP_FAILURE}
        {messages[conflict]}
        {conflict === 'changed' &&
          '다른 화면에서 먼저 저장한 내용이 있으니 최신 내용을 확인한 뒤 다시 저장해 주세요.'}
      </InfoNotice>
      <div className="admin-save-conflict-actions">
        <Button type="button" ref={confirm} onClick={onConfirm}>
          {needsLatest ? '최신 정보 확인' : '확인'}
        </Button>
      </div>
    </dialog>
  )
}
