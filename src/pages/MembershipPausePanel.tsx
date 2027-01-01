import { AdminMutationFeedback } from '../components/AdminMutationFeedback'
import { Button } from '../components/ui/button'
import { Input, NoteInput } from '../components/ui/input'
import { useId, useState } from 'react'
import { AdminActionDialog } from '../components/AdminActionDialog'
import type { ManagedMember } from '../domain/memberManagement'
import { InfoNotice } from '../components/InfoNotice'
import { addDays, evaluatePauseRequest } from '../domain/membership'
import { useMemberAdminMutation } from '../hooks/useMemberAdminMutation'
import { handledAdminMutationRejection } from '../hooks/useAdminMutation'
import { MembershipDateRejection } from '../services/membershipDateRejection'
import { saveMembershipPause } from '../services/membershipPause'
export function MembershipPausePanel({
  member,
  onSaved,
  today,
}: {
  member: ManagedMember
  today: string
  onSaved: () => void
}) {
  const [opened, setOpened] = useState(false)
  const [input, setInput] = useState({
    startDate: today,
    endDate: today,
    reason: '',
    confirmed: false,
  })
  const [serverIssue, setServerIssue] = useState('')
  const dateIssueId = useId()
  const mutation = useMemberAdminMutation(member, true, true)
  function closeDialog() {
    mutation.resetSettled()
    setInput({ startDate: today, endDate: today, reason: '', confirmed: false })
    setServerIssue('')
    setOpened(false)
  }
  function dismissDialog() {
    closeDialog()
    if (mutation.refreshRequired) onSaved()
  }
  function finishSave() {
    closeDialog()
    onSaved()
  }
  const current = member.membership?.schedules?.find(
    (schedule) => schedule.startDate <= today && today <= schedule.endDate,
  )
  const currentEndDate = current?.endDate ?? member.membership?.endDate
  const upcoming =
    member.membership?.schedules?.filter((schedule) => schedule.startDate > today) ?? []
  function pausePlan() {
    if (!member.membership) return undefined
    try {
      return evaluatePauseRequest(
        current
          ? { ...member.membership, startDate: current.startDate, endDate: current.endDate }
          : member.membership,
        { startDate: input.startDate, endDate: input.endDate },
        today,
      )
    } catch {
      return undefined
    }
  }
  const plan = pausePlan()
  function shiftedUpcoming() {
    if (!plan?.allowed) return []
    const days = plan.grantedDays
    try {
      return upcoming.map((schedule) => ({
        original: schedule,
        startDate: addDays(schedule.startDate, days),
        endDate: addDays(schedule.endDate, days),
      }))
    } catch {
      return null
    }
  }
  const shifted = shiftedUpcoming()
  function pauseIssue() {
    if (!plan) return '휴회 시작일·종료일을 확인해주세요.'
    if (shifted === null) return '다음 회원권을 옮길 수 있는 날짜 범위를 벗어납니다.'
    if (plan.allowed) return undefined
    if (plan.reason === 'overlapping_pause') return '기존 휴회와 겹치지 않는 날짜를 선택해주세요.'
    if (plan.reason === 'past_start') return '오늘부터 휴회 시작일을 선택해 주세요.'
    if (plan.reason === 'outside_period')
      return '현재 회원권 이용기간 안에서 휴회 시작일과 종료일을 선택해 주세요.'
    if (plan.reason === 'refunded')
      return '환불로 이용 중지된 회원권에는 휴회를 등록할 수 없습니다.'
    if (plan.reason === 'not_started') return '회원권 이용 시작 후 휴회를 등록할 수 있습니다.'
    if (plan.reason === 'expired') return '만료된 회원권에는 휴회를 등록할 수 없습니다.'
    return '현재 회원권을 확인해주세요.'
  }
  const issue = pauseIssue()
  const hasOpenPause = member.membership?.pauses.some((pause) => pause.endDate >= today) ?? false
  if (
    member.withdrawnAt !== null ||
    !member.membership ||
    member.currentPeriodVersion === undefined ||
    member.currentPeriodVersion === null
  )
    return null
  return (
    <>
      <Button
        size="lg"
        variant="outline"
        disabled={hasOpenPause || member.membership.startDate > today}
        onClick={() => setOpened(true)}
      >
        휴회 등록
      </Button>
      {!hasOpenPause && member.membership.startDate > today && (
        <InfoNotice>
          회원권 이용 시작일({member.membership.startDate})부터 휴회를 등록할 수 있습니다.
        </InfoNotice>
      )}
      <AdminActionDialog
        open={opened}
        title="휴회 등록"
        closeDisabled={mutation.locked || mutation.busy}
        saveUnconfirmed={mutation.saveUnconfirmed}
        onClose={dismissDialog}
      >
        <section aria-label="휴회 등록">
          <dl className="detail-list admin-dialog-details">
            <div>
              <dt>현재 이용기간</dt>
              <dd>
                {current?.startDate ?? member.membership.startDate} ~ {currentEndDate}
              </dd>
            </div>
          </dl>
          <form
            className="registration-form"
            onSubmit={(event) => {
              event.preventDefault()
              if (mutation.locked) return
              if (
                !plan?.allowed ||
                !!serverIssue ||
                !!issue ||
                !input.confirmed ||
                !member.membership ||
                member.currentPeriodVersion === undefined ||
                member.currentPeriodVersion === null
              )
                return
              const pause = {
                memberVersion: member.version,
                periodId: member.membership.id,
                periodVersion: member.currentPeriodVersion,
                startDate: input.startDate,
                endDate: input.endDate,
                expectedToday: today,
                reason: input.reason,
              }
              void mutation
                .submit((key, csrf, version, signal) =>
                  saveMembershipPause(
                    member.branchId,
                    member.id,
                    pause,
                    key,
                    csrf,
                    version,
                    signal,
                  ).catch((error: unknown) => {
                    if (!(error instanceof MembershipDateRejection)) throw error
                    if (!signal.aborted) setServerIssue(error.message)
                    return handledAdminMutationRejection
                  }),
                )
                .then((saved) => {
                  if (saved) finishSave()
                })
            }}
          >
            <fieldset className="registration-fields" disabled={mutation.locked}>
              {shifted?.map(({ original, startDate, endDate }) => (
                <InfoNotice key={original.id}>
                  {original.productName ?? '다음 회원권'} · {original.startDate} ~{' '}
                  {original.endDate}
                  {' → '}
                  {startDate} ~ {endDate}
                </InfoNotice>
              ))}

              <label>
                휴회 시작일
                <Input
                  type="date"
                  required
                  min={today}
                  max={currentEndDate}
                  value={input.startDate}
                  aria-invalid={!!(serverIssue || issue)}
                  aria-describedby={serverIssue || issue ? dateIssueId : undefined}
                  onChange={(event) => {
                    setServerIssue('')
                    setInput({ ...input, startDate: event.target.value, confirmed: false })
                  }}
                />
              </label>
              <label>
                휴회 종료일
                <Input
                  type="date"
                  required
                  min={input.startDate || today}
                  max={currentEndDate}
                  value={input.endDate}
                  aria-invalid={!!(serverIssue || issue)}
                  aria-describedby={serverIssue || issue ? dateIssueId : undefined}
                  onChange={(event) => {
                    setServerIssue('')
                    setInput({ ...input, endDate: event.target.value, confirmed: false })
                  }}
                />
              </label>
              {member.membership.terms?.type === 'sessions' && (
                <InfoNotice>
                  휴회 시작 전에 남은 횟수를 모두 사용하면 휴회 예약이 자동 취소됩니다.
                </InfoNotice>
              )}
              {(serverIssue || issue) && (
                <p id={dateIssueId} role="status" className="form-error">
                  {serverIssue || issue}
                </p>
              )}
              {plan?.allowed && !serverIssue && (
                <dl className="detail-list admin-dialog-details membership-action-result">
                  <div>
                    <dt>휴회 일수</dt>
                    <dd>{plan.grantedDays}일</dd>
                  </div>
                  <div>
                    <dt>변경 후 마지막 이용일</dt>
                    <dd>{plan.afterEndDate}</dd>
                  </div>
                </dl>
              )}
              <label className="form-field-wide">
                휴회 사유(선택)
                <NoteInput
                  maxLength={2000}
                  value={input.reason}
                  onChange={(event) =>
                    setInput({ ...input, reason: event.target.value, confirmed: false })
                  }
                />
              </label>
              <InfoNotice>
                휴회 양끝 날짜를 포함한 일수만큼 연장되며, 휴회 중에는 이용할 수 없습니다. 환불 이용
                중지는 휴회로 해제할 수 없습니다.
              </InfoNotice>
              <label>
                <input
                  type="checkbox"
                  required
                  checked={input.confirmed}
                  onChange={(event) => setInput({ ...input, confirmed: event.target.checked })}
                />
                휴회 전체 일수·변경 전후 날짜를 확인했습니다
              </label>
            </fieldset>
            <AdminMutationFeedback
              mutation={mutation}
              onRetrySaved={finishSave}
              open={opened}
              onRefresh={() => {
                closeDialog()
                onSaved()
              }}
            />
            <div className="toolbar admin-action-footer">
              <Button
                size="lg"
                type="button"
                variant="outline"
                disabled={mutation.locked || mutation.busy}
                onClick={dismissDialog}
              >
                취소
              </Button>
              <Button
                size="lg"
                variant="default"
                type="submit"
                disabled={
                  mutation.busy ||
                  mutation.refreshRequired ||
                  mutation.locked ||
                  !plan?.allowed ||
                  !!issue ||
                  !!serverIssue ||
                  !input.confirmed
                }
              >
                저장
              </Button>
            </div>
          </form>
        </section>
      </AdminActionDialog>
    </>
  )
}
