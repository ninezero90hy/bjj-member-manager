import { TruncatedText } from '../components/TruncatedText'
import { useEffect, useState } from 'react'
import { EmptyState } from '../components/shared'
import { Table } from '../components/ui/table'
import { Card } from '../components/ui/card'
import { Button } from '../components/ui/button'
import { BusinessStatusBadge } from '../components/ui/badge'
import { useAdminAuth } from '../hooks/useAdminAuth'
import { memberManagement } from '../services/memberManagement'
import { requiresAdminSessionRefresh } from '../services/adminAuth'
import { formatKoreanDateTime } from '../domain/dateTime'
import { formatPhoneNumber } from '../domain/phone'

type Changes = Awaited<ReturnType<typeof memberManagement.changes>>
type MemberChange = Changes['entries'][number]
const fields = [
  { key: 'name', label: '이름', singleLine: false },
  { key: 'phone', label: '전화번호', singleLine: true },
  { key: 'registeredDate', label: '등록일', singleLine: true },
  { key: 'note', label: '메모', singleLine: false },
  { key: 'withdrawnAt', label: '탈퇴 시각', singleLine: true },
]

/** 빈 값·메모 원문을 보존하며 전화번호와 탈퇴 시각은 화면 표시 형식으로 변환한다. */
function displayChangeValue(field: string, value: unknown) {
  if (value === null || value === undefined) return '—'
  if (value === '') return '(빈 값)'
  if (field === 'phone' && typeof value === 'string') return formatPhoneNumber(value)
  if (field === 'withdrawnAt' && typeof value === 'string') return formatKoreanDateTime(value)
  return String(value)
}

/** 제공된 항목을 대조하며 표시할 항목이 없는 처리 기록도 보존한다. */
function memberChangeFields(entry: MemberChange) {
  const comparisons = fields
    .filter((field) => field.key in entry.after)
    .map((field) => ({
      ...field,
      before: displayChangeValue(field.key, entry.before[field.key]),
      after: displayChangeValue(field.key, entry.after[field.key]),
    }))
  if (comparisons.length) return comparisons
  return [{ key: 'record', label: '—', before: '—', after: '—', singleLine: true }]
}

function MemberChangeTable({ entries }: { entries: MemberChange[] }) {
  return (
    <div
      className="table-scroll member-change-table-scroll"
      data-admin-list-fit
      data-admin-list="member-changes"
      role="region"
      aria-label="회원 정보 변경 내역 표"
      tabIndex={0}
    >
      <Table className="member-change-table">
        <caption className="sr-only">회원 정보 변경 내역</caption>
        <colgroup>
          <col className="member-change-time-column" />
          <col className="member-change-actor-column" />
          <col className="member-change-operation-column" />
          <col className="member-change-field-column" />
          <col />
          <col />
        </colgroup>
        <thead>
          <tr>
            <th scope="col">변경 시각</th>
            <th scope="col">처리자</th>
            <th scope="col">처리</th>
            <th scope="col">변경 항목</th>
            <th scope="col">변경 전</th>
            <th scope="col">변경 후</th>
          </tr>
        </thead>
        {entries.map((entry) => {
          const comparisons = memberChangeFields(entry)
          return (
            <tbody key={entry.id}>
              {comparisons.map((comparison, index) => (
                <tr key={comparison.key}>
                  {index === 0 && (
                    <>
                      <td rowSpan={comparisons.length}>
                        <time className="member-change-single-line" dateTime={entry.recordedAt}>
                          {formatKoreanDateTime(entry.recordedAt)}
                        </time>
                      </td>
                      <td rowSpan={comparisons.length}>
                        <TruncatedText
                          className="person-name history-person-name"
                          text={entry.recordedBy}
                        />
                      </td>
                      <td rowSpan={comparisons.length}>
                        {entry.withdrawn ? (
                          <BusinessStatusBadge tone="neutral">탈퇴 처리</BusinessStatusBadge>
                        ) : (
                          '기본 정보 수정'
                        )}
                      </td>
                    </>
                  )}
                  <th scope="row">{comparison.label}</th>
                  <td
                    className={
                      comparison.singleLine
                        ? 'member-change-value member-change-single-line'
                        : 'member-change-value'
                    }
                  >
                    <TruncatedText
                      className={
                        comparison.key === 'name' ? 'person-name history-person-name' : undefined
                      }
                      text={comparison.before}
                    />
                  </td>
                  <td
                    className={
                      comparison.singleLine
                        ? 'member-change-value member-change-single-line'
                        : 'member-change-value'
                    }
                  >
                    <TruncatedText
                      className={
                        comparison.key === 'name' ? 'person-name history-person-name' : undefined
                      }
                      text={comparison.after}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          )
        })}
      </Table>
    </div>
  )
}

export function MemberChangeHistory({
  branchId,
  memberId,
}: {
  branchId: string
  memberId: string
}) {
  const { session, refreshSession } = useAdminAuth()
  const [revision, setRevision] = useState(0)
  const key = JSON.stringify([branchId, memberId, session?.admin.version, revision])
  const [state, setState] = useState<{ key: string; result?: Changes; error?: string }>()
  const result = state?.key === key ? state.result : undefined
  const error = state?.key === key ? state.error : undefined
  useEffect(() => {
    if (!session) return
    const controller = new AbortController()
    void memberManagement
      .changes(branchId, memberId, session.admin.version, controller.signal)
      .then((saved) => {
        if (!controller.signal.aborted) setState({ key, result: saved })
      })
      .catch((failure: unknown) => {
        if (controller.signal.aborted) return
        if (requiresAdminSessionRefresh(failure)) void refreshSession()
        setState({ key, error: '회원 변경 이력을 불러오지 못했습니다.' })
      })
    return () => controller.abort()
  }, [branchId, memberId, session, refreshSession, key])
  return (
    <Card asChild>
      <section className="panel" aria-label="회원 정보 변경 이력">
        <h2>회원 정보 변경 이력</h2>
        {error && (
          <div role="alert">
            <p>{error}</p>
            <Button
              size="lg"
              variant="outline"
              type="button"
              onClick={() => setRevision((value) => value + 1)}
            >
              이력 다시 조회
            </Button>
          </div>
        )}
        {!error && !result && <p role="status">변경 이력을 불러오는 중입니다.</p>}
        {result && !result.entries.length && (
          <EmptyState title="회원 정보 변경 기록이 없습니다">
            정보를 수정하거나 탈퇴 처리하면 변경 이력을 확인할 수 있습니다.
          </EmptyState>
        )}
        {result && result.entries.length > 0 && <MemberChangeTable entries={result.entries} />}
      </section>
    </Card>
  )
}
