import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { Link } from 'react-router'
import { SelectControl } from '../components/SelectControl'
import type { Branch } from '../config/branches'
import type { AdminRole, AdminSession } from '../domain/admin'
import type {
  AdminApproval,
  AdminDirectory,
  AdminUpdate,
  ManagedAdmin,
  PendingAdminRequest,
} from '../domain/adminManagement'
import { useAdminAuth } from '../hooks/useAdminAuth'
import { AdminAuthError } from '../services/adminAuth'
import { adminManagement } from '../services/adminManagement'

function failureMessage(error: unknown): string {
  if (error instanceof AdminAuthError && error.status === 409)
    return `${error.message} 목록을 다시 확인한 뒤 변경해주세요.`
  if (error instanceof AdminAuthError) return error.message
  return '관리자 정보를 처리하지 못했습니다. 다시 시도해주세요.'
}

function AdminGrantFields({
  role,
  dojoIds,
  dojos,
  onRole,
  onDojos,
}: {
  role: AdminRole
  dojoIds: string[]
  dojos: Branch[]
  onRole: (role: AdminRole) => void
  onDojos: (ids: string[]) => void
}) {
  return (
    <div className="account-grant-fields">
      <label>
        <span>관리자 역할</span>
        <SelectControl
          value={role}
          onChange={(event) => {
            const selected = event.target.value
            if (selected !== 'super_admin' && selected !== 'branch_admin') return
            onRole(selected)
          }}
        >
          <option value="branch_admin">지점 관리자</option>
          <option value="super_admin">총관리자</option>
        </SelectControl>
      </label>
      {role === 'super_admin' && <p>총관리자는 모든 지점과 관리자 계정을 관리합니다.</p>}
      {role === 'branch_admin' && (
        <fieldset className="account-dojo-choices">
          <legend>관리 지점 배정</legend>
          {dojos.map((dojo) => (
            <label key={dojo.id}>
              <input
                type="checkbox"
                checked={dojoIds.includes(dojo.id)}
                onChange={(event) => {
                  if (event.target.checked) {
                    onDojos([...dojoIds, dojo.id])
                    return
                  }
                  onDojos(dojoIds.filter((id) => id !== dojo.id))
                }}
              />
              <span>{dojo.name}</span>
            </label>
          ))}
          {!dojos.length && <p>등록된 지점이 없습니다.</p>}
          <p>선택한 지점만 관리할 수 있습니다. 선택하지 않으면 모든 지점 접근 권한이 해제됩니다.</p>
        </fieldset>
      )}
    </div>
  )
}

function ApprovalForm({
  request,
  dojos,
  onApprove,
}: {
  request: PendingAdminRequest
  dojos: Branch[]
  onApprove: (approval: AdminApproval) => Promise<void>
}) {
  const [role, setRole] = useState<AdminRole>('branch_admin')
  const [dojoIds, setDojoIds] = useState<string[]>([])
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setSaving(true)
    setError('')
    try {
      await onApprove({
        requestId: request.id,
        role,
        dojoIds: role === 'super_admin' ? [] : dojoIds,
      })
    } catch (failure) {
      setError(failureMessage(failure))
    } finally {
      setSaving(false)
    }
  }
  return (
    <form
      className="panel account-edit-form"
      aria-label="관리자 승인"
      onSubmit={(event) => void submit(event)}
    >
      <h2>관리자 승인</h2>
      <p>
        {request.name} · {request.email}
      </p>
      <p className="account-detail">신청 번호: {request.id}</p>
      <fieldset disabled={saving} className="account-form-fields">
        <AdminGrantFields
          role={role}
          dojoIds={dojoIds}
          dojos={dojos}
          onRole={setRole}
          onDojos={setDojoIds}
        />
        <button className="button button-primary" type="submit">
          {saving ? '승인 중…' : '관리자 승인 저장'}
        </button>
      </fieldset>
      {error && (
        <p role="alert" className="form-error">
          {error}
        </p>
      )}
    </form>
  )
}

function AccountForm({
  admin,
  dojos,
  onUpdate,
}: {
  admin: ManagedAdmin
  dojos: Branch[]
  onUpdate: (id: string, update: AdminUpdate) => Promise<void>
}) {
  const [role, setRole] = useState(admin.role)
  const [dojoIds, setDojoIds] = useState(admin.dojoIds)
  const [enabled, setEnabled] = useState(admin.enabled)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setSaving(true)
    setError('')
    try {
      await onUpdate(admin.id, {
        version: admin.version,
        role,
        enabled,
        dojoIds: role === 'super_admin' ? [] : dojoIds,
      })
    } catch (failure) {
      setError(failureMessage(failure))
    } finally {
      setSaving(false)
    }
  }
  return (
    <form
      className="panel account-edit-form"
      aria-label="관리자 권한 변경"
      onSubmit={(event) => void submit(event)}
    >
      <h2>관리자 권한 변경</h2>
      <p>
        {admin.name} · {admin.email || '이메일 미등록 계정'}
      </p>
      <p>현재 역할: {admin.role === 'super_admin' ? '총관리자' : '지점 관리자'}</p>
      <fieldset disabled={saving} className="account-form-fields">
        <AdminGrantFields
          role={role}
          dojoIds={dojoIds}
          dojos={dojos}
          onRole={setRole}
          onDojos={setDojoIds}
        />
        {admin.role === 'super_admin' && role === 'branch_admin' && (
          <p>저장하면 관리자 계정 관리 권한이 해제되고, 선택한 지점만 조회할 수 있습니다.</p>
        )}
        {admin.role === 'branch_admin' && role === 'super_admin' && (
          <p>저장하면 모든 지점과 관리자 계정 관리 권한이 부여됩니다.</p>
        )}
        <label className="account-enabled-choice">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(event) => setEnabled(event.target.checked)}
          />
          <span>계정 사용 허용</span>
        </label>
        <p>사용 허용을 해제하면 로그인과 관리자 접근을 중지합니다.</p>
        <button className="button button-primary" type="submit">
          {saving ? '저장 중…' : '권한 변경 저장'}
        </button>
      </fieldset>
      {error && (
        <p role="alert" className="form-error">
          {error}
        </p>
      )}
    </form>
  )
}

/** 승인과 권한 변경 후 목록을 재조회하며 자신의 권한 변경은 세션에도 즉시 반영한다. */
function AdminDirectoryPanel({ session }: { session: AdminSession }) {
  const { refreshSession } = useAdminAuth()
  const [page, setPage] = useState(1)
  const [revision, setRevision] = useState(0)
  const [result, setResult] = useState<{
    page: number
    revision: number
    directory?: AdminDirectory
    error?: string
  }>()
  const [selectedRequestId, setSelectedRequestId] = useState('')
  const [selectedAdminId, setSelectedAdminId] = useState('')
  const [notice, setNotice] = useState('')
  const [saving, setSaving] = useState(false)
  const mutation = useRef<AbortController | undefined>(undefined)

  useEffect(() => {
    const controller = new AbortController()
    adminManagement
      .list(page, controller.signal)
      .then((directory) => {
        if (controller.signal.aborted) return
        setResult({ page, revision, directory })
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return
        setResult({ page, revision, error: failureMessage(error) })
        if (error instanceof AdminAuthError && (error.status === 401 || error.status === 403))
          void refreshSession()
      })
    return () => controller.abort()
  }, [page, revision, refreshSession])

  useEffect(() => () => mutation.current?.abort(), [])

  async function save(operation: (signal: AbortSignal) => Promise<ManagedAdmin>) {
    mutation.current?.abort()
    const controller = new AbortController()
    mutation.current = controller
    setNotice('')
    setSaving(true)
    try {
      const admin = await operation(controller.signal)
      if (controller.signal.aborted) return
      if (admin.id === session.admin.id) {
        await refreshSession()
        return
      }
      setSelectedRequestId('')
      setSelectedAdminId('')
      setNotice('관리자 권한을 저장했습니다.')
      setRevision((value) => value + 1)
    } catch (error) {
      if (controller.signal.aborted) return
      if (error instanceof AdminAuthError && (error.status === 401 || error.status === 403)) {
        setResult(undefined)
        await refreshSession()
      }
      throw error
    } finally {
      if (!controller.signal.aborted) setSaving(false)
    }
  }

  const current = result?.page === page && result.revision === revision ? result : undefined
  const directory = current?.directory
  const selectedRequest = directory?.requests.find((request) => request.id === selectedRequestId)
  const selectedAdmin = directory?.admins.find((admin) => admin.id === selectedAdminId)

  return (
    <>
      <div className="account-directory-actions">
        <button
          className="button button-outline"
          disabled={saving}
          onClick={() => {
            setNotice('')
            setRevision((value) => value + 1)
          }}
        >
          목록 다시 확인
        </button>
        {notice && <p role="status">{notice}</p>}
      </div>
      {!current && <p role="status">관리자 목록을 불러오는 중…</p>}
      {current?.error && (
        <p role="alert" className="form-error">
          {current.error}
        </p>
      )}
      {directory && (
        <>
          <section className="panel">
            <h2>승인 대기</h2>
            {!directory.requests.length && <p>승인을 기다리는 신청이 없습니다.</p>}
            {directory.requests.map((request) => (
              <div className="account-directory-row" key={request.id}>
                <div>
                  <strong>{request.name}</strong>
                  <span>{request.email}</span>
                </div>
                <button
                  className="button button-outline"
                  disabled={saving}
                  onClick={() => {
                    setSelectedRequestId(request.id)
                    setSelectedAdminId('')
                  }}
                  aria-label={`${request.name} 승인 설정`}
                >
                  승인 설정
                </button>
              </div>
            ))}
          </section>
          {selectedRequest && (
            <ApprovalForm
              key={selectedRequest.id}
              request={selectedRequest}
              dojos={directory.dojos}
              onApprove={(approval) =>
                save((signal) => adminManagement.approve(approval, session.csrfToken, signal))
              }
            />
          )}
          <section className="panel">
            <h2>등록 관리자</h2>
            {!directory.admins.length && <p>등록된 관리자가 없습니다.</p>}
            {directory.admins.map((admin) => (
              <div className="account-directory-row" key={admin.id}>
                <div>
                  <strong>{admin.name}</strong>
                  <span>{admin.email || '이메일 미등록 계정'}</span>
                  <span>
                    {admin.role === 'super_admin'
                      ? '총관리자 · 전체 지점'
                      : `지점 관리자 · ${admin.dojoIds.length}개 지점`}{' '}
                    · {admin.enabled ? '사용 허용' : '사용 중지'}
                  </span>
                </div>
                <button
                  className="button button-outline"
                  disabled={saving}
                  onClick={() => {
                    setSelectedAdminId(admin.id)
                    setSelectedRequestId('')
                  }}
                  aria-label={`${admin.name} 권한 설정`}
                >
                  권한 설정
                </button>
              </div>
            ))}
          </section>
          {selectedAdmin && (
            <AccountForm
              key={`${selectedAdmin.id}:${selectedAdmin.version}`}
              admin={selectedAdmin}
              dojos={directory.dojos}
              onUpdate={(id, update) =>
                save((signal) => adminManagement.update(id, update, session.csrfToken, signal))
              }
            />
          )}
          <nav className="pagination" aria-label="관리자 목록 페이지">
            <button
              className="button button-outline"
              disabled={saving || page === 1}
              onClick={() => setPage((value) => value - 1)}
            >
              이전
            </button>
            <span className="pagination-current" aria-current="page">
              {page}페이지
            </span>
            <button
              className="button button-outline"
              disabled={saving || !directory.hasMore}
              onClick={() => setPage((value) => value + 1)}
            >
              다음
            </button>
          </nav>
        </>
      )}
    </>
  )
}

export function AdminAccountsPage() {
  const { session, logout } = useAdminAuth()
  return (
    <main className="account-page">
      <header className="account-page-header">
        <div>
          <p className="eyebrow">ADMINISTRATOR ACCESS</p>
          <h1>관리자 계정 관리</h1>
        </div>
        <div className="account-page-links">
          <Link className="button button-outline" to="/admin">
            도장 관리로
          </Link>
          {session && (
            <button className="button button-outline" onClick={() => void logout()}>
              로그아웃
            </button>
          )}
        </div>
      </header>
      {session?.admin.role === 'super_admin' && <AdminDirectoryPanel session={session} />}
      {session?.admin.role !== 'super_admin' && (
        <section className="panel">
          <h2>총관리자 권한이 필요합니다</h2>
          <p>관리자 등록과 지점 배정은 총관리자가 처리합니다.</p>
        </section>
      )}
    </main>
  )
}
