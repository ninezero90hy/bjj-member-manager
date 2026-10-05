import { createRemoteJWKSet, errors, jwtVerify, type JWTVerifyGetKey } from 'jose'

const GOOGLE_JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs'
const GOOGLE_ISSUERS = ['https://accounts.google.com', 'accounts.google.com']
const GOOGLE_TOKEN_MAX_AGE_SECONDS = 10 * 60
const GOOGLE_CREDENTIAL_MAX_BYTES = 16 * 1024
const GOOGLE_SUB_MAX_LENGTH = 255
const GOOGLE_EMAIL_MAX_LENGTH = 254
const GOOGLE_NAME_MAX_LENGTH = 200
const GOOGLE_NONCE_MAX_LENGTH = 256
const GOOGLE_CLIENT_ID_MAX_LENGTH = 256
const GOOGLE_JWKS_CACHE_MILLISECONDS = 10 * 60 * 1000
const GOOGLE_JWKS_COOLDOWN_MILLISECONDS = 30 * 1000
const GOOGLE_JWKS_TIMEOUT_MILLISECONDS = 5 * 1000
const COMPACT_JWT_PATTERN = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const CONTROL_CHARACTER_PATTERN = /\p{Cc}/u

// 공개 서명 키만 재사용한다. 이 TTL은 Google 응답의 Cache-Control과 별개인 jose 설정이다.
const googleKeySet = createRemoteJWKSet(new URL(GOOGLE_JWKS_URL), {
  cacheMaxAge: GOOGLE_JWKS_CACHE_MILLISECONDS,
  cooldownDuration: GOOGLE_JWKS_COOLDOWN_MILLISECONDS,
  timeoutDuration: GOOGLE_JWKS_TIMEOUT_MILLISECONDS,
})

export type GoogleIdentity = { sub: string; email: string; name: string }

type GoogleVerificationCode = 'GOOGLE_UNAVAILABLE' | 'INVALID_GOOGLE_TOKEN'

/** 토큰 원문과 Google 응답을 노출하지 않고 인증 실패와 공개 키 조회 장애를 구분한다. */
export class GoogleVerificationError extends Error {
  readonly code: GoogleVerificationCode

  constructor(code: GoogleVerificationCode) {
    super(
      code === 'GOOGLE_UNAVAILABLE'
        ? 'Google 인증을 확인할 수 없습니다. 잠시 후 다시 시도해주세요.'
        : 'Google 로그인 정보를 확인해주세요.',
    )
    this.name = 'GoogleVerificationError'
    this.code = code
  }
}

interface GoogleVerifierOptions {
  keySet?: JWTVerifyGetKey
  now?: () => Date
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isBoundedText(value: unknown, maximumLength: number): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= maximumLength &&
    value.trim() === value &&
    !CONTROL_CHARACTER_PATTERN.test(value)
  )
}

function invalidGoogleToken(): never {
  throw new GoogleVerificationError('INVALID_GOOGLE_TOKEN')
}

/** 서명 검증 후에도 외부 claim의 타입·계정 식별자·이번 로그인 nonce를 검사한다. */
function readGoogleIdentity(payload: unknown, clientId: string, nonce: string): GoogleIdentity {
  if (!isRecord(payload)) return invalidGoogleToken()
  if (!isBoundedText(payload.sub, GOOGLE_SUB_MAX_LENGTH)) return invalidGoogleToken()
  if (!isBoundedText(payload.email, GOOGLE_EMAIL_MAX_LENGTH)) return invalidGoogleToken()
  if (!EMAIL_PATTERN.test(payload.email) || payload.email_verified !== true) {
    return invalidGoogleToken()
  }
  if (payload.nonce !== nonce) return invalidGoogleToken()
  if (payload.azp !== undefined && payload.azp !== clientId) return invalidGoogleToken()
  if (
    Array.isArray(payload.aud) &&
    (payload.aud.some((audience) => typeof audience !== 'string') ||
      (payload.aud.length > 1 && payload.azp !== clientId))
  ) {
    return invalidGoogleToken()
  }
  if (
    typeof payload.iat !== 'number' ||
    !Number.isSafeInteger(payload.iat) ||
    typeof payload.exp !== 'number' ||
    !Number.isSafeInteger(payload.exp) ||
    payload.exp <= payload.iat
  ) {
    return invalidGoogleToken()
  }
  if (payload.name === undefined) {
    return { sub: payload.sub, email: payload.email, name: payload.email }
  }
  if (!isBoundedText(payload.name, GOOGLE_NAME_MAX_LENGTH)) return invalidGoogleToken()
  return { sub: payload.sub, email: payload.email, name: payload.name }
}

/** Google 로그인 요청마다 RS256 서명·발급 대상·유효 기간·nonce를 검증한다. */
export function createGoogleVerifier(options: GoogleVerifierOptions = {}) {
  const keySet = options.keySet ?? googleKeySet
  const now = options.now ?? (() => new Date())
  const readSigningKey: JWTVerifyGetKey = async (protectedHeader, token) => {
    try {
      return await keySet(protectedHeader, token)
    } catch (error) {
      if (error instanceof errors.JWKSNoMatchingKey) return invalidGoogleToken()
      throw new GoogleVerificationError('GOOGLE_UNAVAILABLE')
    }
  }

  return async (credential: string, clientId: string, nonce: string): Promise<GoogleIdentity> => {
    if (
      credential.length > GOOGLE_CREDENTIAL_MAX_BYTES ||
      !COMPACT_JWT_PATTERN.test(credential) ||
      !isBoundedText(clientId, GOOGLE_CLIENT_ID_MAX_LENGTH) ||
      !isBoundedText(nonce, GOOGLE_NONCE_MAX_LENGTH)
    ) {
      return invalidGoogleToken()
    }

    try {
      const { payload } = await jwtVerify(credential, readSigningKey, {
        algorithms: ['RS256'],
        issuer: GOOGLE_ISSUERS,
        audience: clientId,
        requiredClaims: ['sub', 'iss', 'aud', 'exp', 'iat', 'nonce', 'email', 'email_verified'],
        maxTokenAge: GOOGLE_TOKEN_MAX_AGE_SECONDS,
        clockTolerance: 0,
        currentDate: now(),
      })
      return readGoogleIdentity(payload, clientId, nonce)
    } catch (error) {
      if (error instanceof GoogleVerificationError) throw error
      return invalidGoogleToken()
    }
  }
}
