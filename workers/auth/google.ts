import { createRemoteJWKSet, errors, jwtVerify, type JWTVerifyGetKey } from 'jose'

const GOOGLE_JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs'
const GOOGLE_ISSUERS = ['https://accounts.google.com', 'accounts.google.com']
const GOOGLE_TOKEN_MAX_AGE_SECONDS = 10 * 60
const GOOGLE_TOKEN_FUTURE_ISSUE_TOLERANCE_SECONDS = 5
const GOOGLE_CREDENTIAL_MAX_BYTES = 16 * 1024
const GOOGLE_SUB_MAX_LENGTH = 255
const GOOGLE_EMAIL_MAX_LENGTH = 254
const GOOGLE_NAME_MAX_LENGTH = 200
const GOOGLE_NONCE_MAX_LENGTH = 256
const GOOGLE_CLIENT_ID_MAX_LENGTH = 256
export const GOOGLE_JWKS_CACHE_MILLISECONDS = 10 * 60 * 1000
const GOOGLE_JWKS_COOLDOWN_MILLISECONDS = 30 * 1000
const GOOGLE_JWKS_TIMEOUT_MILLISECONDS = 5 * 1000
const COMPACT_JWT_PATTERN = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const CONTROL_CHARACTER_PATTERN = /\p{Cc}/u

// 공개 서명 키만 재사용한다. 이 TTL은 Google 응답의 Cache-Control과 별개인 jose 설정이다.
/** 인증과 공개키 수명 probe가 같은 출처·TTL·cooldown 설정을 사용한다. */
export function createGoogleSigningKeySet() {
  return createRemoteJWKSet(new URL(GOOGLE_JWKS_URL), {
    cacheMaxAge: GOOGLE_JWKS_CACHE_MILLISECONDS,
    cooldownDuration: GOOGLE_JWKS_COOLDOWN_MILLISECONDS,
    timeoutDuration: GOOGLE_JWKS_TIMEOUT_MILLISECONDS,
  })
}

const googleKeySet = createGoogleSigningKeySet()

export type GoogleJwksObservation = {
  cacheInstanceId: string
  cacheStateBefore: 'initial' | 'fresh' | 'expired' | 'concurrent'
  freshBefore: boolean
  freshAfter: boolean
  reloadingBefore: boolean
  reloadingAfter: boolean
  hasLoadedBefore: boolean
  hasLoadedAfter: boolean
  lastSuccessfulKeyResolutionAtBefore: number | null
  lastSuccessfulKeyResolutionAtAfter: number | null
  keyResolved: boolean
  concurrent: boolean
}

// 공개 키 캐시 상태만 공유한다. 요청 정보 없이 ID는 첫 계측 요청 안에서 생성한다.
const observedKeyCache: {
  instanceId: string
  activeResolutions: number
  overlapSequence: number
  hasLoaded: boolean
  lastSuccessfulKeyResolutionAt: number | null
} = {
  instanceId: '',
  activeResolutions: 0,
  overlapSequence: 0,
  hasLoaded: false,
  lastSuccessfulKeyResolutionAt: null,
}

/** 별도 개발 probe가 실제 로그인 모듈의 공개키 캐시를 같은 연결 안에서 관측하도록 제공한다. */
export function googleSigningKeyCacheForMeasurement() {
  if (!observedKeyCache.instanceId) observedKeyCache.instanceId = crypto.randomUUID()
  return {
    keySet: googleKeySet,
    cacheInstanceId: observedKeyCache.instanceId,
    recordKeyResolution() {
      observedKeyCache.hasLoaded = true
      observedKeyCache.lastSuccessfulKeyResolutionAt = Date.now()
    },
  }
}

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
  observeJwks?: (observation: GoogleJwksObservation) => void
}

/** 공개 키 캐시 상태만 관측한다. 시각은 마지막 키 선택 성공이며 TTL 시작이나 CPU가 아니다. */
async function resolveObservedSigningKey(
  protectedHeader: Parameters<JWTVerifyGetKey>[0],
  token: Parameters<JWTVerifyGetKey>[1],
  observe: (observation: GoogleJwksObservation) => void,
) {
  if (!observedKeyCache.instanceId) observedKeyCache.instanceId = crypto.randomUUID()
  const freshBefore = googleKeySet.fresh
  const reloadingBefore = googleKeySet.reloading
  const hasLoadedBefore = observedKeyCache.hasLoaded
  const lastSuccessfulKeyResolutionAtBefore = observedKeyCache.lastSuccessfulKeyResolutionAt
  const alreadyActive = observedKeyCache.activeResolutions > 0
  if (alreadyActive) observedKeyCache.overlapSequence += 1
  const overlapSequence = observedKeyCache.overlapSequence
  observedKeyCache.activeResolutions += 1
  let keyResolved = false
  try {
    const key = await googleKeySet(protectedHeader, token)
    keyResolved = true
    observedKeyCache.lastSuccessfulKeyResolutionAt = Date.now()
    return key
  } finally {
    const freshAfter = googleKeySet.fresh
    const reloadingAfter = googleKeySet.reloading
    if (freshAfter || keyResolved) observedKeyCache.hasLoaded = true
    const concurrent =
      alreadyActive ||
      overlapSequence !== observedKeyCache.overlapSequence ||
      reloadingBefore ||
      reloadingAfter
    observedKeyCache.activeResolutions -= 1
    const cacheStateBefore = cacheState()
    try {
      observe({
        cacheInstanceId: observedKeyCache.instanceId,
        cacheStateBefore,
        freshBefore,
        freshAfter,
        reloadingBefore,
        reloadingAfter,
        hasLoadedBefore,
        hasLoadedAfter: observedKeyCache.hasLoaded,
        lastSuccessfulKeyResolutionAtBefore,
        lastSuccessfulKeyResolutionAtAfter: observedKeyCache.lastSuccessfulKeyResolutionAt,
        keyResolved,
        concurrent,
      })
    } catch {
      // 계측 소비자의 오류로 Google 검증 결과를 변경하지 않는다.
    }

    function cacheState(): GoogleJwksObservation['cacheStateBefore'] {
      if (concurrent) return 'concurrent'
      if (freshBefore) return 'fresh'
      if (hasLoadedBefore) return 'expired'
      return 'initial'
    }
  }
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

/** 서명 검증 후 외부 claim의 타입·발급 시각·계정 식별자·이번 로그인 nonce를 검사한다. */
function readGoogleIdentity(
  payload: unknown,
  clientId: string,
  nonce: string,
  currentDate: Date,
): GoogleIdentity {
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
  const ageSeconds = Math.floor(currentDate.getTime() / 1000) - payload.iat
  if (
    ageSeconds > GOOGLE_TOKEN_MAX_AGE_SECONDS ||
    ageSeconds < -GOOGLE_TOKEN_FUTURE_ISSUE_TOLERANCE_SECONDS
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
      if (options.observeJwks && options.keySet === undefined)
        return await resolveObservedSigningKey(protectedHeader, token, options.observeJwks)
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
      const currentDate = now()
      const { payload } = await jwtVerify(credential, readSigningKey, {
        algorithms: ['RS256'],
        issuer: GOOGLE_ISSUERS,
        audience: clientId,
        requiredClaims: ['sub', 'iss', 'aud', 'exp', 'iat', 'nonce', 'email', 'email_verified'],
        clockTolerance: 0,
        currentDate,
      })
      return readGoogleIdentity(payload, clientId, nonce, currentDate)
    } catch (error) {
      if (error instanceof GoogleVerificationError) throw error
      return invalidGoogleToken()
    }
  }
}
