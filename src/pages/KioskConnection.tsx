import { Button } from '../components/ui/button'
import { Card } from '../components/ui/card'
import { Input } from '../components/ui/input'
import { InfoNotice } from '../components/InfoNotice'
import { AdminAuthError } from '../services/adminAuth'
import { ApiUnavailableError } from '../services/apiRequest'
import { RegisteredKiosk } from './RegisteredKiosk'
import { useEffect, useRef, useState } from 'react'
import { kioskSession, type KioskIdentity } from '../services/kioskSession'
import { useKioskActionFocus } from '../hooks/useKioskActionFocus'
import { useKioskCardScale } from '../hooks/useKioskCardScale'
import type { Branch } from '../config/branches'

const CONNECTION_CODE_GUIDE = '관리자가 발급한 이 지점의 연결 코드를 입력해주세요.'

/** 연결 코드는 입력 화면에서만 사용하고 쿠키 설정 후 지우며 등록 기기 조회로 연결하며 실제 출석의 성공으로 표시하지 않는다. */
export function KioskConnection({ branch }: { branch: Branch }) {
  const [credential, setCredential] = useState('')
  const [identity, setIdentity] = useState<KioskIdentity>()
  const cardRef = useKioskCardScale(Boolean(identity))
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const pending = useRef<AbortController | undefined>(undefined)
  const connectionCode = useKioskActionFocus<HTMLInputElement>(
    identity ? 'connected' : 'connection',
    !identity && Boolean(error) && !busy,
  )
  useEffect(() => {
    const controller = new AbortController()
    pending.current = controller
    void kioskSession(branch.id, undefined, controller.signal)
      .then((saved) => {
        if (!controller.signal.aborted) setIdentity(saved)
      })
      .catch((failure: unknown) => {
        if (!controller.signal.aborted)
          setError(
            !(failure instanceof AdminAuthError && [400, 401, 403].includes(failure.status))
              ? new ApiUnavailableError().message
              : CONNECTION_CODE_GUIDE,
          )
      })
      .finally(() => {
        if (pending.current === controller) pending.current = undefined
      })
    return () => pending.current?.abort()
  }, [branch.id])
  const needsConnectionCode = error === CONNECTION_CODE_GUIDE

  return (
    <main
      className="kiosk-page"
      data-kiosk-surface="true"
      data-kiosk-connected={identity ? true : undefined}
    >
      <Card asChild>
        <section className="kiosk-card" ref={cardRef}>
          {!identity && (
            <>
              <h1>{branch.name} 태블릿 연결</h1>
              <p className="sr-only" role="status">
                {error && '태블릿 연결 필요'}
              </p>
            </>
          )}
          {error && (
            <InfoNotice
              id="kiosk-connection-notice"
              className="kiosk-notice"
              tone={needsConnectionCode ? 'info' : 'error'}
              role={needsConnectionCode ? undefined : 'alert'}
            >
              {error}
            </InfoNotice>
          )}
          {identity && (
            <RegisteredKiosk
              key={`${identity.id}:${identity.version}`}
              branch={branch}
              clock={identity.clock}
              onUnauthorized={() => {
                setIdentity(undefined)
                setCredential('')
                setError('기기 연결이 해제됐거나 만료됐습니다. 관리자에게 확인해주세요.')
              }}
            />
          )}
          {!identity && (
            <form
              className="kiosk-connection-form"
              onSubmit={(event) => {
                event.preventDefault()
                if (busy) return
                pending.current?.abort()
                const controller = new AbortController()
                pending.current = controller
                setBusy(true)
                setError('')
                setIdentity(undefined)
                void kioskSession(branch.id, credential, controller.signal)
                  .then((saved) => {
                    if (!controller.signal.aborted) {
                      setIdentity(saved)
                      setCredential('')
                    }
                  })
                  .catch((failure: unknown) => {
                    if (!controller.signal.aborted) {
                      setCredential('')
                      setError(
                        !(
                          failure instanceof AdminAuthError &&
                          [400, 401, 403].includes(failure.status)
                        )
                          ? new ApiUnavailableError().message
                          : '코드·지점·만료 상태를 확인하거나 관리자에게 새 코드 발급을 요청해주세요.',
                      )
                    }
                  })
                  .finally(() => {
                    if (!controller.signal.aborted) setBusy(false)
                    if (pending.current === controller) pending.current = undefined
                  })
              }}
            >
              <label>
                태블릿 연결 코드
                <Input
                  ref={connectionCode}
                  className="kiosk-next-action"
                  type="password"
                  autoComplete="off"
                  required
                  maxLength={43}
                  minLength={43}
                  aria-describedby={error ? 'kiosk-connection-notice' : undefined}
                  value={credential}
                  disabled={busy}
                  onChange={(event) => setCredential(event.target.value)}
                />
              </label>
              <Button className="button button-primary" type="submit" disabled={busy}>
                기기 연결
              </Button>
            </form>
          )}
          {!identity && (
            <div className="kiosk-actions">
              <Button
                variant="outline"
                className="button button-outline"
                type="button"
                disabled={busy}
                onClick={() => {
                  pending.current?.abort()
                  const controller = new AbortController()
                  pending.current = controller
                  setBusy(true)
                  setIdentity(undefined)
                  setError('')
                  void kioskSession(branch.id, undefined, controller.signal)
                    .then((saved) => {
                      if (!controller.signal.aborted) setIdentity(saved)
                    })
                    .catch((failure: unknown) => {
                      if (!controller.signal.aborted)
                        setError(
                          !(
                            failure instanceof AdminAuthError &&
                            [400, 401, 403].includes(failure.status)
                          )
                            ? new ApiUnavailableError().message
                            : '기기 권한이 없거나 연결이 해제됐습니다. 관리자에게 확인해주세요.',
                        )
                    })
                    .finally(() => {
                      if (!controller.signal.aborted) setBusy(false)
                      if (pending.current === controller) pending.current = undefined
                    })
                }}
              >
                현재 기기 권한 다시 확인
              </Button>
            </div>
          )}
        </section>
      </Card>
    </main>
  )
}
