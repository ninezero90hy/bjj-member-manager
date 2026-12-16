import { AdminMutationFeedback } from '../components/AdminMutationFeedback'
import { DeviceCredentialPanel } from './DeviceCredentialPanel'
import { AdminActionDialog } from '../components/AdminActionDialog'
import { Button } from '../components/ui/button'
import { Input } from '../components/ui/input'
import { Table } from '../components/ui/table'
import { Badge } from '../components/ui/badge'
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

function stateDisplay(state: DeviceConnectionState) {
  if (state.status === 'revoked')
    return { label: '해제됨', description: '등록 기록은 유지 · 출석 불가', style: 'status-expired' }
  if (state.status === 'unissued')
    return {
      label: '미발급',
      description: '연결 코드 없음 · 출석 불가',
      style: 'status-device-unissued',
    }
  if (state.status === 'connected')
    return { label: '연결됨', description: '현재 코드로 확인된 연결', style: 'status-active' }
  return {
    label: '연결 확인 대기',
    description: state.legacyExpired
      ? '기존 코드 만료 · 새 코드 발급 필요'
      : '코드 발급됨 · 현재 코드로 아직 미확인',
    style: 'status-device-pending',
  }
}
function DeviceAction({
  branchId,
  device,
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
  function actionLabel() {
    if (mutation.locked) return '저장 결과 확인'
    if (device) return '해제 확정'
    return '저장'
  }
  return (
    <ActionDialog
      {...(device ? { openerRef, busy: mutation.busy } : {})}
      open={open}
      title={device ? `${device.name} 해제` : '태블릿 등록'}
      description={
        device ? (
          '해제하면 이 태블릿에서 회원 조회와 출석을 할 수 없습니다. 기존 출석 기록은 보존합니다.'
        ) : (
          <>
            출석에 사용할 태블릿을 등록합니다.
            <br />
            등록 후 연결 코드를 발급해주세요.
          </>
        )
      }
      closeDisabled={mutation.locked || mutation.busy || refreshingConflict}
      onClose={onClose}
    >
      <form
        className="registration-form"
        aria-label={device ? '태블릿 해제' : '태블릿 등록'}
        onSubmit={(event) => {
          event.preventDefault()
          if (!mutation.locked && !confirmed) return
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
        <fieldset className="registration-fields" disabled={mutation.locked}>
          {!device && (
            <label>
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
          <label>
            <input
              type="checkbox"
              required
              checked={confirmed}
              onChange={(event) => setConfirmed(event.target.checked)}
            />
            {device ? '기기 해제를 확인했습니다' : '등록할 지점과 기기 이름을 확인했습니다'}
          </label>
        </fieldset>
        <AdminMutationFeedback
          mutation={mutation}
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
            onClick={onClose}
          >
            취소
          </Button>
          <Button
            size="lg"
            variant={device ? 'outline' : 'default'}
            className={device ? 'device-danger' : undefined}
            type="submit"
            disabled={mutation.busy || mutation.refreshRequired}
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
  | { branchId: string; epoch: number; kind: 'revoke' | 'credential'; device: KioskDevice }

/** 동일한 기기·업무·버전의 창을 다시 열 때만 입력과 요청 확인 상태를 유지한다. */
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
  const [opened, setOpened] = useState(false)
  const editorOpener = useRef<HTMLButtonElement>(null)
  const [savedEpoch, setSavedEpoch] = useState<number>()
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
  const saved = mode === 'authenticated' && savedEpoch === epoch
  useEffect(() => {
    if (!retryPending.current || state.loading) return
    retryPending.current = false
    if (document.activeElement !== document.body) return
    if (error) retryButton.current?.focus()
    if (result && saved) saveNotice.current?.focus()
  }, [state.loading, error, result, saved])
  function reload(savedAtEpoch: number) {
    setOpened(false)
    setEditor(undefined)
    setSavedEpoch(savedAtEpoch)
    setRevision((current) => current + 1)
  }
  const conflictRefreshComplete = conflictRefresh && !state.loading && Boolean(result)
  function refreshAfterConflict() {
    setConflictRefresh(true)
    setRevision((current) => current + 1)
  }
  function openEditor(selected: DeviceEditor) {
    setConflictRefresh(false)
    setSavedEpoch(undefined)
    if (conflictRefreshComplete || !editor || editorScope(editor) !== editorScope(selected))
      setEditor(selected)
    setOpened(true)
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
            open={opened}
            openerRef={editorOpener}
            onClose={() => setOpened(false)}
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
            open={opened}
            openerRef={editorOpener}
            onClose={() => setOpened(false)}
            onSaved={() => reload(editor.epoch)}
            onConflictRefresh={refreshAfterConflict}
            refreshingConflict={conflictRefresh && state.loading}
            conflictRefreshFailed={conflictRefresh && Boolean(error)}
          />
        )}
      {saved && (
        <p ref={saveNotice} role="status" tabIndex={-1} data-dialog-return>
          태블릿 변경이 저장되었습니다.
        </p>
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
        <p className="settings-list-empty">등록된 태블릿이 없습니다.</p>
      )}
      <div
        className="table-scroll settings-list-table"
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
              <th>관리</th>
            </tr>
          </thead>
          <tbody>
            {result?.devices.map((device) => {
              const state = stateDisplay(result.deviceStates[device.id])
              return (
                <tr key={device.id}>
                  <td className="device-name">
                    <strong>{device.name}</strong>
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
                      '사용 이력 없음'
                    )}
                  </td>
                  <td className="device-state">
                    <Badge className={`status-badge ${state.style}`}>{state.label}</Badge>
                    <span className="device-state-description">{state.description}</span>
                  </td>
                  <td className="device-actions">
                    <div className="settings-actions">
                      <Button
                        size="lg"
                        variant="outline"
                        disabled={device.revokedAt !== null}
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
                        disabled={device.revokedAt !== null}
                        onClick={(event) => {
                          editorOpener.current = event.currentTarget
                          openEditor({ branchId: branch.id, epoch, kind: 'revoke', device })
                        }}
                        aria-label={`${device.name} 해제`}
                      >
                        해제
                      </Button>
                    </div>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </Table>
      </div>
      {result && result.devices.length > 0 && (
        <p className="helper-text settings-list-help">
          연결됨은 현재 코드의 인증 이력이며 실시간 접속 상태는 아닙니다. 최근 사용은 이전 코드의
          이력을 포함할 수 있습니다.
        </p>
      )}
      {result && !result.devices.length && (
        <p className="helper-text settings-list-help">
          태블릿 등록 후 연결 코드를 발급해 해당 지점 태블릿에서 입력해주세요.
        </p>
      )}
    </section>
  )
}
