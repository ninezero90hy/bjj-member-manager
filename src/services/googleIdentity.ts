const GOOGLE_IDENTITY_SCRIPT = 'https://accounts.google.com/gsi/client'
const SCRIPT_TIMEOUT_MS = 15_000
const LOAD_ERROR = 'Google 로그인 화면을 불러오지 못했습니다. 다시 시도해주세요.'

type GoogleButtonOptions = {
  clientId: string
  nonce: string
  receiveCredential: (credential: string) => void
  rejectCredential: () => void
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function object(value: unknown): Record<string, unknown> | undefined {
  if (!isRecord(value)) return undefined
  return value
}

function identityClient(): Record<string, unknown> | undefined {
  if (!('google' in window)) return undefined
  const google = object(window.google)
  const accounts = object(google?.accounts)
  return object(accounts?.id)
}

let scriptLoading: Promise<void> | undefined

/** Google 공식 SDK를 한 번 불러오며 실패·시간 초과 후 재시도를 허용한다. */
export function loadIdentityScript(): Promise<void> {
  if (identityClient()) return Promise.resolve()
  if (scriptLoading) return scriptLoading
  scriptLoading = new Promise<void>((resolve, reject) => {
    const script = document.createElement('script')
    const finish = (failed: boolean) => {
      clearTimeout(timeout)
      script.onload = null
      script.onerror = null
      if (failed) {
        script.remove()
        reject(new Error(LOAD_ERROR))
        return
      }
      resolve()
    }
    const timeout = setTimeout(() => finish(true), SCRIPT_TIMEOUT_MS)
    script.src = GOOGLE_IDENTITY_SCRIPT
    script.async = true
    script.onload = () => finish(!identityClient())
    script.onerror = () => finish(true)
    document.head.append(script)
  }).catch((error: unknown) => {
    scriptLoading = undefined
    throw error
  })
  return scriptLoading
}

/** 서버 nonce가 담긴 Google 버튼을 표시한다. 취소된 화면의 콜백은 실행하지 않는다. */
export async function renderGoogleSignIn(
  container: HTMLElement,
  options: GoogleButtonOptions,
  signal: AbortSignal,
): Promise<void> {
  await loadIdentityScript()
  if (signal.aborted) return
  const client = identityClient()
  if (typeof client?.initialize !== 'function' || typeof client.renderButton !== 'function')
    throw new Error(LOAD_ERROR)
  client.initialize({
    client_id: options.clientId,
    nonce: options.nonce,
    auto_select: false,
    button_auto_select: false,
    ux_mode: 'popup',
    callback: (response: unknown) => {
      if (signal.aborted) return
      const credential = object(response)?.credential
      if (typeof credential !== 'string' || !credential) {
        options.rejectCredential()
        return
      }
      options.receiveCredential(credential)
    },
  })
  client.renderButton(container, {
    type: 'standard',
    theme: 'outline',
    size: 'large',
    text: 'signin_with',
    locale: 'ko',
  })
}

/** 앱 로그아웃 후 Google 계정의 자동 선택을 해제한다. Google 계정 자체는 로그아웃하지 않는다. */
export function disableGoogleAutoSelect(): void {
  try {
    const client = identityClient()
    if (typeof client?.disableAutoSelect === 'function') client.disableAutoSelect()
  } catch {
    // Google SDK 오류가 앱의 로컬 세션 종료를 막지 않는다.
  }
}
