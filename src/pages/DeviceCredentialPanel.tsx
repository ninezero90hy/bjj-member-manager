import { useState } from 'react'
import type { KioskDevice } from '../domain/kioskDevice'
import { newDeviceCredential } from '../domain/kioskDevice'
import { useAdminMutation } from '../hooks/useAdminMutation'
import { deviceManagement } from '../services/deviceManagement'
/** 발급 확인 때 만든 원문을 요청 재확인과 현재 화면에서만 유지하고 닫기·지점 이동 시 폐기한다. */
export function DeviceCredentialPanel({
  device,
  onSaved,
}: {
  device: KioskDevice
  onSaved: () => void
}) {
  const mutation = useAdminMutation()
  const [confirmed, setConfirmed] = useState(false)
  const [credential, setCredential] = useState('')
  const [saved, setSaved] = useState(false)
  if (saved)
    return (
      <section className="settings-editor" aria-label="기기 자격 증명 전달">
        <h3>{device.name} 연결 코드</h3>
        <p className="muted">
          태블릿의 해당 지점 화면에서 입력해주세요. 이 화면을 닫으면 다시 조회할 수 없습니다.
          잃어버리면 새 코드로 교체해주세요. 기존 코드는 즉시 만료되고 새 코드는 발급 후 90일 동안
          유효합니다.
        </p>
        <div className="registration-fields">
          <label>
            태블릿 연결 코드
            <textarea
              className="device-connection-code"
              rows={3}
              readOnly
              value={credential}
              spellCheck={false}
            />
          </label>
        </div>
        <button className="button button-primary" type="button" onClick={onSaved}>
          코드 전달 완료·닫기
        </button>
      </section>
    )
  return (
    <form
      className="settings-editor registration-form"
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
      <h3>{device.name} 연결 코드 발급·교체</h3>
      <p className="muted">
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
      <div className="toolbar">
        <button className="button button-primary" type="submit" disabled={mutation.busy}>
          {mutation.locked ? '같은 발급 요청 다시 확인' : '연결 코드 발급 확정'}
        </button>
        <button
          className="button button-outline"
          type="button"
          disabled={mutation.locked}
          onClick={onSaved}
        >
          닫기
        </button>
      </div>
    </form>
  )
}
