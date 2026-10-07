import { useEffect, useRef, useState } from 'react'
import { kioskSession, type KioskIdentity } from '../services/kioskSession'
import type { Branch } from '../config/branches'
/** 연결 코드는 입력 화면에서만 사용하고 쿠키 설정 후 지우며 실제 출석의 성공으로 표시하지 않는다. */
export function KioskConnection({ branch }: { branch: Branch }) {
  const [credential, setCredential] = useState('')
  const [identity, setIdentity] = useState<KioskIdentity>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const pending = useRef<AbortController | undefined>(undefined)
  useEffect(() => {
    const controller = new AbortController()
    pending.current = controller
    void kioskSession(branch.id, undefined, controller.signal)
      .then((saved) => {
        if (!controller.signal.aborted) setIdentity(saved)
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setError('관리자가 발급한 이 지점의 연결 코드를 입력해주세요.')
      })
      .finally(() => {
        if (pending.current === controller) pending.current = undefined
      })
    return () => pending.current?.abort()
  }, [branch.id])
  return (
    <main className="kiosk-page">
      <section className="kiosk-card">
        <h1>{branch.name} 태블릿 연결</h1>
        {identity && (
          <p role="status">
            {identity.name} 기기 인증을 확인했습니다. 실제 회원 조회·출석 저장은 후속 작업입니다.
          </p>
        )}
        {error && <p role="alert">{error}</p>}
        <form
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
              .catch(() => {
                if (!controller.signal.aborted) {
                  setCredential('')
                  setError(
                    '코드·지점·만료 상태를 확인하거나 관리자에게 새 코드 발급을 요청해주세요.',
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
            <input
              type="password"
              autoComplete="off"
              required
              maxLength={43}
              minLength={43}
              value={credential}
              disabled={busy}
              onChange={(event) => setCredential(event.target.value)}
            />
          </label>
          <button type="submit" disabled={busy}>
            기기 연결
          </button>
        </form>
        <button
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
              .catch(() => {
                if (!controller.signal.aborted)
                  setError('기기 권한이 없거나 연결이 해제됐습니다. 관리자에게 확인해주세요.')
              })
              .finally(() => {
                if (!controller.signal.aborted) setBusy(false)
                if (pending.current === controller) pending.current = undefined
              })
          }}
        >
          현재 기기 권한 다시 확인
        </button>
      </section>
    </main>
  )
}
