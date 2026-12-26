import { EmptyState } from '../components/shared'
import { TruncatedText } from '../components/TruncatedText'
import { AdminMutationFeedback } from '../components/AdminMutationFeedback'
import { InfoNotice } from '../components/InfoNotice'
import { DeviceCredentialPanel } from './DeviceCredentialPanel'
import { AdminActionDialog } from '../components/AdminActionDialog'
import { Button } from '../components/ui/button'
import { Input } from '../components/ui/input'
import { Table } from '../components/ui/table'
import { BusinessStatusBadge } from '../components/ui/badge'
import { AdminPortalActionDialog } from '../components/AdminPortalActionDialog'
import {
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
  type RefObject,
} from 'react'
import { formatKoreanDateTime } from '../domain/dateTime'
import { useBranch } from '../hooks/useBranch'
import { useAdminAuth } from '../hooks/useAdminAuth'
import { useDeviceAdminMutation } from '../hooks/useDeviceAdminMutation'
import { useAdminRouteFetcher } from '../hooks/useAdminRouteFetcher'
import { deviceManagement } from '../services/deviceManagement'
import { settingsRouteSearch } from '../services/settingsRoutes'
import type { DeviceConnectionState, KioskDevice } from '../domain/kioskDevice'

function RevokeDialog({
  busy = false,
  ...props
}: ComponentProps<typeof AdminActionDialog> & {
  openerRef?: RefObject<HTMLButtonElement | null>
  description: ReactNode
  busy?: boolean
}) {
  return <AdminPortalActionDialog kind="alert-dialog" busy={busy} {...props} />
}

function stateDisplay(state: DeviceConnectionState): {
  label: string
  description: string
  tone: ComponentProps<typeof BusinessStatusBadge>['tone']
} {
  if (state.status === 'revoked')
    return { label: '해제됨', description: '등록 기록은 유지 · 출석 불가', tone: 'neutral' }
  if (state.status === 'unissued')
    return {
      label: '미발급',
      description: '연결 코드 없음 · 출석 불가',
      tone: 'info',
    }
  if (state.status === 'connected')
    return { label: '연결됨', description: '현재 코드로 확인된 연결', tone: 'positive' }
  return {
    label: '연결 확인 대기',
    description: state.legacyExpired
      ? '기존 코드 만료 · 새 코드 발급 필요'
      : '코드 발급됨 · 현재 코드로 아직 미확인',
    tone: 'warning',
  }
}
function DeviceAction({
  branchId,
  device,
  connectionState,
  open,
  onClose,
  onSaved,
  onConflictRefresh,
  refreshingConflict,
  conflictRefreshFailed,
  openerRef,
}: {
  branchId: string
  device?: KioskDevice
  connectionState?: DeviceConnectionState
  open: boolean
  onClose: () => void
  onSaved: () => void
  onConflictRefresh: () => void
  refreshingConflict: boolean
  conflictRefreshFailed: boolean
  openerRef: RefObject<HTMLButtonElement | null>
}) {
  const [name, setName] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const mutation = useDeviceAdminMutation(device)
  const ActionDialog = device ? RevokeDialog : AdminActionDialog
  const state = connectionState && stateDisplay(connectionState)
  function closeDialog() {
    onClose()
    if (mutation.refreshRequired) onConflictRefresh()
  }
  function actionLabel() {
    if (device) return '해제 확정'
    return '저장'
  }
  return (
    <ActionDialog
      {...(device ? { openerRef, busy: mutation.busy } : {})}
      open={open}
      title={device ? `${device.name} 해제` : '태블릿 등록'}
      description={
        device ? '출석 태블릿의 연결을 해제합니다.' : '출석에 사용할 태블릿을 등록합니다.'
      }
      closeDisabled={mutation.locked || mutation.busy || refreshingConflict}
      saveUnconfirmed={mutation.saveUnconfirmed}
      onClose={closeDialog}
    >
      <form
        className="registration-form settings-device-form"
        aria-label={device ? '태블릿 해제' : '태블릿 등록'}
        onSubmit={(event) => {
          event.preventDefault()
          if (mutation.locked || !confirmed) return
          void mutation
            .submit((key, csrf, version, signal) =>
              deviceManagement.save(
                branchId,
                device?.id,
                device ? { version: device.version } : { name },
                key,
                csrf,
                version,
                signal,
              ),
            )
            .then((saved) => {
              if (saved) onSaved()
            })
        }}
      >
        {device && state && (
          <dl className="detail-list admin-dialog-details">
            <div>
              <dt>기기 이름</dt>
              <dd>{device.name}</dd>
            </div>
            <div>
              <dt>연결 상태</dt>
              <dd>
                <BusinessStatusBadge tone={state.tone}>{state.label}</BusinessStatusBadge>
              </dd>
            </div>
          </dl>
        )}
        <fieldset className="registration-fields" disabled={mutation.locked}>
          {!device && (
            <label className="form-field-wide">
              기기 이름
              <Input
                required
                maxLength={100}
                value={name}
                onChange={(event) => {
                  setName(event.target.value)
                  setConfirmed(false)
                }}
              />
            </label>
          )}
          {device && (
            <InfoNotice
              id="device-revoke-impact"
              className="settings-revoke-impact form-field-wide"
              tone="warning"
            >
              해제하면 이 태블릿에서 회원 조회와 출석을 할 수 없습니다.
              <br /> 기존 출석 기록은 보존합니다.
            </InfoNotice>
          )}
          <label className="settings-confirmation">
            <input
              type="checkbox"
              required
              checked={confirmed}
              aria-describedby={device ? 'device-revoke-impact' : undefined}
              onChange={(event) => setConfirmed(event.target.checked)}
            />
            {device ? '기기 해제를 확인했습니다' : '등록할 지점과 기기 이름을 확인했습니다'}
          </label>
        </fieldset>
        <AdminMutationFeedback
          mutation={mutation}
          onRetrySaved={onSaved}
          open={open}
          onRefresh={onConflictRefresh}
          refreshing={refreshingConflict}
          refreshFailed={conflictRefreshFailed}
        />
        <div className="admin-action-footer">
          <Button
            size="lg"
            variant="outline"
            type="button"
            disabled={mutation.locked || mutation.busy || refreshingConflict}
            onClick={closeDialog}
          >
            취소
          </Button>
          <Button
            size="lg"
            variant={device ? 'outline' : 'default'}
            className={device ? 'device-danger' : undefined}
            type="submit"
            disabled={mutation.locked || mutation.refreshRequired || !confirmed}
          >
            {actionLabel()}
          </Button>
        </div>
      </form>
    </ActionDialog>
  )
}
type DeviceEditor =
  | { branchId: string; epoch: number; kind: 'register' }
  | { branchId: string; epoch: number; kind: 'credential'; device: KioskDevice }
  | {
      branchId: string
      epoch: number
      kind: 'revoke'
      device: KioskDevice
      state: DeviceConnectionState
    }

/** 업무 종류와 대상 기기의 버전으로 작업 창을 구분한다. */
function editorScope(editor: DeviceEditor): string {
  if (editor.kind === 'register') return `${editor.branchId}:${editor.epoch}:register`
  return `${editor.branchId}:${editor.epoch}:${editor.kind}:${editor.device.id}:${editor.device.version}`
}
/** 현재 관리자 지점의 기기 목록을 읽고 지점 전환 시 이전 요청과 편집을 정리한다. */
export function KioskDevicesPanel() {
  const branch = useBranch()
  const { epoch, mode } = useAdminAuth()
  const [revision, setRevision] = useState(0)
  const [editor, setEditor] = useState<DeviceEditor>()
  const editorOpener = useRef<HTMLButtonElement>(null)
  const [saveResult, setSaveResult] = useState<{ epoch: number; registered: boolean }>()
  const [conflictRefresh, setConflictRefresh] = useState(false)
  const retryPending = useRef(false)
  const retryButton = useRef<HTMLButtonElement>(null)
  const saveNotice = useRef<HTMLParagraphElement>(null)
  const queryKey = settingsRouteSearch({ resource: 'devices', revision })
  const state = useAdminRouteFetcher<Awaited<ReturnType<typeof deviceManagement.list>>>({
    branchId: branch.id,
    href: `/admin/${branch.slug}/settings?${queryKey}`,
    queryKey,
  })
  const result = state.result
  const error = state.error ? '기기 목록을 불러오지 못했습니다. 다시 확인해주세요.' : undefined
  const saved = mode === 'authenticated' && saveResult?.epoch === epoch
  useEffect(() => {
    if (!retryPending.current || state.loading) return
    retryPending.current = false
    if (document.activeElement !== document.body) return
    if (error) retryButton.current?.focus()
    if (result && saved) saveNotice.current?.focus()
  }, [state.loading, error, result, saved])
  function reload(savedAtEpoch: number, registered = false) {
    setEditor(undefined)
    setSaveResult({ epoch: savedAtEpoch, registered })
    setRevision((current) => current + 1)
  }
  const conflictRefreshComplete = conflictRefresh && !state.loading && Boolean(result)
  function refreshAfterConflict() {
    setConflictRefresh(true)
    setRevision((current) => current + 1)
  }
  function openEditor(selected: DeviceEditor) {
    setConflictRefresh(false)
    setSaveResult(undefined)
    setEditor(selected)
  }
  return (
    <section
      className="settings-list settings-devices-list"
      aria-label="출석 태블릿 관리"
      data-dialog-return-scope
    >
      <div className="settings-list-heading">
        <div>
          <h2>출석 태블릿</h2>
        </div>
        <div className="settings-actions">
          <Button
            size="lg"
            variant="default"
            className="settings-device-register"
            disabled={!result}
            onClick={() => openEditor({ branchId: branch.id, epoch, kind: 'register' })}
          >
            태블릿 등록
          </Button>
        </div>
      </div>
      {!conflictRefreshComplete &&
        editor?.branchId === branch.id &&
        editor.epoch === epoch &&
        mode === 'authenticated' &&
        editor.kind === 'credential' && (
          <DeviceCredentialPanel
            key={editorScope(editor)}
            device={editor.device}
            persistenceEnabled={result?.persistenceEnabled === true}
            open
            openerRef={editorOpener}
            onClose={() => setEditor(undefined)}
            onSaved={() => reload(editor.epoch)}
            onConflictRefresh={refreshAfterConflict}
            refreshingConflict={conflictRefresh && state.loading}
            conflictRefreshFailed={conflictRefresh && Boolean(error)}
          />
        )}
      {!conflictRefreshComplete &&
        editor?.branchId === branch.id &&
        editor.epoch === epoch &&
        mode === 'authenticated' &&
        editor.kind !== 'credential' && (
          <DeviceAction
            key={editorScope(editor)}
            branchId={branch.id}
            device={editor.kind === 'revoke' ? editor.device : undefined}
            connectionState={editor.kind === 'revoke' ? editor.state : undefined}
            open
            openerRef={editorOpener}
            onClose={() => setEditor(undefined)}
            onSaved={() => reload(editor.epoch, editor.kind === 'register')}
            onConflictRefresh={refreshAfterConflict}
            refreshingConflict={conflictRefresh && state.loading}
            conflictRefreshFailed={conflictRefresh && Boolean(error)}
          />
        )}
      {saved && (
        <>
          <p ref={saveNotice} role="status" tabIndex={-1} data-dialog-return>
            태블릿 변경이 저장되었습니다.
          </p>
          {saveResult.registered && (
            <InfoNotice>등록한 태블릿의 연결 코드를 발급해주세요.</InfoNotice>
          )}
        </>
      )}
      {error && (
        <div className="form-error" role="alert">
          <p>{error}</p>
          <Button
            size="lg"
            ref={retryButton}
            variant="outline"
            type="button"
            onClick={() => {
              retryPending.current = true
              setRevision((current) => current + 1)
            }}
          >
            목록 다시 조회
          </Button>
        </div>
      )}
      {!error && !result && (
        <p className="settings-list-empty" role="status">
          기기를 불러오는 중입니다.
        </p>
      )}
      {result && !result.devices.length && (
        <EmptyState title="등록된 태블릿이 없습니다.">
          태블릿 등록 후 연결 코드를 발급해 해당 지점 태블릿에서 입력해주세요.
        </EmptyState>
      )}
      <div
        className="table-scroll settings-list-table"
        data-admin-list="settings-devices"
        data-admin-list-fit
        role="region"
        aria-label="출석 태블릿 표 스크롤"
        tabIndex={0}
      >
        <Table aria-label="출석 태블릿 목록">
          <thead>
            <tr>
              <th>기기 이름</th>
              <th>최근 사용</th>
              <th>상태</th>
              <th>연결 안내</th>
              <th>관리</th>
            </tr>
          </thead>
          <tbody>
            {result?.devices.map((device) => {
              const connectionState = result.deviceStates[device.id]
              const state = stateDisplay(connectionState)
              return (
                <tr key={device.id}>
                  <td className="device-name">
                    <strong>
                      <TruncatedText text={device.name} />
                    </strong>
                  </td>
                  <td className="device-last-used">
                    {device.lastUsedAt ? (
                      <>
                        <span className="device-last-used-label" aria-hidden="true">
                          최근 사용{' '}
                        </span>
                        <time dateTime={device.lastUsedAt}>
                          {formatKoreanDateTime(device.lastUsedAt)}
                        </time>
                      </>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td className="device-state">
                    <BusinessStatusBadge tone={state.tone}>{state.label}</BusinessStatusBadge>
                  </td>
                  <td className="device-connection-guidance">
                    <TruncatedText text={state.description} />
                  </td>
                  <td className="device-actions">
                    {device.revokedAt === null && (
                      <div className="settings-actions">
                        <Button
                          size="lg"
                          variant="outline"
                          onClick={(event) => {
                            editorOpener.current = event.currentTarget
                            openEditor({ branchId: branch.id, epoch, kind: 'credential', device })
                          }}
                          aria-label={`${device.name} 연결 코드 발급`}
                        >
                          연결 코드 발급·교체
                        </Button>
                        <Button
                          size="lg"
                          variant="outline"
                          className="device-danger"
                          onClick={(event) => {
                            editorOpener.current = event.currentTarget
                            openEditor({
                              branchId: branch.id,
                              epoch,
                              kind: 'revoke',
                              device,
                              state: connectionState,
                            })
                          }}
                          aria-label={`${device.name} 해제`}
                        >
                          해제
                        </Button>
                      </div>
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </Table>
      </div>
      {result && result.devices.length > 0 && (
        <InfoNotice className="settings-list-help">
          연결됨은 현재 코드의 인증 이력이며 실시간 접속 상태는 아닙니다. 최근 사용은 이전 코드의
          이력을 포함할 수 있습니다.
        </InfoNotice>
      )}
    </section>
  )
}
