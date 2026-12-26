import { useAdminListBudget } from '../hooks/useAdminListBudget'
import { Table } from '../components/ui/table'
import { TruncatedText } from '../components/TruncatedText'
import { InfoNotice } from '../components/InfoNotice'
import { BusinessStatusBadge } from '../components/ui/badge'
import { Button } from '../components/ui/button'
import { Card } from '../components/ui/card'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import {
  Link,
  useLoaderData,
  useLocation,
  useNavigate,
  useNavigation,
  useRevalidator,
} from 'react-router'
import { SelectControl } from '../components/SelectControl'
import { AdminActionDialog } from '../components/AdminActionDialog'
import { AdminMobileHeader } from '../components/AdminMobileHeader'
import { DashboardExpirySettings } from '../components/DashboardExpirySettings'
import { useCompactAdminHeader } from '../hooks/useCompactAdminHeader'
import { AdminSaveConflictDialog } from '../components/AdminSaveConflictDialog'
import type { AdminSaveConflict } from '../domain/adminSaveConflict'
import { PageSkeleton } from '../components/PagePlaceholder'
import { isAccessNoticeDestination, isAdminNavigation } from '../services/adminRouteNavigation'
import type { Branch } from '../config/branches'
import type { AdminRole, AdminSession } from '../domain/admin'
import type {
  AdminApproval,
  AdminUpdate,
  ManagedAdmin,
  PendingAdminRequest,
} from '../domain/adminManagement'
import { useAdminAuth } from '../hooks/useAdminAuth'
import { AdminAuthError } from '../services/adminAuth'
import { ProtectedAccessRejected, ProtectedSessionRejected } from '../services/apiRequest'
import { adminManagement } from '../services/adminManagement'
import type { AccountsRouteData } from '../services/accountsRoutes'

function failureMessage(error: unknown): string {
  if (error instanceof AdminAuthError && error.status === 409)
    return `${error.message} 목록을 다시 확인한 뒤 변경해주세요.`
  if (error instanceof AdminAuthError && error.status < 500 && error.status >= 400)
    return error.message
  return '저장 결과를 확인하지 못했습니다. 목록을 다시 조회해 확인해주세요.'
}

function needsListRefresh(error: unknown): boolean {
  return (
    !(error instanceof AdminAuthError) ||
    error.status === 409 ||
    error.status >= 500 ||
    error.status < 400
  )
}

function adminRoleLabel(role: AdminRole) {
  return role === 'super_admin' ? '총관리자' : '지점 관리자'
}

function adminDojoLabel(admin: ManagedAdmin, dojos: Branch[]) {
  if (admin.role === 'super_admin') return '전체 지점'
  return (
    dojos
      .filter((dojo) => admin.dojoIds.includes(dojo.id))
      .map((dojo) => dojo.name)
      .join(', ') || '배정된 지점 없음'
  )
}

function AdminGrantFields({
  role,
  dojoIds,
  dojos,
  roleDescription,
  onRole,
  onDojos,
}: {
  role: AdminRole
  dojoIds: string[]
  dojos: Branch[]
  roleDescription?: ReactNode
  onRole: (role: AdminRole) => void
  onDojos: (ids: string[]) => void
}) {
  const roleDescriptionId = useId()
  const dojosDescriptionId = useId()

  return (
    <div className="account-grant-fields">
      <div className="account-role-field">
        <label>
          <span>관리자 역할</span>
          <SelectControl
            value={role}
            aria-describedby={roleDescription ? roleDescriptionId : undefined}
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
        {roleDescription && <InfoNotice id={roleDescriptionId}>{roleDescription}</InfoNotice>}
      </div>
      {role === 'branch_admin' && (
        <fieldset className="account-dojo-choices" aria-describedby={dojosDescriptionId}>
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
          {!dojos.length && <p className="empty-state-description">등록된 지점이 없습니다.</p>}
          <InfoNotice id={dojosDescriptionId}>
            선택한 지점만 관리할 수 있습니다.
            <br /> 선택하지 않으면 모든 지점 접근 권한이 해제됩니다.
          </InfoNotice>
        </fieldset>
      )}
    </div>
  )
}

type AccountSaveState = {
  saving: boolean
  error: string
  refreshRequired: boolean
  hideDirectory: boolean
  saveUnconfirmed?: boolean
  conflict?: AdminSaveConflict
}

type AccountFormActions = {
  state: AccountSaveState
  locked: boolean
  onClose: () => void
  onRefresh: () => void
  onConfirmConflict: () => void
}

function AccountActions({
  state,
  locked,
  onClose,
  onRefresh,
  onConfirmConflict,
  savingLabel,
  submitLabel,
}: AccountFormActions & { savingLabel: string; submitLabel: string }) {
  const refreshButton = useRef<HTMLButtonElement>(null)
  return (
    <>
      {state.error && (
        <p role="alert" className="form-error">
          {state.error}
        </p>
      )}
      {state.conflict && (
        <AdminSaveConflictDialog
          conflict={state.conflict}
          onConfirm={() => {
            onConfirmConflict()
            requestAnimationFrame(() => refreshButton.current?.focus())
          }}
        />
      )}
      <div className="admin-action-footer">
        {state.refreshRequired && (
          <Button
            ref={refreshButton}
            size="lg"
            variant="outline"
            type="button"
            disabled={locked}
            onClick={onRefresh}
          >
            목록 다시 조회
          </Button>
        )}
        <Button size="lg" variant="outline" type="button" disabled={locked} onClick={onClose}>
          취소
        </Button>
        <Button
          size="lg"
          variant="default"
          type="submit"
          disabled={locked || state.refreshRequired}
        >
          {state.saving ? savingLabel : submitLabel}
        </Button>
      </div>
    </>
  )
}

function ApprovalForm({
  request,
  dojos,
  onApprove,
  ...actions
}: AccountFormActions & {
  request: PendingAdminRequest
  dojos: Branch[]
  onApprove: (approval: AdminApproval) => void
}) {
  const [role, setRole] = useState<AdminRole>('branch_admin')
  const [dojoIds, setDojoIds] = useState<string[]>([])
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    onApprove({ requestId: request.id, role, dojoIds: role === 'super_admin' ? [] : dojoIds })
  }
  return (
    <form className="account-edit-form" aria-label="관리자 승인" onSubmit={submit}>
      <dl className="detail-list admin-dialog-details">
        <div>
          <dt>신청 계정</dt>
          <dd>{request.name}</dd>
        </div>
        <div>
          <dt>이메일</dt>
          <dd>{request.email}</dd>
        </div>
      </dl>
      <p className="account-detail">신청 번호: {request.id}</p>
      <InfoNotice>승인하면 이 계정으로 로그인하고 관리자 기능을 사용할 수 있습니다.</InfoNotice>
      <fieldset
        disabled={actions.locked || actions.state.refreshRequired}
        className="account-form-fields"
      >
        <AdminGrantFields
          role={role}
          dojoIds={dojoIds}
          dojos={dojos}
          onRole={setRole}
          onDojos={setDojoIds}
          roleDescription={
            role === 'super_admin'
              ? '승인하면 모든 지점과 관리자 계정 관리 권한이 부여됩니다.'
              : undefined
          }
        />
      </fieldset>
      <AccountActions {...actions} savingLabel="승인 중…" submitLabel="관리자 승인 저장" />
    </form>
  )
}

function AccountForm({
  admin,
  dojos,
  onUpdate,
  ...actions
}: AccountFormActions & {
  admin: ManagedAdmin
  dojos: Branch[]
  onUpdate: (id: string, update: AdminUpdate) => void
}) {
  const [role, setRole] = useState(admin.role)
  const [dojoIds, setDojoIds] = useState(admin.dojoIds)
  const [enabled, setEnabled] = useState(admin.enabled)
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    onUpdate(admin.id, {
      version: admin.version,
      role,
      enabled,
      dojoIds: role === 'super_admin' ? [] : dojoIds,
    })
  }
  function describeSelectedRole() {
    if (admin.role === 'super_admin' && role === 'branch_admin')
      return (
        <>
          저장하면 관리자 계정 관리 권한이 해제됩니다.
          <br /> 선택한 지점만 조회할 수 있습니다.
        </>
      )
    if (role === 'super_admin') return '저장하면 모든 지점과 관리자 계정 관리 권한이 부여됩니다.'
  }

  return (
    <form className="account-edit-form" aria-label="관리자 권한 변경" onSubmit={submit}>
      <dl className="detail-list admin-dialog-details">
        <div>
          <dt>대상 계정</dt>
          <dd>{admin.name}</dd>
        </div>
        <div>
          <dt>이메일</dt>
          <dd>{admin.email || '이메일 미등록 계정'}</dd>
        </div>
        <div>
          <dt>현재 권한</dt>
          <dd>{adminRoleLabel(admin.role)}</dd>
        </div>
        <div>
          <dt>허용 지점</dt>
          <dd>{adminDojoLabel(admin, dojos)}</dd>
        </div>
      </dl>
      <fieldset
        disabled={actions.locked || actions.state.refreshRequired}
        className="account-form-fields"
      >
        <div className="account-enabled-impact">
          <label className="account-enabled-choice">
            <input
              type="checkbox"
              checked={enabled}
              aria-describedby="account-enabled-impact"
              onChange={(event) => setEnabled(event.target.checked)}
            />
            <span>계정 사용 허용</span>
          </label>
          <InfoNotice id="account-enabled-impact">
            사용 허용을 해제하면 로그인과 관리자 접근을 중지합니다.
          </InfoNotice>
        </div>
        <AdminGrantFields
          role={role}
          dojoIds={dojoIds}
          dojos={dojos}
          onRole={setRole}
          onDojos={setDojoIds}
          roleDescription={describeSelectedRole()}
        />
      </fieldset>
      <AccountActions {...actions} savingLabel="저장 중…" submitLabel="권한 변경 저장" />
    </form>
  )
}

async function readAccountConflict(
  error: unknown,
  signal: AbortSignal,
): Promise<AdminSaveConflict | undefined> {
  if (
    !(error instanceof AdminAuthError) ||
    error.status !== 409 ||
    (error.code !== 'ADMIN_CONFLICT' && error.code !== 'VERSION_CONFLICT')
  )
    return
  try {
    await adminManagement.list(signal)
    return 'changed'
  } catch (failure) {
    if (
      !signal.aborted &&
      !(failure instanceof ProtectedAccessRejected) &&
      !(failure instanceof ProtectedSessionRejected)
    )
      return 'reload-failed'
  }
}

/** 승인과 권한 변경 후 목록을 재조회하며 자신의 권한 변경은 세션에도 즉시 반영한다. */
function AdminDirectoryPanel({
  session,
  onSelfUncertain,
}: {
  session: AdminSession
  onSelfUncertain: () => void
}) {
  const { epoch, refreshSession } = useAdminAuth()
  const location = useLocation()
  const navigation = useNavigation()
  const revalidator = useRevalidator()
  const loaded = useLoaderData<AccountsRouteData>()
  const [selectedRequestId, setSelectedRequestId] = useState('')
  const [selectedAdminId, setSelectedAdminId] = useState('')
  const [notice, setNotice] = useState('')
  const [saveState, setSaveState] = useState<AccountSaveState>({
    saving: false,
    error: '',
    refreshRequired: false,
    hideDirectory: false,
  })
  const [refreshingList, setRefreshingList] = useState(false)
  const mutation = useRef<AbortController | undefined>(undefined)
  const submitting = useRef(false)
  const refreshInFlight = useRef(false)
  const refreshPrevious = useRef<AccountsRouteData | undefined>(undefined)
  const opener = useRef<HTMLButtonElement | null>(null)
  const refreshSelf = useRef(false)
  const noticeRef = useRef<HTMLParagraphElement>(null)
  const refreshButton = useRef<HTMLButtonElement>(null)
  const focusFrame = useRef<number | undefined>(undefined)

  function scheduleFocus(target: HTMLElement | null) {
    if (focusFrame.current !== undefined) cancelAnimationFrame(focusFrame.current)
    focusFrame.current = requestAnimationFrame(() => {
      focusFrame.current = undefined
      if (target?.isConnected) target.focus()
    })
  }

  function closeDialog() {
    const target = opener.current
    setSelectedRequestId('')
    setSelectedAdminId('')
    if (!saveState.refreshRequired) {
      setSaveState({ saving: false, error: '', refreshRequired: false, hideDirectory: false })
      scheduleFocus(target)
    }
  }

  async function refreshList() {
    if (refreshInFlight.current) return
    refreshInFlight.current = true
    setRefreshingList(true)
    setSelectedRequestId('')
    setSelectedAdminId('')
    try {
      if (refreshSelf.current) {
        await refreshSession()
        return
      }
      refreshPrevious.current = loaded
      await revalidator.revalidate()
    } finally {
      refreshInFlight.current = false
      setRefreshingList(false)
    }
  }

  useEffect(() => {
    if (notice) scheduleFocus(noticeRef.current)
  }, [notice])

  useEffect(() => {
    if (saveState.refreshRequired && !selectedRequestId && !selectedAdminId && !refreshingList)
      scheduleFocus(refreshButton.current)
  }, [saveState.refreshRequired, selectedRequestId, selectedAdminId, refreshingList])

  useEffect(
    () => () => {
      mutation.current?.abort()
      if (focusFrame.current !== undefined) cancelAnimationFrame(focusFrame.current)
    },
    [],
  )

  function dismissConflict() {
    setSaveState((current) => ({ ...current, conflict: undefined }))
  }

  async function save(operation: (signal: AbortSignal) => Promise<ManagedAdmin>, self: boolean) {
    if (
      submitting.current ||
      saveState.refreshRequired ||
      refreshingList ||
      revalidator.state !== 'idle' ||
      navigation.state !== 'idle'
    )
      return
    submitting.current = true
    const controller = new AbortController()
    mutation.current = controller
    setNotice('')
    setSaveState({
      saving: true,
      error: '',
      refreshRequired: false,
      hideDirectory: false,
      saveUnconfirmed: true,
    })
    try {
      let admin: ManagedAdmin
      try {
        admin = await operation(controller.signal)
      } catch (error) {
        if (controller.signal.aborted) return
        const refreshRequired = needsListRefresh(error)
        const saveUnconfirmed =
          refreshRequired && !(error instanceof AdminAuthError && error.status === 409)
        const hideDirectory = self && refreshRequired
        refreshSelf.current = hideDirectory
        if (hideDirectory) {
          onSelfUncertain()
          setSelectedRequestId('')
          setSelectedAdminId('')
        }
        setSaveState({ saving: true, error: '', refreshRequired, hideDirectory, saveUnconfirmed })
        const conflict = await readAccountConflict(error, controller.signal)
        if (controller.signal.aborted) return
        setSaveState({
          saving: false,
          error: conflict ? '' : failureMessage(error),
          refreshRequired,
          hideDirectory,
          saveUnconfirmed,
          conflict,
        })
        return
      }
      if (controller.signal.aborted) return
      setSaveState((current) => ({ ...current, saveUnconfirmed: false }))
      setSelectedRequestId('')
      setSelectedAdminId('')
      if (admin.id === session.admin.id) {
        await refreshSession()
        return
      }
      setNotice('관리자 권한을 저장했습니다.')
      await revalidator.revalidate()
      setSaveState({ saving: false, error: '', refreshRequired: false, hideDirectory: false })
    } finally {
      submitting.current = false
    }
  }

  const refreshing = revalidator.state !== 'idle'
  const pending = refreshing || navigation.state !== 'idle' || refreshingList
  const locked = saveState.saving || pending
  const listLocked = locked || saveState.refreshRequired
  const current =
    !refreshing && loaded.epoch === epoch && loaded.search === location.search ? loaded : undefined
  const directory = saveState.hideDirectory ? undefined : current?.result
  const listGroup = useAdminListBudget(Boolean(directory))
  const selectedRequest = directory?.requests.find((request) => request.id === selectedRequestId)
  const selectedAdmin = directory?.admins.find((admin) => admin.id === selectedAdminId)

  useEffect(() => {
    if (
      pending ||
      !refreshPrevious.current ||
      loaded === refreshPrevious.current ||
      !current?.result
    )
      return
    refreshPrevious.current = undefined
    setSaveState({ saving: false, error: '', refreshRequired: false, hideDirectory: false })
  }, [pending, loaded, current])

  return (
    <>
      {saveState.saveUnconfirmed && <span hidden data-save-unconfirmed />}
      {notice && (
        <div className="account-directory-actions">
          <p ref={noticeRef} tabIndex={-1} role="status">
            {notice}
          </p>
        </div>
      )}
      {saveState.refreshRequired && !selectedRequestId && !selectedAdminId && (
        <div>
          {saveState.conflict && (
            <AdminSaveConflictDialog
              conflict={saveState.conflict}
              onConfirm={() => {
                dismissConflict()
                scheduleFocus(refreshButton.current)
              }}
            />
          )}
          {(current?.error || saveState.error) && (
            <p role="alert">{current?.error || saveState.error}</p>
          )}
          <Button
            size="lg"
            ref={refreshButton}
            variant="outline"
            type="button"
            disabled={pending}
            onClick={() => void refreshList()}
          >
            목록 다시 조회
          </Button>
        </div>
      )}
      {!current && !saveState.hideDirectory && <p role="status">관리자 목록을 불러오는 중…</p>}
      {current?.error && !saveState.hideDirectory && !saveState.refreshRequired && (
        <div>
          <p role="alert" className="form-error">
            {current.error}
          </p>
          <Button
            size="lg"
            variant="outline"
            type="button"
            disabled={pending}
            onClick={() => void revalidator.revalidate()}
          >
            목록 다시 조회
          </Button>
        </div>
      )}
      {directory && (
        <>
          <div ref={listGroup} className="admin-list-group">
            <Card asChild>
              <section className="panel">
                <h2>승인 대기</h2>
                {!directory.requests.length && (
                  <p className="empty-state-description">승인을 기다리는 신청이 없습니다.</p>
                )}
                {directory.requests.length > 0 && (
                  <div
                    data-admin-list="account-requests"
                    data-admin-list-fit
                    role="region"
                    aria-label="승인 대기 목록"
                    tabIndex={0}
                  >
                    {directory.requests.map((request) => (
                      <div className="account-directory-row account-request-row" key={request.id}>
                        <TruncatedText className="person-name" text={request.name} />
                        <TruncatedText className="account-directory-email" text={request.email} />
                        <BusinessStatusBadge tone="warning">승인 대기</BusinessStatusBadge>
                        <Button
                          size="lg"
                          variant="outline"
                          disabled={listLocked}
                          onClick={(event) => {
                            if (focusFrame.current !== undefined)
                              cancelAnimationFrame(focusFrame.current)
                            opener.current = event.currentTarget
                            setSelectedRequestId(request.id)
                            setSelectedAdminId('')
                          }}
                          aria-label={`${request.name} 승인 설정`}
                        >
                          승인 설정
                        </Button>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </Card>
            <Card asChild>
              <section className="panel">
                <h2>등록 관리자</h2>
                {!directory.admins.length && (
                  <p className="empty-state-description">등록된 관리자가 없습니다.</p>
                )}
                {directory.admins.length > 0 && (
                  <div
                    className="table-scroll"
                    role="region"
                    aria-label="등록 관리자 목록"
                    data-admin-list="account-registered"
                    data-admin-list-fit
                    tabIndex={0}
                  >
                    <Table className="admin-directory-table account-registered-table">
                      <thead>
                        <tr>
                          {['관리자 이름', '이메일', '역할', '관리 지점', '상태', '관리'].map(
                            (label) => (
                              <th key={label} scope="col">
                                {label}
                              </th>
                            ),
                          )}
                        </tr>
                      </thead>
                      <tbody>
                        {directory.admins.map((admin) => (
                          <tr key={admin.id}>
                            <td>
                              <TruncatedText className="person-name" text={admin.name} />
                            </td>
                            <td>
                              <TruncatedText
                                className="account-directory-email"
                                text={admin.email || '이메일 미등록 계정'}
                              />
                            </td>
                            <td>{adminRoleLabel(admin.role)}</td>
                            <td>
                              <TruncatedText text={adminDojoLabel(admin, directory.dojos)} />
                            </td>
                            <td>
                              <BusinessStatusBadge tone={admin.enabled ? 'positive' : 'negative'}>
                                {admin.enabled ? '사용 허용' : '사용 중지'}
                              </BusinessStatusBadge>
                            </td>
                            <td>
                              <Button
                                size="lg"
                                variant="outline"
                                disabled={listLocked}
                                onClick={(event) => {
                                  if (focusFrame.current !== undefined)
                                    cancelAnimationFrame(focusFrame.current)
                                  opener.current = event.currentTarget
                                  setSelectedAdminId(admin.id)
                                  setSelectedRequestId('')
                                }}
                                aria-label={`${admin.name} 권한 설정`}
                              >
                                권한 설정
                              </Button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </Table>
                  </div>
                )}
              </section>
            </Card>
          </div>
          {selectedRequest && (
            <AdminActionDialog
              open
              title="관리자 승인"
              closeDisabled={locked}
              saveUnconfirmed={false}
              onClose={closeDialog}
            >
              <ApprovalForm
                key={selectedRequest.id}
                request={selectedRequest}
                dojos={directory.dojos}
                state={saveState}
                locked={locked}
                onClose={closeDialog}
                onRefresh={() => void refreshList()}
                onConfirmConflict={dismissConflict}
                onApprove={(approval) =>
                  void save(
                    (signal) => adminManagement.approve(approval, session.csrfToken, signal),
                    false,
                  )
                }
              />
            </AdminActionDialog>
          )}
          {selectedAdmin && (
            <AdminActionDialog
              open
              title="관리자 권한 변경"
              closeDisabled={locked}
              saveUnconfirmed={false}
              onClose={closeDialog}
            >
              <AccountForm
                key={`${selectedAdmin.id}:${selectedAdmin.version}`}
                admin={selectedAdmin}
                dojos={directory.dojos}
                state={saveState}
                locked={locked}
                onClose={closeDialog}
                onRefresh={() => void refreshList()}
                onConfirmConflict={dismissConflict}
                onUpdate={(id, update) =>
                  void save(
                    (signal) => adminManagement.update(id, update, session.csrfToken, signal),
                    id === session.admin.id,
                  )
                }
              />
            </AdminActionDialog>
          )}
        </>
      )}
    </>
  )
}

export function AdminAccountsPage() {
  const { session, logout, epoch } = useAdminAuth()
  const [verificationEpoch, setVerificationEpoch] = useState<number | null>(null)
  const verificationRequired = verificationEpoch === epoch
  const navigation = useNavigation()
  const location = useLocation()
  const title = useRef<HTMLHeadingElement>(null)
  const accessTitle = useRef<HTMLHeadingElement>(null)
  const moving = isAdminNavigation(navigation)
  const compactHeader = useCompactAdminHeader()
  const navigate = useNavigate()
  const state: unknown = location.state
  const branchSlug =
    state && typeof state === 'object' && 'branchSlug' in state ? state.branchSlug : undefined
  const branch = session?.dojos.find((dojo) => dojo.slug === branchSlug) ?? session?.dojos[0]
  const showSettings = !verificationRequired && !moving && session?.admin.role === 'super_admin'
  useLayoutEffect(() => {
    if (!isAccessNoticeDestination(location.state)) return
    if (document.activeElement === document.body) title.current?.focus({ preventScroll: true })
  }, [location.key, location.state])
  useLayoutEffect(() => {
    if (
      !moving &&
      session &&
      session.admin.role !== 'super_admin' &&
      document.activeElement === document.body
    )
      accessTitle.current?.focus({ preventScroll: true })
  }, [moving, session])
  const accountMobileHeader = compactHeader && showSettings && branch && session
  const content = (expirySettings: ReactNode) => (
    <>
      {accountMobileHeader && (
        <AdminMobileHeader
          key={location.key}
          branch={branch}
          availableBranches={session.dojos}
          returning={false}
          onSelectBranch={(slug) => void navigate(`/admin/${slug}`)}
          settings={expirySettings}
        >
          <Link className="nav-link" to={`/admin/${branch.slug}`}>
            도장 현황
          </Link>
        </AdminMobileHeader>
      )}
      <main className="account-page">
        <header className="account-page-header">
          <div>
            <p className="eyebrow">ADMINISTRATOR ACCESS</p>
            <h1 ref={title} tabIndex={-1}>
              관리자 계정 관리
            </h1>
          </div>
          {!verificationRequired && (
            <div className="account-page-links">
              <Button asChild size="lg" variant="outline">
                <Link to={branch ? `/admin/${branch.slug}` : '/admin'}>도장 관리로</Link>
              </Button>
              {session && !moving && !accountMobileHeader && (
                <Button size="lg" variant="outline" onClick={() => void logout()}>
                  로그아웃
                </Button>
              )}
              {!compactHeader && expirySettings}
            </div>
          )}
        </header>
        {moving && <PageSkeleton />}
        {!moving && session?.admin.role === 'super_admin' && (
          <AdminDirectoryPanel
            key={epoch}
            session={session}
            onSelfUncertain={() => setVerificationEpoch(epoch)}
          />
        )}
        {!moving && session?.admin.role !== 'super_admin' && (
          <Card asChild>
            <section className="panel">
              <h2 ref={accessTitle} tabIndex={-1}>
                총관리자 권한이 필요합니다
              </h2>
              <InfoNotice>관리자 등록과 지점 배정은 총관리자가 처리합니다.</InfoNotice>
            </section>
          </Card>
        )}
      </main>
    </>
  )
  return (
    <DashboardExpirySettings
      scopeKey={`${epoch}:${branch?.id}:${location.key}`}
      branch={branch}
      available={showSettings}
    >
      {content}
    </DashboardExpirySettings>
  )
}
