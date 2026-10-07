import { DeviceCredentialPanel } from './DeviceCredentialPanel'
import { useEffect, useState } from 'react'
import { useBranch } from '../hooks/useBranch'
import { useAdminAuth } from '../hooks/useAdminAuth'
import { useAdminMutation } from '../hooks/useAdminMutation'
import { deviceManagement } from '../services/deviceManagement'
import { requiresAdminSessionRefresh } from '../services/adminAuth'
import type { KioskDevice } from '../domain/kioskDevice'
function DeviceAction({
  branchId,
  device,
  onSaved,
}: {
  branchId: string
  device?: KioskDevice
  onSaved: () => void
}) {
  const [name, setName] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const mutation = useAdminMutation()
  function actionLabel() {
    if (mutation.locked) return '같은 요청 다시 확인'
    if (device) return '해제 확정'
    return '기기 등록 저장'
  }
  return (
    <form
      className="settings-editor"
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
      <h3>{device ? `${device.name} 해제` : '태블릿 등록'}</h3>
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
            해제 후 기존 기기 자격 증명은 사용할 수 없습니다. 기록은 보존합니다.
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
      <div className="toolbar">
        <button className="button button-primary" type="submit" disabled={mutation.busy}>
          {actionLabel()}
        </button>
        <button
          className="button button-outline"
          type="button"
          disabled={mutation.locked}
          onClick={onSaved}
        >
          닫고 최신 목록 확인
        </button>
      </div>
    </form>
  )
}
/** 현재 관리자 지점의 기기 목록을 읽고 지점 전환 시 이전 요청과 편집을 정리한다. */
export function KioskDevicesPanel() {
  const branch = useBranch()
  const { session, refreshSession } = useAdminAuth()
  const [page, setPage] = useState(1)
  const [revision, setRevision] = useState(0)
  const [editor, setEditor] = useState<{
    branchId: string
    device?: KioskDevice
    credential?: boolean
  }>()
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
    setEditor(undefined)
    setRevision(revision + 1)
  }
  return (
    <section className="panel settings-panel" aria-label="출석 태블릿 관리">
      <div className="section-heading">
        <h2>출석 태블릿</h2>
        <div className="settings-actions">
          <button
            className="button button-primary"
            disabled={!result}
            onClick={() => setEditor({ branchId: branch.id })}
          >
            태블릿 등록
          </button>
          <button className="button button-outline" onClick={reload}>
            기기 목록 다시 불러오기
          </button>
        </div>
      </div>
      {editor?.branchId === branch.id && editor.credential && editor.device && (
        <DeviceCredentialPanel
          key={`${branch.id}:${editor.device.id}:${revision}`}
          device={editor.device}
          onSaved={reload}
        />
      )}
      {editor?.branchId === branch.id && !editor.credential && (
        <DeviceAction
          key={`${branch.id}:${editor.device?.id ?? 'new'}:${revision}`}
          branchId={branch.id}
          device={editor.device}
          onSaved={reload}
        />
      )}
      {error && <p role="alert">{error}</p>}
      {!error && !result && <p role="status">기기를 불러오는 중입니다.</p>}
      {result && !result.devices.length && <p>등록된 태블릿이 없습니다.</p>}
      <div className="table-scroll">
        <table>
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
                <td>{device.name}</td>
                <td>{device.lastUsedAt ?? '사용 이력 없음'}</td>
                <td>{device.revokedAt ? '해제됨' : '등록됨'}</td>
                <td>
                  <div className="settings-actions">
                    <button
                      className="button button-outline"
                      disabled={device.revokedAt !== null}
                      onClick={() => setEditor({ branchId: branch.id, device, credential: true })}
                      aria-label={`${device.name} 연결 코드 발급`}
                    >
                      연결 코드 발급·교체
                    </button>
                    <button
                      className="button button-outline"
                      disabled={device.revokedAt !== null}
                      onClick={() => setEditor({ branchId: branch.id, device })}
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
      <nav className="pagination" aria-label="기기 목록 페이지">
        <button
          className="button button-outline"
          disabled={!result || page === 1}
          onClick={() => {
            setEditor(undefined)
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
            setEditor(undefined)
            setPage(page + 1)
          }}
          aria-label="다음 기기 페이지"
        >
          다음
        </button>
      </nav>
      <p className="helper-text">
        기기를 등록한 뒤 연결 코드를 발급하고 해당 지점 태블릿 화면에서 입력해주세요. 연결된
        태블릿에서 회원 조회와 출석을 처리할 수 있습니다.
      </p>
    </section>
  )
}
