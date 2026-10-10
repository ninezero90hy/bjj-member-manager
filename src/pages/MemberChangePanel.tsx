import { useState } from 'react'
import type { ManagedMember } from '../domain/memberManagement'
import { useAdminMutation } from '../hooks/useAdminMutation'
import { memberManagement } from '../services/memberManagement'
import { formatKoreanDateTime } from '../domain/dateTime'

export function MemberChangePanel({
  member,
  onReload,
}: {
  member: ManagedMember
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
        if (success) onReload()
      })
  }
  return (
    <section className="panel" aria-label="회원 정보 수정">
      <h2>회원 정보 수정</h2>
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
            <input
              required
              maxLength={100}
              value={input.name}
              onChange={(event) => setInput({ ...input, name: event.target.value })}
            />
          </label>
          <label>
            전화번호
            <input
              required
              type="tel"
              maxLength={32}
              value={input.phone}
              onChange={(event) => setInput({ ...input, phone: event.target.value })}
            />
          </label>
          <label>
            등록일
            <input
              required
              type="date"
              value={input.registeredDate}
              onChange={(event) => setInput({ ...input, registeredDate: event.target.value })}
            />
          </label>
          <label>
            메모
            <textarea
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
        <div className="toolbar">
          <button type="submit" className="button button-primary" disabled={mutation.busy}>
            {mutation.locked ? '같은 요청 다시 확인' : '변경 저장'}
          </button>
        </div>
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
          <button
            type="button"
            className="button button-outline"
            disabled={!withdrawalConfirmed || mutation.busy || mutation.locked}
            onClick={() => save(true)}
          >
            탈퇴 처리
          </button>
        </div>
      </section>
    </section>
  )
}
