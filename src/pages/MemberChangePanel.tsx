import { useMemberPhoneField } from '../hooks/useMemberPhoneField'
import { MemberPhoneField } from '../components/MemberPhoneField'
import { INVALID_MEMBER_PHONE } from '../domain/phone'
import { AdminMutationFeedback } from '../components/AdminMutationFeedback'
import { Button } from '../components/ui/button'
import { Card } from '../components/ui/card'
import { Input, NoteInput } from '../components/ui/input'
import { useState, type RefObject } from 'react'
import { DUPLICATE_MEMBER_REGISTRATION, type ManagedMember } from '../domain/memberManagement'
import { handledAdminMutationRejection } from '../hooks/useAdminMutation'
import { AdminAuthError } from '../services/adminAuth'
import { useMemberAdminMutation } from '../hooks/useMemberAdminMutation'
import { memberManagement } from '../services/memberManagement'
import { formatKoreanDateTime } from '../domain/dateTime'
import { AdminPortalActionDialog } from '../components/AdminPortalActionDialog'
import { InfoNotice } from '../components/InfoNotice'

function withdrawalRestriction(member: ManagedMember) {
  if (member.reservation?.type === 'membership')
    return '탈퇴하려면 예약 회원권을 먼저 환불해주세요.'
  if (member.reservation?.type === 'pause')
    return '탈퇴하려면 예약한 휴회를 취소하거나 회원권을 환불해 주세요.'
  if (member.status === 'paused')
    return '휴회 종료 후 탈퇴할 수 있습니다. 지금 탈퇴하려면 휴회 조기 복귀나 회원권 환불을 먼저 처리해 주세요.'
  return null
}

export function MemberChangePanel({
  member,
  onClose,
  onReload,
  openerRef,
}: {
  member: ManagedMember
  onClose: () => void
  onReload: () => void
  openerRef: RefObject<HTMLButtonElement | null>
}) {
  const [input, setInput] = useState({
    name: member.name,
    registeredDate: member.registeredDate,
    note: member.note,
    version: member.version,
  })
  const phone = useMemberPhoneField(member.phone)
  const [phoneError, setPhoneError] = useState<string>()
  const [withdrawalConfirmed, setWithdrawalConfirmed] = useState(false)
  const mutation = useMemberAdminMutation(member, false)
  const restriction = withdrawalRestriction(member)
  const withdrawalBlocked = restriction !== null
  if (member.withdrawnAt !== null)
    return (
      <Card asChild>
        <section className="panel">
          <h2>탈퇴 회원</h2>
          <p>탈퇴 시각: {formatKoreanDateTime(member.withdrawnAt)}.</p>
          <InfoNotice>회원 ID와 기존 이력은 보존됩니다.</InfoNotice>
        </section>
      </Card>
    )
  function closeDialog() {
    onClose()
    if (mutation.refreshRequired) onReload()
  }
  function finishSave() {
    onClose()
    onReload()
  }

  function save(withdrawal: boolean) {
    if (mutation.locked) return
    if (withdrawal && (!withdrawalConfirmed || withdrawalBlocked)) return
    const number = withdrawal ? undefined : phone.validate()
    if (!withdrawal && number === undefined) return
    const payload = withdrawal ? { version: member.version } : { ...input, phone: number }

    void mutation
      .submit(async (key, csrf, version, signal) => {
        setPhoneError(undefined)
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
            setPhoneError(DUPLICATE_MEMBER_REGISTRATION.message)
            return handledAdminMutationRejection
          }
          if (
            !signal.aborted &&
            error instanceof AdminAuthError &&
            error.code === INVALID_MEMBER_PHONE.code
          ) {
            setPhoneError(INVALID_MEMBER_PHONE.message)
            return handledAdminMutationRejection
          }
          throw error
        }
      })
      .then((success) => {
        if (success) finishSave()
      })
  }
  return (
    <AdminPortalActionDialog
      kind="dialog"
      open
      openerRef={openerRef}
      title="회원 정보 수정"
      description={<span className="tw:sr-only">회원 정보 수정 및 탈퇴</span>}
      closeDisabled={mutation.locked || mutation.busy}
      saveUnconfirmed={mutation.saveUnconfirmed}
      busy={mutation.busy}
      onClose={closeDialog}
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
                  setPhoneError(undefined)
                  setInput({ ...input, name: event.target.value })
                }}
              />
            </label>
            <MemberPhoneField
              field={phone}
              onEdit={() => setPhoneError(undefined)}
              serverError={phoneError}
            />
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
            onRetrySaved={finishSave}
            open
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
              onClick={closeDialog}
            >
              취소
            </Button>
            <Button size="lg" type="submit" disabled={mutation.locked || mutation.refreshRequired}>
              저장
            </Button>
          </div>
        </form>
        <section className="form-subsection" aria-label="회원 탈퇴" data-maintenance-edit-scope>
          <h3>회원 탈퇴</h3>
          <InfoNotice>
            {restriction ??
              '탈퇴 후 새 출석 대상에서 제외하며 회원권·결제·출석·변경 이력은 삭제하지 않습니다.'}
          </InfoNotice>
          <label className="tw:text-sm">
            <input
              type="checkbox"
              checked={withdrawalConfirmed}
              disabled={mutation.locked || withdrawalBlocked}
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
                withdrawalBlocked ||
                !withdrawalConfirmed ||
                mutation.busy ||
                mutation.locked ||
                mutation.refreshRequired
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
