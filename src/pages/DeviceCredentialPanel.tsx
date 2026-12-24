import { InfoNotice } from '../components/InfoNotice'
import { AdminMutationFeedback } from '../components/AdminMutationFeedback'
import { useEffect, useRef, useState, type RefObject } from 'react'
import { CircleAlert } from 'lucide-react'
import { AdminPortalActionDialog } from '../components/AdminPortalActionDialog'
import { Alert } from '../components/ui/alert'
import { Button } from '../components/ui/button'
import { Textarea } from '../components/ui/textarea'
import { formatKoreanDateTime } from '../domain/dateTime'
import type { KioskDevice } from '../domain/kioskDevice'
import { newDeviceCredential } from '../domain/kioskDevice'
import { useAdminAuth } from '../hooks/useAdminAuth'
import { useDeviceAdminMutation } from '../hooks/useDeviceAdminMutation'
import { deviceManagement } from '../services/deviceManagement'

const PERSISTENT_CONNECTION = '관리자가 해제하거나 코드를 교체할 때까지 유지됩니다.'
const TRANSITION_CONNECTION = `지속 연결 전환 전에는 발급 후 90일 제한이 적용됩니다. 전환을 완료하면 연결은 ${PERSISTENT_CONNECTION} 전환 시점에 유효한 기존 코드에도 적용됩니다.`

/** 발급 확인 때 만든 원문을 요청 재확인과 현재 화면에서만 유지하고 닫기·지점 이동 시 폐기한다. */
export function DeviceCredentialPanel({
  device,
  persistenceEnabled,
  open,
  onClose,
  onSaved,
  onConflictRefresh,
  refreshingConflict,
  conflictRefreshFailed,
  openerRef,
}: {
  device: KioskDevice
  persistenceEnabled: boolean
  open: boolean
  onClose: () => void
  onSaved: () => void
  onConflictRefresh: () => void
  refreshingConflict: boolean
  conflictRefreshFailed: boolean
  openerRef: RefObject<HTMLButtonElement | null>
}) {
  const { session } = useAdminAuth()
  const adminVersion = session?.admin.version
  const mutation = useDeviceAdminMutation(device)
  const [confirmed, setConfirmed] = useState(false)
  const [credential, setCredential] = useState('')
  const [saved, setSaved] = useState(false)
  const [deliveryDetails, setDeliveryDetails] = useState<{
    persistenceEnabled: boolean
    expiresAt: string | null
  }>()
  const [codeReplaced, setCodeReplaced] = useState(false)
  const [copyResult, setCopyResult] = useState<'copied' | 'failed'>()
  const connectionCode = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    if (!open || !saved) return
    connectionCode.current?.focus({ preventScroll: true })
  }, [open, saved])
  useEffect(() => {
    if (!open || !saved || persistenceEnabled || adminVersion === undefined) return
    const controller = new AbortController()
    void deviceManagement
      .list(device.branchId, adminVersion, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return
        const current = result.devices.find(({ id }) => id === device.id)
        if (!current) return
        const issuedVersion = device.version + 1
        if (current.revokedAt || current.version > issuedVersion) {
          setCodeReplaced(true)
          setCredential('')
          return
        }
        if (current.version !== issuedVersion) return
        setDeliveryDetails({
          persistenceEnabled: result.persistenceEnabled,
          expiresAt: current.credentialExpiresAt,
        })
      })
      .catch(() => {
        // 추가 조회가 실패해도 확인된 연결 코드와 전환 안내를 계속 표시한다.
      })
    return () => controller.abort()
  }, [open, saved, persistenceEnabled, adminVersion, device.branchId, device.id, device.version])
  const persistent = persistenceEnabled || deliveryDetails?.persistenceEnabled === true
  const expiresAt = persistent ? null : deliveryDetails?.expiresAt
  function closeDialog() {
    if (mutation.locked) return
    setCredential('')
    if (saved) {
      onSaved()
      return
    }
    onClose()
    if (mutation.refreshRequired) onConflictRefresh()
  }
  async function copyCode() {
    try {
      await navigator.clipboard.writeText(credential)
      setCopyResult('copied')
    } catch {
      connectionCode.current?.focus()
      connectionCode.current?.select()
      setCopyResult('failed')
    }
  }
  function renderContent() {
    if (saved && codeReplaced)
      return (
        <>
          <InfoNotice role="status" tone="warning">
            이 코드는 다시 교체됐거나 기기가 해제됐습니다.
            <br /> 목록에서 상태를 확인해 주세요.
          </InfoNotice>
          <div className="admin-action-footer">
            <Button size="lg" type="button" onClick={closeDialog}>
              닫기
            </Button>
          </div>
        </>
      )
    if (saved)
      return (
        <section className="device-credential-receipt" aria-label="기기 자격 증명 전달">
          <dl className="detail-list admin-dialog-details">
            <div>
              <dt>기기 이름</dt>
              <dd>{device.name}</dd>
            </div>
            <div>
              <dt>연결 조건</dt>
              <dd>{persistent ? PERSISTENT_CONNECTION : TRANSITION_CONNECTION}</dd>
            </div>
            {expiresAt && (
              <div>
                <dt>만료 시각</dt>
                <dd>
                  <time dateTime={expiresAt}>{formatKoreanDateTime(expiresAt)}</time>
                </dd>
              </div>
            )}
          </dl>
          <Alert className="device-credential-warning">
            <CircleAlert size={20} aria-hidden="true" />
            <span>이 화면을 닫으면 연결 코드를 다시 조회할 수 없습니다.</span>
          </Alert>
          <div className="device-credential-copy">
            <label className="registration-fields">
              태블릿 연결 코드
              <Textarea
                ref={connectionCode}
                className="device-connection-code"
                rows={2}
                readOnly
                value={credential}
                spellCheck={false}
              />
            </label>
            <Button size="lg" variant="outline" type="button" onClick={() => void copyCode()}>
              복사
            </Button>
          </div>
          <div role="status" className="device-copy-status">
            {copyResult === 'copied' && (
              <InfoNotice tone="success">연결 코드를 복사했습니다.</InfoNotice>
            )}
            {copyResult === 'failed' && (
              <InfoNotice tone="warning">
                자동으로 복사하지 못했습니다.
                <br /> 선택된 코드를 직접 복사해주세요.
              </InfoNotice>
            )}
          </div>
          <section
            className="device-credential-guide"
            aria-labelledby="device-credential-guide-title"
          >
            <h3 id="device-credential-guide-title">이렇게 진행해주세요</h3>
            <ol>
              <li>태블릿에 해당 지점의 출석 URL을 저장하고 화면을 엽니다.</li>
              <li>연결 코드를 입력해 등록된 태블릿을 연결합니다.</li>
            </ol>
          </section>
          <section
            className="device-credential-guide"
            aria-labelledby="device-credential-notes-title"
          >
            <h3 id="device-credential-notes-title">꼭 확인해주세요</h3>
            <ul>
              <li>코드를 교체하면 기존 코드는 즉시 무효가 되며 새 코드를 입력해야 합니다.</li>
              <li>태블릿의 쿠키를 삭제하면 코드를 다시 입력해 연결해야 합니다.</li>
              <li>태블릿을 분실하면 관리자가 해당 기기를 해제해주세요.</li>
            </ul>
          </section>
          <div className="admin-action-footer">
            <Button size="lg" variant="default" type="button" onClick={closeDialog}>
              코드 전달 완료·닫기
            </Button>
          </div>
        </section>
      )
    return (
      <form
        className="registration-form"
        aria-label="기기 자격 증명 발급"
        onSubmit={(event) => {
          event.preventDefault()
          if (mutation.locked) return
          if (!confirmed) return
          const token = newDeviceCredential()
          setCredential(token)
          void mutation
            .submit((key, csrf, version, signal) =>
              deviceManagement.rotate(
                device.branchId,
                device.id,
                { version: device.version, credential: token },
                key,
                csrf,
                version,
                signal,
              ),
            )
            .then((saved) => {
              if (saved) setSaved(true)
            })
        }}
      >
        <label className="settings-confirmation">
          <input
            type="checkbox"
            required
            disabled={mutation.locked}
            checked={confirmed}
            onChange={(event) => setConfirmed(event.target.checked)}
          />
          기기와 기존 코드 교체를 확인했습니다
        </label>
        <AdminMutationFeedback
          mutation={mutation}
          onRetrySaved={() => setSaved(true)}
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
            variant="default"
            type="submit"
            disabled={mutation.locked || mutation.refreshRequired || !confirmed}
          >
            연결 코드 발급 확정
          </Button>
        </div>
      </form>
    )
  }
  function dialogDescription() {
    if (codeReplaced) return '목록에서 기기의 최신 연결 상태를 확인해 주세요.'
    if (saved) return `${device.name}에 연결 코드를 입력해주세요.`
    return '기존 코드를 사용하는 태블릿은 즉시 연결이 해제됩니다. 새 코드를 해당 태블릿에 직접 전달해주세요.'
  }

  return (
    <AdminPortalActionDialog
      kind="dialog"
      open={open}
      openerRef={openerRef}
      title={saved ? '연결 코드 전달' : `${device.name} 연결 코드 발급·교체`}
      description={dialogDescription()}
      closeDisabled={mutation.locked || mutation.busy || refreshingConflict}
      saveUnconfirmed={mutation.saveUnconfirmed}
      busy={mutation.busy}
      onClose={closeDialog}
    >
      {renderContent()}
    </AdminPortalActionDialog>
  )
}
