import { AdminMutationFeedback } from '../components/AdminMutationFeedback'
import { Button } from '../components/ui/button'
import { Input } from '../components/ui/input'
import { Textarea } from '../components/ui/textarea'
import { useId, useState } from 'react'
import { AdminActionDialog } from '../components/AdminActionDialog'
import type { ManagedMember } from '../domain/memberManagement'
import { MemberDialogDescription } from '../components/shared'
import { hasExhaustedMembershipSessions } from '../domain/membership'
import { useMemberAdminMutation } from '../hooks/useMemberAdminMutation'
import { saveMembershipAdjustment } from '../services/membershipPurchase'
export function MembershipAdjustmentPanel({
  member,
  today,
  onSaved,
}: {
  member: ManagedMember
  today: string
  onSaved: () => void
}) {
  const [opened, setOpened] = useState(false)
  const [input, setInput] = useState({
    startDate: member.membership?.startDate ?? '',
    endDate: member.membership?.endDate ?? '',
    reason: '',
    confirmed: false,
  })
  const mutation = useMemberAdminMutation(member, true, true)
  const endDateId = useId()
  const pauseErrorId = useId()
  const pauseDateConflict = member.membership?.pauses.find(
    (pause) =>
      pause.startDate > today && pause.startDate <= input.endDate && input.endDate <= pause.endDate,
  )
  function finishSave() {
    setOpened(false)
    onSaved()
  }
  if (
    !member.membership ||
    member.currentPeriodVersion === null ||
    member.currentPeriodVersion === undefined ||
    hasExhaustedMembershipSessions(member.membership)
  )
    return null
  return (
    <>
      <Button size="lg" variant="outline" onClick={() => setOpened(true)}>
        이용기간 직접 조정
      </Button>
      <AdminActionDialog
        open={opened}
        title="이용기간 직접 조정"
        description={<MemberDialogDescription name={member.name} phone={member.phone} />}
        closeDisabled={mutation.locked || mutation.busy}
        onClose={() => setOpened(false)}
      >
        <section aria-label="이용기간 직접 조정">
          <div className="membership-action-current">
            <strong>현재 이용기간</strong>
            <p>
              {member.membership.startDate} ~ {member.membership.endDate}
            </p>
          </div>
          <p className="membership-action-notice">
            날짜를 바꿔도 환불 이용 중지는 해제되지 않습니다.
          </p>
          <form
            className="registration-form"
            onSubmit={(event) => {
              event.preventDefault()
              if (mutation.locked) {
                void mutation.submit().then((saved) => {
                  if (saved) finishSave()
                })
                return
              }
              if (
                !input.confirmed ||
                pauseDateConflict ||
                !member.membership ||
                member.currentPeriodVersion === null ||
                member.currentPeriodVersion === undefined
              )
                return
              const adjustment = {
                startDate: input.startDate,
                endDate: input.endDate,
                reason: input.reason,
                memberVersion: member.version,
                periodId: member.membership.id,
                periodVersion: member.currentPeriodVersion,
              }
              void mutation
                .submit((key, csrf, version, signal) =>
                  saveMembershipAdjustment(
                    member.branchId,
                    member.id,
                    adjustment,
                    key,
                    csrf,
                    version,
                    signal,
                  ),
                )
                .then((saved) => {
                  if (saved) finishSave()
                })
            }}
          >
            <fieldset className="registration-fields" disabled={mutation.locked}>
              <label>
                변경 시작일
                <Input
                  type="date"
                  required
                  value={input.startDate}
                  readOnly={member.membership.terms?.type === 'sessions'}
                  onChange={(event) =>
                    setInput({ ...input, startDate: event.target.value, confirmed: false })
                  }
                />
              </label>
              <div>
                <label htmlFor={endDateId}>변경 마지막 이용일</label>
                <Input
                  id={endDateId}
                  type="date"
                  required
                  aria-invalid={!!pauseDateConflict}
                  aria-describedby={pauseDateConflict ? pauseErrorId : undefined}
                  value={input.endDate}
                  onChange={(event) =>
                    setInput({ ...input, endDate: event.target.value, confirmed: false })
                  }
                />
                {pauseDateConflict && (
                  <span id={pauseErrorId} className="form-error">
                    마지막 이용일이 예약된 휴회({pauseDateConflict.startDate} ~{' '}
                    {pauseDateConflict.endDate})와 겹쳐요. 다른 날짜를 선택해 주세요.
                  </span>
                )}
              </div>
              <label>
                기간 조정 사유
                <Textarea
                  required
                  maxLength={2000}
                  value={input.reason}
                  onChange={(event) => setInput({ ...input, reason: event.target.value })}
                />
              </label>
              <p className="membership-action-result">
                변경 후 기간: {input.startDate} ~ {input.endDate}
              </p>
              <label>
                <input
                  type="checkbox"
                  required
                  checked={input.confirmed}
                  onChange={(event) => setInput({ ...input, confirmed: event.target.checked })}
                />
                변경 전후 날짜와 사유를 확인했습니다
              </label>
            </fieldset>
            <AdminMutationFeedback
              mutation={mutation}
              open={opened}
              onRefresh={() => {
                setOpened(false)
                onSaved()
              }}
            />
            <div className="toolbar admin-action-footer">
              <Button
                size="lg"
                type="button"
                variant="outline"
                disabled={mutation.locked || mutation.busy}
                onClick={() => setOpened(false)}
              >
                취소
              </Button>
              <Button
                size="lg"
                type="submit"
                variant="default"
                disabled={
                  mutation.busy ||
                  mutation.refreshRequired ||
                  (!mutation.locked && !!pauseDateConflict) ||
                  (!mutation.locked && !input.confirmed)
                }
              >
                {mutation.locked ? '저장 결과 확인' : '저장'}
              </Button>
            </div>
          </form>
        </section>
      </AdminActionDialog>
    </>
  )
}
