import type { D1Database } from '@cloudflare/workers-types'

const AUTH_BODY_BYTES = 20_480
const TOKEN_BYTES = 32

export type AuthEnvironment = {
  DB?: D1Database
  APP_ENV?: string
  PREVIEW_ENABLED?: string
  AUTH_ENABLED?: string
  GOOGLE_CLIENT_ID?: string
  AUTH_ORIGIN?: string
}
export type AuthConfiguration = { clientId: string; origin: string; secure: boolean }

export class AuthError extends Error {
  readonly code: string
  readonly status: number
  constructor(code: string, message: string, status = 400) {
    super(message)
    this.code = code
    this.status = status
  }
}

/** 환경에 명시한 단일 출처와 Google 대상만 사용하며 설정 누락은 닫힌 상태로 처리한다. */
export function authConfiguration(environment: AuthEnvironment): AuthConfiguration {
  if (
    environment.AUTH_ENABLED !== 'true' ||
    !environment.GOOGLE_CLIENT_ID ||
    !environment.AUTH_ORIGIN
  )
    throw new AuthError('AUTH_NOT_CONFIGURED', '관리자 로그인 설정을 확인해주세요.', 503)
  let origin: URL
  try {
    origin = new URL(environment.AUTH_ORIGIN)
  } catch {
    throw new AuthError('AUTH_NOT_CONFIGURED', '관리자 로그인 출처 설정을 확인해주세요.', 503)
  }
  const local =
    (environment.APP_ENV === 'development' || environment.APP_ENV === 'test') &&
    ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname)
  if (
    origin.origin !== environment.AUTH_ORIGIN ||
    (origin.protocol !== 'https:' && !(local && origin.protocol === 'http:'))
  )
    throw new AuthError('AUTH_NOT_CONFIGURED', '관리자 로그인 출처 설정을 확인해주세요.', 503)
  return {
    clientId: environment.GOOGLE_CLIENT_ID,
    origin: origin.origin,
    secure: origin.protocol === 'https:',
  }
}

/** 인증·권한 응답과 실패를 브라우저·중간 캐시에 보관하지 않는다. */
export function authJson(
  body: unknown,
  status = 200,
  headers: Record<string, string> | Headers = {},
) {
  const response = Response.json(body, { status, headers })
  response.headers.set('Cache-Control', 'no-store')
  response.headers.set('X-Content-Type-Options', 'nosniff')
  return response
}

/** 예측 불가능한 브라우저 자격 증명을 생성하며 원문을 DB에 저장하지 않는다. */
export function randomCredential() {
  const bytes = crypto.getRandomValues(new Uint8Array(TOKEN_BYTES))
  return btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '')
}

/** 자격 증명·nonce의 고정 길이 비교값만 D1에 저장한다. */
export async function credentialHash(value: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

type NativeSecretComparison = {
  timingSafeEqual(
    left: ArrayBuffer | ArrayBufferView,
    right: ArrayBuffer | ArrayBufferView,
  ): boolean
}
type SecretComparisonCrypto = typeof crypto.subtle

const CREDENTIAL_HASH_PATTERN = /^[a-f0-9]{64}$/

/** 이미 생성한 SHA-256 해시는 형식을 확인한 뒤 고정 길이 native 비교로 재해싱을 피한다. */
export async function equalCredentialHashes(left: string, right: string): Promise<boolean> {
  if (!CREDENTIAL_HASH_PATTERN.test(left) || !CREDENTIAL_HASH_PATTERN.test(right)) return false
  const subtle = crypto.subtle
  if (!supportsNativeSecretComparison(subtle)) return equalSecret(left, right)
  const encoder = new TextEncoder()
  return subtle.timingSafeEqual(encoder.encode(left), encoder.encode(right))
}

function supportsNativeSecretComparison(
  subtle: SecretComparisonCrypto,
): subtle is SecretComparisonCrypto & NativeSecretComparison {
  return 'timingSafeEqual' in subtle && typeof subtle.timingSafeEqual === 'function'
}

/** 두 문자열을 고정 크기 해시의 native 비교로 확인하고 미지원 런타임은 HMAC을 사용한다. */
export async function equalSecret(left: string, right: string) {
  const encoder = new TextEncoder()
  const leftBytes = encoder.encode(left)
  const rightBytes = encoder.encode(right)
  const subtle = crypto.subtle
  if (supportsNativeSecretComparison(subtle)) {
    const [leftDigest, rightDigest] = await Promise.all([
      crypto.subtle.digest('SHA-256', leftBytes),
      crypto.subtle.digest('SHA-256', rightBytes),
    ])
    return subtle.timingSafeEqual(leftDigest, rightDigest)
  }
  const key = await crypto.subtle.importKey(
    'raw',
    leftBytes,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify'],
  )
  const signature = await crypto.subtle.sign('HMAC', key, leftBytes)
  return crypto.subtle.verify('HMAC', key, signature, rightBytes)
}

/** HTTPS는 host 전용 쿠키를 사용하고 로컬 HTTP에만 개발 쿠키를 허용한다. */
export function authCookie(
  name: string,
  value: string,
  configuration: AuthConfiguration,
  maxAge: number,
) {
  const prefix = configuration.secure ? '__Host-' : ''
  const secure = configuration.secure ? '; Secure' : ''
  return `${prefix}${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`
}

/** 중복 쿠키와 비정상 자격 증명을 거절해 브라우저별 해석 차이를 막는다. */
export function readAuthCookie(request: Request, name: string, configuration: AuthConfiguration) {
  const expected = `${configuration.secure ? '__Host-' : ''}${name}`
  const matches = (request.headers.get('Cookie') ?? '')
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part.startsWith(`${expected}=`))
  if (matches.length !== 1) return undefined
  const value = matches[0].slice(expected.length + 1)
  return /^[A-Za-z0-9_-]{43}$/.test(value) ? value : undefined
}

/** 로그인·쓰기의 출처와 조회의 커스텀 헤더를 확인해 교차 출처 요청을 거절한다. */
export function assertRequestOrigin(request: Request, configuration: AuthConfiguration) {
  const origin = request.headers.get('Origin')
  if (origin !== null && origin !== configuration.origin)
    throw new AuthError('INVALID_ORIGIN', '허용된 화면에서 다시 요청해주세요.', 403)
  if (request.method !== 'GET' && origin !== configuration.origin)
    throw new AuthError('INVALID_ORIGIN', '허용된 화면에서 다시 요청해주세요.', 403)
  if (request.method === 'GET' && request.headers.get('X-Bjj-Request') !== '1')
    throw new AuthError('INVALID_ORIGIN', '허용된 화면에서 다시 요청해주세요.', 403)
  if (request.headers.get('Sec-Fetch-Site') === 'cross-site')
    throw new AuthError('INVALID_ORIGIN', '허용된 화면에서 다시 요청해주세요.', 403)
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** 인증 입력은 스트림 크기를 제한한 뒤 JSON 객체로 검증한다. */
export async function readAuthBody(
  request: Request,
  maximumBytes = AUTH_BODY_BYTES,
): Promise<Record<string, unknown>> {
  if (
    request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json'
  )
    throw new AuthError('INVALID_INPUT', 'JSON 요청이 필요합니다.', 415)
  if (!request.body) throw new AuthError('INVALID_INPUT', '입력값을 확인해주세요.')
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let length = 0
  try {
    for (;;) {
      const next = await reader.read()
      if (next.done) break
      length += next.value.byteLength
      if (length > maximumBytes) {
        await reader.cancel()
        throw new AuthError('INVALID_INPUT', '입력값이 너무 큽니다.', 413)
      }
      chunks.push(next.value)
    }
  } finally {
    reader.releaseLock()
  }
  const bytes = new Uint8Array(length)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  let body: unknown
  try {
    body = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes))
  } catch {
    throw new AuthError('INVALID_INPUT', '입력값을 확인해주세요.')
  }
  if (!isRecord(body)) throw new AuthError('INVALID_INPUT', '입력값을 확인해주세요.')
  return body
}
