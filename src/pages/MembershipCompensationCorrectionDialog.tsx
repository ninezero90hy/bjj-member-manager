import { useId, useState } from 'react'
import { AdminActionDialog } from '../components/AdminActionDialog'
import { AdminMutationFeedback } from '../components/AdminMutationFeedback'
import { SelectControl } from '../components/SelectControl'
import { Button } from '../components/ui/button'
import { Textarea } from '../components/ui/textarea'
import { formatKoreanDateTime } from '../domain/dateTime'
import type { ManagedMember } from '../domain/memberManagement'
import { addDays } from '../domain/membership'
import type { MemberHistory, MembershipChangeHistory } from '../domain/types'
import { useMemberAdminMutation } from '../hooks/useMemberAdminMutation'
import { handledAdminMutationRejection } from '../hooks/useAdminMutation'
import { MembershipDateRejection } from '../services/membershipDateRejection'
import { saveMembershipCompensationCorrection } from '../services/membershipCompensation'

const TITLE = '보상 일수 정정'
const DAYS_PER_PAGE = 100

function AppliedDaysField({
  originalDays,
  days,
  onChange,
  issueId,
}: {
  originalDays: number
  days: number
  onChange: (days: number) => void
  issueId?: string
}) {
  const [firstDay, setFirstDay] = useState(Math.floor(days / DAYS_PER_PAGE) * DAYS_PER_PAGE)
  const count = Math.min(DAYS_PER_PAGE, originalDays - firstDay + 1)
  const choices = Array.from({ length: count }, (_, index) => firstDay + index)
  if (!choices.includes(days)) choices.unshift(days)
  return (
    <div>
      <label>
        최종 적용할 보상 일수
        <SelectControl
          value={days}
          aria-invalid={!!issueId}
          aria-describedby={issueId}
          onChange={(event) => onChange(Number(event.target.value))}
        >
          {choices.map((choice) => (
            <option key={choice} value={choice}>
              {choice}일
            </option>
          ))}
        </SelectControl>
      </label>
      {originalDays >= DAYS_PER_PAGE && (
        <div className="toolbar">
          <Button
            type="button"
            variant="outline"
            disabled={firstDay === 0}
            onClick={() => setFirstDay(firstDay - DAYS_PER_PAGE)}
          >
            이전 일수
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={firstDay + DAYS_PER_PAGE > originalDays}
            onClick={() => setFirstDay(firstDay + DAYS_PER_PAGE)}
          >
            다음 일수
          </Button>
        </div>
      )}
    </div>
  )
}

export function MembershipCompensationCorrectionDialog({
  member,
  today,
  original,
  candidate,
  onSaved,
}: {
  member: ManagedMember
  today: string
  original: MembershipChangeHistory
  candidate: NonNullable<MemberHistory['correctionCandidate']>
  onSaved: () => void
}) {
  const [open, setOpen] = useState(false)
  const [days, setDays] = useState(candidate.appliedDays)
  const [reason, setReason] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const issueId = useId()
  const [serverIssue, setServerIssue] = useState('')
  const mutation = useMemberAdminMutation(member, true, true)
  const period = member.membership
  const periodVersion = member.currentPeriodVersion
  if (!period || !periodVersion) return null

  function finalDate() {
    if (!period) return undefined
    try {
      return addDays(period.endDate, days - candidate.appliedDays)
    } catch {
      return undefined
    }
  }
  const endDate = finalDate()
  function dateIssue() {
    if (!period || !endDate) return '정정 후 마지막 이용일이 지원 날짜 범위를 벗어납니다.'
    if (endDate < today) return '정정 후 마지막 이용일을 오늘보다 이르게 변경할 수 없습니다.'
    if (endDate < period.startDate) return '정정 후 마지막 이용일이 시작일보다 이를 수 없습니다.'
    return undefined
  }
  const issue = dateIssue()
  const valid =
    !issue && !serverIssue && days !== candidate.appliedDays && reason.trim() && confirmed

  function openCorrection() {
    setDays(candidate.appliedDays)
    setReason('')
    setConfirmed(false)
    setServerIssue('')
    setOpen(true)
  }

  function finishSave() {
    setOpen(false)
    onSaved()
  }

  return (
    <>
      <Button size="sm" type="button" variant="outline" onClick={openCorrection}>
        정정
      </Button>
      <AdminActionDialog
        open={open}
        title={TITLE}
        closeDisabled={mutation.locked || mutation.busy}
        onClose={() => setOpen(false)}
      >
        <form
          className="registration-form"
          aria-label={TITLE}
          onSubmit={(event) => {
            event.preventDefault()
            if (!mutation.locked && !valid) return
            const save = mutation.locked
              ? mutation.submit()
              : mutation.submit((key, csrf, version, signal) =>
                  saveMembershipCompensationCorrection(
                    member.branchId,
                    member.id,
                    {
                      memberVersion: member.version,
                      periodId: period.id,
                      periodVersion,
                      originalChangeId: original.id,
                      days,
                      reason,
                    },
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
            void save.then((saved) => {
              if (saved) finishSave()
            })
          }}
        >
          <fieldset className="registration-fields" disabled={mutation.locked}>
            <dl className="detail-list admin-dialog-details">
              <div>
                <dt>원래 보상 처리일</dt>
                <dd>{formatKoreanDateTime(original.recordedAt ?? original.createdAt)}</dd>
              </div>
              <div>
                <dt>원래 보상 일수</dt>
                <dd>{candidate.originalDays}일</dd>
              </div>
              <div>
                <dt>원래 보상 사유</dt>
                <dd>{original.reason.trim() || '—'}</dd>
              </div>
            </dl>
            {open && (
              <AppliedDaysField
                originalDays={candidate.originalDays}
                issueId={issue ? issueId : undefined}
                days={days}
                onChange={(value) => {
                  setDays(value)
                  setServerIssue('')
                  setConfirmed(false)
                }}
              />
            )}
            <label>
              정정 사유
              <Textarea
                required
                maxLength={2000}
                value={reason}
                onChange={(event) => {
                  setReason(event.target.value)
                  setConfirmed(false)
                }}
              />
            </label>
            <dl className="detail-list admin-dialog-details membership-action-result">
              <div>
                <dt>정정 전 보상 일수</dt>
                <dd>{candidate.appliedDays}일</dd>
              </div>
              <div>
                <dt>정정 후 보상 일수</dt>
                <dd>{days}일</dd>
              </div>
              <div>
                <dt>정정 전 마지막 이용일</dt>
                <dd>{period.endDate}</dd>
              </div>
              <div>
                <dt>정정 후 마지막 이용일</dt>
                <dd>{endDate ?? '—'}</dd>
              </div>
            </dl>
            {issue && (
              <p className="form-error" id={issueId} role="status">
                {issue}
              </p>
            )}
            <label>
              <input
                type="checkbox"
                required
                checked={confirmed}
                onChange={(event) => setConfirmed(event.target.checked)}
              />
              보상 일수와 마지막 이용일의 변경 전후를 확인했습니다.
            </label>
          </fieldset>
          {serverIssue && (
            <p className="form-error" role="alert">
              {serverIssue}
            </p>
          )}
          <AdminMutationFeedback mutation={mutation} open={open} onRefresh={finishSave} />
          <div className="toolbar admin-action-footer">
            <Button
              size="lg"
              type="button"
              variant="outline"
              disabled={mutation.locked || mutation.busy}
              onClick={() => setOpen(false)}
            >
              취소
            </Button>
            <Button
              size="lg"
              type="submit"
              disabled={mutation.busy || mutation.refreshRequired || (!mutation.locked && !valid)}
            >
              {mutation.locked ? '저장 결과 확인' : '정정 저장'}
            </Button>
          </div>
        </form>
      </AdminActionDialog>
    </>
  )
}
