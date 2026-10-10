import { DeviceCredentialPanel } from './DeviceCredentialPanel'
import { AdminActionDialog } from '../components/AdminActionDialog'
import { useEffect, useState } from 'react'
import { formatKoreanDateTime } from '../domain/dateTime'
import { useBranch } from '../hooks/useBranch'
import { useAdminAuth } from '../hooks/useAdminAuth'
import { useAdminMutation } from '../hooks/useAdminMutation'
import { deviceManagement } from '../services/deviceManagement'
import { requiresAdminSessionRefresh } from '../services/adminAuth'
import type { KioskDevice } from '../domain/kioskDevice'
function DeviceAction({
  branchId,
  device,
  open,
  onClose,
  onSaved,
}: {
  branchId: string
  device?: KioskDevice
  open: boolean
  onClose: () => void
  onSaved: () => void
}) {
  const [name, setName] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const mutation = useAdminMutation()
  function actionLabel() {
    if (mutation.locked) return '저장 결과 확인'
    if (device) return '해제 확정'
    return '기기 등록 저장'
  }
  return (
    <AdminActionDialog
      open={open}
      title={device ? `${device.name} 해제` : '태블릿 등록'}
      description={
        device
          ? '이 태블릿의 출석 이용을 중지합니다.'
          : '출석에 사용할 태블릿을 등록합니다. 등록 후 연결 코드를 발급해주세요.'
      }
      closeDisabled={mutation.locked}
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
              <input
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
            <p className="muted">
              해제하면 이 태블릿에서 회원 조회와 출석을 할 수 없습니다. 기존 출석 기록은 보존합니다.
            </p>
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
        {mutation.error && (
          <p className="form-error" role="alert">
            {mutation.error}
          </p>
        )}
        <div className="admin-action-footer">
          <button
            className="button button-outline"
            type="button"
            disabled={mutation.locked}
            onClick={onClose}
          >
            취소
          </button>
          <button
            className={device ? 'button mat-button-danger' : 'button button-primary'}
            type="submit"
            disabled={mutation.busy}
          >
            {actionLabel()}
          </button>
        </div>
      </form>
    </AdminActionDialog>
  )
}
type DeviceEditor =
  | { branchId: string; kind: 'register' }
  | { branchId: string; kind: 'revoke' | 'credential'; device: KioskDevice }

/** 동일한 기기·업무·버전의 창을 다시 열 때만 입력과 요청 확인 상태를 유지한다. */
function editorScope(editor: DeviceEditor): string {
  if (editor.kind === 'register') return `${editor.branchId}:register`
  return `${editor.branchId}:${editor.kind}:${editor.device.id}:${editor.device.version}`
}
/** 현재 관리자 지점의 기기 목록을 읽고 지점 전환 시 이전 요청과 편집을 정리한다. */
export function KioskDevicesPanel() {
  const branch = useBranch()
  const { session, refreshSession } = useAdminAuth()
  const [page, setPage] = useState(1)
  const [revision, setRevision] = useState(0)
  const [editor, setEditor] = useState<DeviceEditor>()
  const [opened, setOpened] = useState(false)
  const key = JSON.stringify([branch.id, session?.admin.version, page, revision])
  const [state, setState] = useState<{
    key: string
    result?: Awaited<ReturnType<typeof deviceManagement.list>>
    error?: string
  }>()
  const result = state?.key === key ? state.result : undefined
  const error = state?.key === key ? state.error : undefined
  useEffect(() => {
    if (!session) return
    const controller = new AbortController()
    void deviceManagement
      .list(branch.id, page, session.admin.version, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setState({ key, result })
      })
      .catch((failure: unknown) => {
        if (controller.signal.aborted) return
        if (requiresAdminSessionRefresh(failure)) {
          void refreshSession()
          return
        }
        setState({ key, error: '기기 목록을 불러오지 못했습니다. 다시 확인해주세요.' })
      })
    return () => controller.abort()
  }, [branch.id, page, key, session, refreshSession])
  function reload() {
    setOpened(false)
    setEditor(undefined)
    setRevision((current) => current + 1)
  }
  function openEditor(selected: DeviceEditor) {
    if (!editor || editorScope(editor) !== editorScope(selected)) setEditor(selected)
    setOpened(true)
  }
  return (
    <section className="settings-list settings-devices-list" aria-label="출석 태블릿 관리">
      <div className="settings-list-heading">
        <div>
          <h2>출석 태블릿</h2>
          <p>등록된 태블릿과 사용 상태를 확인합니다.</p>
        </div>
        <div className="settings-actions">
          <button
            className="button button-primary"
            disabled={!result}
            onClick={() => openEditor({ branchId: branch.id, kind: 'register' })}
          >
            태블릿 등록
          </button>
        </div>
      </div>
      {editor?.branchId === branch.id && editor.kind === 'credential' && (
        <DeviceCredentialPanel
          key={editorScope(editor)}
          device={editor.device}
          open={opened}
          onClose={() => setOpened(false)}
          onSaved={reload}
        />
      )}
      {editor?.branchId === branch.id && editor.kind !== 'credential' && (
        <DeviceAction
          key={editorScope(editor)}
          branchId={branch.id}
          device={editor.kind === 'revoke' ? editor.device : undefined}
          open={opened}
          onClose={() => setOpened(false)}
          onSaved={reload}
        />
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {!error && !result && (
        <p className="settings-list-empty" role="status">
          기기를 불러오는 중입니다.
        </p>
      )}
      {result && !result.devices.length && (
        <p className="settings-list-empty">등록된 태블릿이 없습니다.</p>
      )}
      <div className="table-scroll settings-list-table">
        <table aria-label="출석 태블릿 목록">
          <thead>
            <tr>
              <th>기기 이름</th>
              <th>최근 사용</th>
              <th>상태</th>
              <th>관리</th>
            </tr>
          </thead>
          <tbody>
            {result?.devices.map((device) => (
              <tr key={device.id}>
                <td>
                  <strong>{device.name}</strong>
                </td>
                <td>
                  {device.lastUsedAt ? formatKoreanDateTime(device.lastUsedAt) : '사용 이력 없음'}
                </td>
                <td>
                  <span
                    className={
                      device.revokedAt
                        ? 'status-badge status-expired'
                        : 'status-badge status-active'
                    }
                  >
                    {device.revokedAt ? '해제됨' : '등록됨'}
                  </span>
                </td>
                <td>
                  <div className="settings-actions">
                    <button
                      className="button button-outline"
                      disabled={device.revokedAt !== null}
                      onClick={() =>
                        openEditor({ branchId: branch.id, kind: 'credential', device })
                      }
                      aria-label={`${device.name} 연결 코드 발급`}
                    >
                      연결 코드 발급·교체
                    </button>
                    <button
                      className="button button-outline mat-button-danger"
                      disabled={device.revokedAt !== null}
                      onClick={() => openEditor({ branchId: branch.id, kind: 'revoke', device })}
                      aria-label={`${device.name} 해제`}
                    >
                      해제
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <nav className="pagination settings-list-pagination" aria-label="기기 목록 페이지">
        <button
          className="button button-outline"
          disabled={!result || page === 1}
          onClick={() => {
            setPage(page - 1)
          }}
          aria-label="이전 기기 페이지"
        >
          이전
        </button>
        <span className="pagination-current" aria-current="page">
          {page}페이지
        </span>
        <button
          className="button button-outline"
          disabled={!result?.hasMore}
          onClick={() => {
            setPage(page + 1)
          }}
          aria-label="다음 기기 페이지"
        >
          다음
        </button>
      </nav>
      <p className="helper-text settings-list-help">
        기기를 등록한 뒤 연결 코드를 발급하고 해당 지점 태블릿 화면에서 입력해주세요. 연결된
        태블릿에서 회원 조회와 출석을 처리할 수 있습니다.
      </p>
    </section>
  )
}
