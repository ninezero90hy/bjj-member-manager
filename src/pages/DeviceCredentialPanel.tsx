import { useEffect, useRef, useState, type RefObject } from 'react'
import { CircleAlert } from 'lucide-react'
import { AdminPortalActionDialog } from '../components/AdminPortalActionDialog'
import { Alert } from '../components/ui/alert'
import { Button } from '../components/ui/button'
import { Textarea } from '../components/ui/textarea'
import type { KioskDevice } from '../domain/kioskDevice'
import { newDeviceCredential } from '../domain/kioskDevice'
import { useAdminMutation } from '../hooks/useAdminMutation'
import { deviceManagement } from '../services/deviceManagement'
/** 발급 확인 때 만든 원문을 요청 재확인과 현재 화면에서만 유지하고 닫기·지점 이동 시 폐기한다. */
export function DeviceCredentialPanel({
  device,
  persistenceEnabled,
  open,
  onClose,
  onSaved,
  openerRef,
}: {
  device: KioskDevice
  persistenceEnabled: boolean
  open: boolean
  onClose: () => void
  onSaved: () => void
  openerRef: RefObject<HTMLButtonElement | null>
}) {
  const mutation = useAdminMutation()
  const [confirmed, setConfirmed] = useState(false)
  const [credential, setCredential] = useState('')
  const [saved, setSaved] = useState(false)
  const connectionCode = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    if (!open || !saved) return
    connectionCode.current?.focus({ preventScroll: true })
  }, [open, saved])
  function closeDialog() {
    if (mutation.locked) return
    setCredential('')
    if (saved) {
      onSaved()
      return
    }
    onClose()
  }
  function renderContent() {
    if (saved)
      return (
        <section className="device-credential-receipt" aria-label="기기 자격 증명 전달">
          <Alert className="device-credential-warning">
            <CircleAlert size={20} aria-hidden="true" />
            <span>이 화면을 닫으면 연결 코드를 다시 조회할 수 없습니다.</span>
          </Alert>
          <div className="registration-fields">
            <label>
              태블릿 연결 코드
              <Textarea
                ref={connectionCode}
                className="device-connection-code"
                rows={3}
                readOnly
                value={credential}
                spellCheck={false}
              />
            </label>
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
              {persistenceEnabled && (
                <li>연결은 관리자가 해제하거나 코드를 교체할 때까지 유지됩니다.</li>
              )}
              {!persistenceEnabled && (
                <li>
                  지속 연결 전환 전에는 발급 후 90일 제한이 적용됩니다. 전환을 완료하면 연결은
                  관리자가 해제하거나 코드를 교체할 때까지 유지됩니다. 전환 시점에 유효한 기존
                  코드에도 적용됩니다.
                </li>
              )}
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
          if (mutation.locked) {
            void mutation.submit().then((saved) => {
              if (saved) setSaved(true)
            })
            return
          }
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
        <p className="helper-text">
          기존 코드를 사용하는 태블릿은 즉시 연결이 해제됩니다. 새 코드를 해당 태블릿에 직접
          전달해주세요.
        </p>
        <label>
          <input
            type="checkbox"
            required
            disabled={mutation.locked}
            checked={confirmed}
            onChange={(event) => setConfirmed(event.target.checked)}
          />
          기기와 기존 코드 교체를 확인했습니다
        </label>
        {mutation.error && (
          <p className="form-error" role="alert">
            {mutation.error}
          </p>
        )}
        <div className="admin-action-footer">
          <Button
            size="lg"
            variant="outline"
            type="button"
            disabled={mutation.locked}
            onClick={closeDialog}
          >
            취소
          </Button>
          <Button size="lg" variant="default" type="submit" disabled={mutation.busy}>
            {mutation.locked ? '저장 결과 확인' : '연결 코드 발급 확정'}
          </Button>
        </div>
      </form>
    )
  }
  return (
    <AdminPortalActionDialog
      kind="dialog"
      open={open}
      openerRef={openerRef}
      title={saved ? '연결 코드 전달' : `${device.name} 연결 코드 발급·교체`}
      description={
        saved
          ? `${device.name}에 연결 코드를 입력해주세요.`
          : '선택한 태블릿에 사용할 새 연결 코드를 발급합니다.'
      }
      closeDisabled={mutation.locked}
      busy={mutation.busy}
      onClose={closeDialog}
    >
      {renderContent()}
    </AdminPortalActionDialog>
  )
}
