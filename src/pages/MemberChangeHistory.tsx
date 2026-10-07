import { useEffect, useState } from 'react'
import { useAdminAuth } from '../hooks/useAdminAuth'
import { memberManagement } from '../services/memberManagement'
import { requiresAdminSessionRefresh } from '../services/adminAuth'

type Changes = Awaited<ReturnType<typeof memberManagement.changes>>
const fields = [
  { key: 'name', label: '이름' },
  { key: 'phone', label: '전화번호' },
  { key: 'registeredDate', label: '등록일' },
  { key: 'note', label: '메모' },
  { key: 'withdrawnAt', label: '탈퇴 시각' },
]
export function MemberChangeHistory({
  branchId,
  memberId,
}: {
  branchId: string
  memberId: string
}) {
  const { session, refreshSession } = useAdminAuth()
  const [page, setPage] = useState(1)
  const key = JSON.stringify([branchId, memberId, page, session?.admin.version])
  const [state, setState] = useState<{ key: string; result?: Changes; error?: string }>()
  const result = state?.key === key ? state.result : undefined
  const error = state?.key === key ? state.error : undefined
  useEffect(() => {
    if (!session) return
    const controller = new AbortController()
    void memberManagement
      .changes(branchId, memberId, page, session.admin.version, controller.signal)
      .then((saved) => {
        if (!controller.signal.aborted) setState({ key, result: saved })
      })
      .catch((failure: unknown) => {
        if (controller.signal.aborted) return
        if (requiresAdminSessionRefresh(failure)) void refreshSession()
        setState({ key, error: '회원 변경 이력을 불러오지 못했습니다.' })
      })
    return () => controller.abort()
  }, [branchId, memberId, page, session, refreshSession, key])
  return (
    <section className="panel">
      <h2>회원 정보 변경 이력</h2>
      {error && <p role="alert">{error}</p>}
      {!error && !result && <p role="status">변경 이력을 불러오는 중입니다.</p>}
      {result && !result.entries.length && <p>회원 정보 변경 기록이 없습니다.</p>}
      {result?.entries.map((entry) => (
        <article key={entry.id}>
          <h3>{entry.withdrawn ? '탈퇴 처리' : '기본 정보 수정'}</h3>
          <p>
            {entry.recordedBy} · {entry.recordedAt}
          </p>
          <dl className="detail-list">
            {fields
              .filter((field) => field.key in entry.after)
              .map((field) => (
                <div key={field.key}>
                  <dt>{field.label}</dt>
                  <dd>
                    {String(entry.before[field.key] ?? '—')} →{' '}
                    {String(entry.after[field.key] ?? '—')}
                  </dd>
                </div>
              ))}
          </dl>
        </article>
      ))}
      <nav className="pagination" aria-label="회원 정보 변경 이력 페이지">
        <button
          className="button button-outline"
          disabled={!result || page === 1}
          onClick={() => setPage(page - 1)}
          aria-label="이전 변경 이력"
        >
          이전
        </button>
        <span className="pagination-current" aria-current="page">
          {page}페이지
        </span>
        <button
          className="button button-outline"
          disabled={!result?.hasMore}
          onClick={() => setPage(page + 1)}
          aria-label="다음 변경 이력"
        >
          다음
        </button>
      </nav>
    </section>
  )
}
