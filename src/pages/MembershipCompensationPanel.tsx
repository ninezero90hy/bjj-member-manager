import { AdminMutationFeedback } from '../components/AdminMutationFeedback'
import { Button } from '../components/ui/button'
import { Input } from '../components/ui/input'
import { Textarea } from '../components/ui/textarea'
import { useId, useState } from 'react'
import { AdminActionDialog } from '../components/AdminActionDialog'
import type { ManagedMember } from '../domain/memberManagement'
import type { MembershipChangeHistory } from '../domain/types'
import { formatKoreanDateTime } from '../domain/dateTime'
import { hasExhaustedMembershipSessions, planMembershipCompensation } from '../domain/membership'
import { useMemberAdminMutation } from '../hooks/useMemberAdminMutation'
import { saveMembershipCompensation } from '../services/membershipCompensation'
import { useMemberHistory } from './useMemberHistory'
import { InfoNotice } from '../components/InfoNotice'

const TITLE = '보상 일수 연장'
const VISIBLE_HISTORY_ROWS = 5
const HISTORY_HEADINGS = ['처리일', '보상 일수', '사유', '처리 관리자']

function CompensationHistory({
  history,
  onRetry,
}: {
  history: MembershipChangeHistory[] | 'loading' | 'error'
  onRetry: () => void
}) {
  const heading = useId()
  const rows = Array.isArray(history) ? history : []
  const scroll = rows.length > VISIBLE_HISTORY_ROWS
  return (
    <section className="membership-compensation-history" aria-labelledby={heading}>
      <h3 id={heading}>보상 내역</h3>
      {Array.isArray(history) && <p>전체 {rows.length}건</p>}
      {rows.length > 0 && <InfoNotice>같은 사유로 이미 보상했는지 확인해 주세요.</InfoNotice>}
      <div
        className="membership-compensation-history-scroll"
        data-scroll={scroll}
        tabIndex={scroll ? 0 : undefined}
        role={scroll ? 'region' : undefined}
        aria-labelledby={scroll ? heading : undefined}
      >
        <table>
          <thead>
            <tr>
              {HISTORY_HEADINGS.map((label) => (
                <th scope="col" key={label}>
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id}>
                <td>{formatKoreanDateTime(row.recordedAt ?? row.createdAt)}</td>
                <td>
                  {row.correction
                    ? `${row.correction.beforeAppliedDays}일 → ${row.correction.afterAppliedDays}일`
                    : `${row.daysDelta ?? 0}일`}
                </td>
                <td>
                  <div className="table-text">{row.reason.trim() || '—'}</div>
                </td>
                <td>{row.recordedBy ?? '—'}</td>
              </tr>
            ))}
            {rows.length === 0 && (
              <tr>
                <td colSpan={HISTORY_HEADINGS.length}>
                  {history === 'loading' && (
                    <span role="status">보상 내역을 불러오는 중입니다.</span>
                  )}
                  {history === 'error' && (
                    <span role="alert">보상 내역을 불러오지 못했습니다.</span>
                  )}
                  {Array.isArray(history) && '등록된 내역이 없습니다.'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {history === 'error' && (
        <Button type="button" variant="outline" onClick={onRetry}>
          보상 내역 다시 조회
        </Button>
      )}
    </section>
  )
}

export function MembershipCompensationPanel({
  member,
  onSaved,
  pauseRestriction,
}: {
  member: ManagedMember
  onSaved: () => void
  pauseRestriction?: string
}) {
  const [open, setOpen] = useState(false)
  const [revision, setRevision] = useState(0)
  const [input, setInput] = useState({ days: '1', reason: '', confirmed: false })
  const mutation = useMemberAdminMutation(member, true, true)
  const history = useMemberHistory(member.branchId, member.id, revision, open)
  const daysId = useId()
  const daysErrorId = useId()
  const period = member.membership
  const periodVersion = member.currentPeriodVersion
  if (!period || !periodVersion || hasExhaustedMembershipSessions(period)) return null

  function compensationPlan() {
    if (!period || !/^\d+$/.test(input.days)) return undefined
    try {
      return planMembershipCompensation(period, Number(input.days))
    } catch {
      return undefined
    }
  }
  function daysIssue() {
    if (input.days && !/^\d+$/.test(input.days)) return '숫자만 입력해 주세요.'
    if (Number(input.days) < 1) return '1일 이상 입력해 주세요.'
    if (!plan) return '보상 후 마지막 이용일이 지원 날짜 범위를 벗어납니다.'
    return undefined
  }
  const plan = compensationPlan()
  const issue = daysIssue()
  const valid =
    plan &&
    !pauseRestriction &&
    history?.status === 'ready' &&
    input.confirmed &&
    input.reason.trim()
  const compensationHistory =
    history?.status === 'ready'
      ? history.history.changes.filter(
          (row) =>
            row.periodId === period.id &&
            (row.kind === 'compensation' || row.kind === 'compensation_correction'),
        )
      : (history?.status ?? 'loading')

  function finishSave() {
    setOpen(false)
    onSaved()
  }

  return (
    <>
      <Button
        size="lg"
        variant="outline"
        disabled={!!pauseRestriction}
        onClick={() => {
          setInput({ ...input, confirmed: false })
          setRevision((value) => value + 1)
          setOpen(true)
        }}
      >
        {TITLE}
      </Button>
      <AdminActionDialog
        open={open}
        title={TITLE}
        closeDisabled={mutation.locked || mutation.busy}
        onClose={() => setOpen(false)}
      >
        <section aria-label={TITLE}>
          <dl className="detail-list admin-dialog-details">
            <div>
              <dt>시작일</dt>
              <dd>{period.startDate}</dd>
            </div>
            <div>
              <dt>현재 마지막 이용일</dt>
              <dd>{period.endDate}</dd>
            </div>
          </dl>
          <CompensationHistory
            history={compensationHistory}
            onRetry={() => {
              setInput({ ...input, confirmed: false })
              setRevision((value) => value + 1)
            }}
          />
          <form
            className="registration-form"
            onSubmit={(event) => {
              event.preventDefault()
              if (!mutation.locked && (!valid || !plan)) return
              const save = mutation.locked
                ? mutation.submit()
                : mutation.submit((key, csrf, version, signal) =>
                    saveMembershipCompensation(
                      member.branchId,
                      member.id,
                      {
                        memberVersion: member.version,
                        periodId: period.id,
                        periodVersion,
                        days: Number(input.days),
                        reason: input.reason,
                      },
                      key,
                      csrf,
                      version,
                      signal,
                    ),
                  )
              void save.then((saved) => {
                if (saved) finishSave()
              })
            }}
          >
            <fieldset className="registration-fields" disabled={mutation.locked}>
              <div className="form-input-field">
                <label htmlFor={daysId}>보상 일수</label>
                <Input
                  id={daysId}
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]+"
                  required
                  value={input.days}
                  aria-invalid={!!issue}
                  aria-describedby={issue ? daysErrorId : undefined}
                  onChange={(event) =>
                    setInput({ ...input, days: event.target.value, confirmed: false })
                  }
                />
                {issue && (
                  <span className="form-error" id={daysErrorId}>
                    {issue}
                  </span>
                )}
              </div>
              <label>
                보상 사유
                <Textarea
                  required
                  maxLength={2000}
                  value={input.reason}
                  onChange={(event) =>
                    setInput({ ...input, reason: event.target.value, confirmed: false })
                  }
                />
              </label>
              {plan && (
                <dl className="detail-list admin-dialog-details membership-action-result">
                  <div>
                    <dt>보상 후 마지막 이용일</dt>
                    <dd>{plan.endDate}</dd>
                  </div>
                </dl>
              )}
              {pauseRestriction && (
                <p className="form-error" role="alert">
                  {pauseRestriction}
                </p>
              )}
              <label>
                <input
                  type="checkbox"
                  required
                  disabled={history?.status !== 'ready'}
                  checked={input.confirmed}
                  onChange={(event) => setInput({ ...input, confirmed: event.target.checked })}
                />
                보상 내역과 변경 후 날짜를 확인했습니다.
              </label>
            </fieldset>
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
                {mutation.locked ? '저장 결과 확인' : '저장'}
              </Button>
            </div>
          </form>
        </section>
      </AdminActionDialog>
    </>
  )
}
