import { Button, TextField, TextArea } from '@montage-ui/core'
import { useState } from 'react'
import type { ManagedMember } from '../domain/memberManagement'
import { useAdminMutation } from '../hooks/useAdminMutation'
import { memberManagement } from '../services/memberManagement'
import { formatKoreanDateTime } from '../domain/dateTime'
import { MemberDialogDescription } from '../components/shared'
import { AdminActionDialog } from '../components/AdminActionDialog'

export function MemberChangePanel({
  member,
  open,
  onClose,
  onReload,
}: {
  member: ManagedMember
  open: boolean
  onClose: () => void
  onReload: () => void
}) {
  const [input, setInput] = useState({
    name: member.name,
    phone: member.phone,
    registeredDate: member.registeredDate,
    note: member.note,
    version: member.version,
  })
  const [withdrawalConfirmed, setWithdrawalConfirmed] = useState(false)
  const mutation = useAdminMutation()
  if (member.withdrawnAt !== null)
    return (
      <section className="panel">
        <h2>탈퇴 회원</h2>
        <p>
          탈퇴 시각: {formatKoreanDateTime(member.withdrawnAt)}. 회원 ID와 기존 이력은 보존됩니다.
        </p>
      </section>
    )
  function save(withdrawal: boolean) {
    if (withdrawal && !withdrawalConfirmed) return
    const payload = withdrawal ? { version: member.version } : { ...input }
    void mutation
      .submit((key, csrf, version, signal) =>
        memberManagement.change(
          member.branchId,
          member.id,
          payload,
          withdrawal,
          key,
          csrf,
          version,
          signal,
        ),
      )
      .then((success) => {
        if (!success) return
        onClose()
        onReload()
      })
  }
  return (
    <AdminActionDialog
      open={open}
      title="회원 정보 수정"
      description={<MemberDialogDescription name={member.name} phone={member.phone} />}
      closeDisabled={mutation.locked}
      onClose={onClose}
    >
      <section className="montage-member-pilot" aria-label="회원 정보 수정">
        <form
          className="registration-form"
          onSubmit={(event) => {
            event.preventDefault()
            save(false)
          }}
        >
          <fieldset disabled={mutation.locked} className="registration-fields">
            <label>
              이름
              <TextField
                data-montage-input
                disabled={mutation.locked}
                size="large"
                required
                maxLength={100}
                value={input.name}
                onChange={(event) => setInput({ ...input, name: event.target.value })}
              />
            </label>
            <label>
              전화번호
              <TextField
                data-montage-input
                disabled={mutation.locked}
                size="large"
                required
                type="tel"
                maxLength={32}
                value={input.phone}
                onChange={(event) => setInput({ ...input, phone: event.target.value })}
              />
            </label>
            <label>
              등록일
              <TextField
                data-montage-input
                disabled={mutation.locked}
                size="large"
                required
                type="date"
                value={input.registeredDate}
                onChange={(event) => setInput({ ...input, registeredDate: event.target.value })}
              />
            </label>
            <label>
              메모
              <TextArea
                data-montage-input
                disabled={mutation.locked}
                size="large"
                minRows={3}
                maxLength={2000}
                value={input.note}
                onChange={(event) => setInput({ ...input, note: event.target.value })}
              />
            </label>
          </fieldset>
          {mutation.error && (
            <p className="form-error" role="alert">
              {mutation.error}
            </p>
          )}
          <div className="toolbar admin-action-footer">
            <Button
              className="montage-button"
              size="large"
              type="button"
              variant="outlined"
              color="assistive"
              disabled={mutation.locked}
              onClick={onClose}
            >
              취소
            </Button>
            <Button className="montage-button" size="large" type="submit" disabled={mutation.busy}>
              {mutation.locked ? '같은 요청 다시 확인' : '변경 저장'}
            </Button>
          </div>
          {mutation.locked && (
            <p className="helper-text">
              저장 여부를 확인할 때까지 입력을 변경하거나 창을 닫을 수 없습니다. 같은 요청으로 다시
              확인해주세요.
            </p>
          )}
        </form>
        <section className="form-subsection" aria-label="회원 탈퇴">
          <h3>회원 탈퇴</h3>
          <p className="helper-text">
            탈퇴 후 새 출석 대상에서 제외하며 회원권·결제·출석·변경 이력은 삭제하지 않습니다.
          </p>
          <label>
            <input
              type="checkbox"
              checked={withdrawalConfirmed}
              disabled={mutation.locked}
              onChange={(event) => setWithdrawalConfirmed(event.target.checked)}
            />
            탈퇴할 회원과 이력 보존을 확인했습니다
          </label>
          <div className="form-actions">
            <Button
              className="montage-button"
              size="large"
              type="button"
              variant="outlined"
              color="assistive"
              disabled={!withdrawalConfirmed || mutation.busy || mutation.locked}
              onClick={() => save(true)}
            >
              탈퇴 처리
            </Button>
          </div>
        </section>
      </section>
    </AdminActionDialog>
  )
}
