import { AdminMutationFeedback } from '../components/AdminMutationFeedback'
import { Button } from '../components/ui/button'
import { Card } from '../components/ui/card'
import { Input, NoteInput } from '../components/ui/input'
import { useId, useState, type RefObject } from 'react'
import { DUPLICATE_MEMBER_REGISTRATION, type ManagedMember } from '../domain/memberManagement'
import { handledAdminMutationRejection } from '../hooks/useAdminMutation'
import { AdminAuthError } from '../services/adminAuth'
import { useMemberAdminMutation } from '../hooks/useMemberAdminMutation'
import { memberManagement } from '../services/memberManagement'
import { formatKoreanDateTime } from '../domain/dateTime'
import { AdminPortalActionDialog } from '../components/AdminPortalActionDialog'
import { InfoNotice } from '../components/InfoNotice'

export function MemberChangePanel({
  member,
  open,
  onClose,
  onReload,
  openerRef,
}: {
  member: ManagedMember
  open: boolean
  onClose: () => void
  onReload: () => void
  openerRef: RefObject<HTMLButtonElement | null>
}) {
  const [input, setInput] = useState({
    name: member.name,
    phone: member.phone,
    registeredDate: member.registeredDate,
    note: member.note,
    version: member.version,
  })
  const [duplicate, setDuplicate] = useState(false)
  const duplicateId = useId()
  const [withdrawalConfirmed, setWithdrawalConfirmed] = useState(false)
  const mutation = useMemberAdminMutation(member, false)
  if (member.withdrawnAt !== null)
    return (
      <Card asChild>
        <section className="panel">
          <h2>탈퇴 회원</h2>
          <p>
            탈퇴 시각: {formatKoreanDateTime(member.withdrawnAt)}. 회원 ID와 기존 이력은 보존됩니다.
          </p>
        </section>
      </Card>
    )
  function save(withdrawal: boolean) {
    if (withdrawal && !withdrawalConfirmed) return
    const payload = withdrawal ? { version: member.version } : { ...input }
    void mutation
      .submit(async (key, csrf, version, signal) => {
        setDuplicate(false)
        try {
          return await memberManagement.change(
            member.branchId,
            member.id,
            payload,
            withdrawal,
            key,
            csrf,
            version,
            signal,
          )
        } catch (error: unknown) {
          if (
            !signal.aborted &&
            error instanceof AdminAuthError &&
            error.status === 409 &&
            error.code === DUPLICATE_MEMBER_REGISTRATION.code
          ) {
            setDuplicate(true)
            return handledAdminMutationRejection
          }
          throw error
        }
      })
      .then((success) => {
        if (!success) return
        onClose()
        onReload()
      })
  }
  return (
    <AdminPortalActionDialog
      kind="dialog"
      open={open}
      openerRef={openerRef}
      title="회원 정보 수정"
      preservesDraft
      description={<span className="tw:sr-only">회원 정보 수정 및 탈퇴</span>}
      closeDisabled={mutation.locked || mutation.busy}
      busy={mutation.busy}
      onClose={onClose}
    >
      <section aria-label="회원 정보 수정">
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
              <Input
                disabled={mutation.locked}
                required
                maxLength={100}
                value={input.name}
                onChange={(event) => {
                  setDuplicate(false)
                  setInput({ ...input, name: event.target.value })
                }}
              />
            </label>
            <div>
              <label>
                전화번호
                <Input
                  disabled={mutation.locked}
                  required
                  type="tel"
                  maxLength={32}
                  value={input.phone}
                  aria-invalid={duplicate || undefined}
                  aria-describedby={duplicate ? duplicateId : undefined}
                  onChange={(event) => {
                    setDuplicate(false)
                    setInput({ ...input, phone: event.target.value })
                  }}
                />
              </label>
              {duplicate && (
                <p id={duplicateId} className="form-error" role="alert">
                  {DUPLICATE_MEMBER_REGISTRATION.message}
                </p>
              )}
            </div>
            <label className="form-field-wide">
              메모
              <NoteInput
                disabled={mutation.locked}
                maxLength={2000}
                value={input.note.replace(/\r\n?|\n/g, ' ')}
                onChange={(event) => setInput({ ...input, note: event.target.value })}
              />
            </label>
          </fieldset>
          <AdminMutationFeedback
            mutation={mutation}
            open={open}
            onRefresh={() => {
              onClose()
              onReload()
            }}
          />
          <div className="toolbar admin-action-footer">
            <Button
              size="lg"
              type="button"
              variant="outline"
              disabled={mutation.locked || mutation.busy}
              onClick={onClose}
            >
              취소
            </Button>
            <Button size="lg" type="submit" disabled={mutation.busy || mutation.refreshRequired}>
              {mutation.locked ? '같은 요청 다시 확인' : '저장'}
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
          <InfoNotice>
            탈퇴 후 새 출석 대상에서 제외하며 회원권·결제·출석·변경 이력은 삭제하지 않습니다.
          </InfoNotice>
          <label className="tw:text-sm">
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
              size="lg"
              type="button"
              variant="outline"
              disabled={
                !withdrawalConfirmed || mutation.busy || mutation.locked || mutation.refreshRequired
              }
              onClick={() => save(true)}
            >
              탈퇴 처리
            </Button>
          </div>
        </section>
      </section>
    </AdminPortalActionDialog>
  )
}
