import type { webcrypto } from 'node:crypto'

const SYNTHETIC_KEY_ID = 'synthetic-cpu-probe-v1'
const SYNTHETIC_ISSUER = 'urn:bjj:synthetic-cpu-probe'
const SYNTHETIC_AUDIENCE = 'synthetic-cpu-probe'
const MAX_GOOGLE_PUBLIC_KEYS = 16
const RSA_ALGORITHM = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }

export type RsaPublicJwk = {
  kty: 'RSA'
  n: string
  e: string
  kid: string
  alg: 'RS256'
  use: 'sig'
}

type ProbeToken = {
  signedBytes: Uint8Array<ArrayBuffer>
  signature: Uint8Array<ArrayBuffer>
}

// 로컬에서 생성한 공개키와 합성 서명만 남겼으며 대응하는 개인키는 저장하지 않았다.
export const SYNTHETIC_RSA_PUBLIC_JWK: RsaPublicJwk = {
  kty: 'RSA',
  n: 'ufaxUFD1D4aOvvgIfH_cscHAXaZSeOC0dkHXhAJP95oEOSe7r5KL0d13i7Ag5O1ucAkUqGkpZHnCosvsJqzONFvkQthe-H0DNXeOLGHtma31gVIWxtWpTqocORtmsPn-DV494Ssd0j4UvCd1fntSNS3YBXqXW41-6im1rqaOfcw8pGscYBdvpZRYsaqmzXNaWi7BkNuVHWEk3aNim2jjbzNfcC9DsHZEimWR1ryH-2mW4MIHI9DQoanH8VvMncnISlfdZQRM9pRX1IL0YHDuw--xY95wZ_943WYErrfctqpLxVNdbipKkglcHnc82TnyD0XQwLzZaT23ll2nI49_Qw',
  e: 'AQAB',
  alg: 'RS256',
  use: 'sig',
  kid: SYNTHETIC_KEY_ID,
}

export const SYNTHETIC_JWT =
  'eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCIsImtpZCI6InN5bnRoZXRpYy1jcHUtcHJvYmUtdjEifQ.eyJpc3MiOiJ1cm46YmpqOnN5bnRoZXRpYy1jcHUtcHJvYmUiLCJhdWQiOiJzeW50aGV0aWMtY3B1LXByb2JlIiwic3ViIjoic3ludGhldGljLWV4YW1wbGUiLCJzeW50aGV0aWMiOnRydWV9.DD_MX1fPnQv0zAC-Al7UdS4nXG9KgqmDlLGVp9yQVqv2ms4VhOtD6_H9TT-1vGf-HBRrTjlsHsoJ7jhLXm9wizstWwcc7wwEVwsY7glAeZ15CkrOPk_pthA-ppnEHP48AVdD0VsqKdwe-oyPQ5xZ4x5aQHIsHwNqCdk_gB-kD5mnY9PAKW7-MlYw55b_yiSWYQwnYnpjDgDeOY47aU9W2wQZfZZ7qwf_skWiuxi0TY0Qa0PKAd6KGAkLLStbtkEVPmuJ15UlAh8SPs0x4ISWnfoabBgb1-RTCRHWV0HJD2SKTuZq1yx1kAL7-CHrQeoU16v-OLBVpjqKmCL1AuL7Jw'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function base64UrlBytes(encoded: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]+$/.test(encoded) || encoded.length % 4 === 1)
    throw new RangeError('올바른 base64url 값이 아닙니다.')
  const padded = encoded.replaceAll('-', '+').replaceAll('_', '/')
  const decoded = atob(padded.padEnd(Math.ceil(padded.length / 4) * 4, '='))
  return Uint8Array.from(decoded, (character) => character.charCodeAt(0))
}

function tokenJson(encoded: string): unknown {
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(base64UrlBytes(encoded)))
}

/** 합성 JWT의 형식과 대상만 검사하며 만료·신원·앱 세션을 검증하지 않는다. */
export function parseProbeToken(token: string): ProbeToken {
  const parts = token.split('.')
  const [encodedHeader, encodedPayload, encodedSignature] = parts
  if (parts.length !== 3 || !encodedHeader || !encodedPayload || !encodedSignature)
    throw new RangeError('합성 JWT 형식이 아닙니다.')
  const header = tokenJson(encodedHeader)
  const payload = tokenJson(encodedPayload)
  if (
    !isRecord(header) ||
    header.alg !== 'RS256' ||
    header.typ !== 'JWT' ||
    header.kid !== SYNTHETIC_KEY_ID
  )
    throw new RangeError('합성 RS256 헤더가 아닙니다.')
  if (
    !isRecord(payload) ||
    payload.iss !== SYNTHETIC_ISSUER ||
    payload.aud !== SYNTHETIC_AUDIENCE ||
    payload.synthetic !== true
  )
    throw new RangeError('합성 토큰의 대상이 아닙니다.')
  return {
    signedBytes: new TextEncoder().encode(`${encodedHeader}.${encodedPayload}`),
    signature: base64UrlBytes(encodedSignature),
  }
}

function rsaPublicJwk(value: unknown): RsaPublicJwk {
  if (
    !isRecord(value) ||
    value.kty !== 'RSA' ||
    typeof value.kid !== 'string' ||
    !value.kid ||
    typeof value.n !== 'string' ||
    typeof value.e !== 'string' ||
    (value.alg !== undefined && value.alg !== 'RS256') ||
    (value.use !== undefined && value.use !== 'sig')
  )
    throw new RangeError('RSA 서명 공개키가 아닙니다.')
  if (['d', 'p', 'q', 'dp', 'dq', 'qi', 'oth'].some((field) => field in value))
    throw new RangeError('개인키는 측정에 사용할 수 없습니다.')
  const modulus = base64UrlBytes(value.n)
  const exponent = base64UrlBytes(value.e)
  if (modulus.length < 256 || modulus.length > 1024 || exponent.length === 0)
    throw new RangeError('공개 RSA 키 크기를 확인해주세요.')
  if (value.key_ops !== undefined) {
    const keyOperations: unknown = value.key_ops
    if (
      !Array.isArray(keyOperations) ||
      !keyOperations.length ||
      keyOperations.some((operation: unknown) => operation !== 'verify')
    )
      throw new RangeError('공개키의 검증 용도가 아닙니다.')
  }
  return { kty: 'RSA', n: value.n, e: value.e, kid: value.kid, alg: 'RS256', use: 'sig' }
}

/** 합성 키 또는 Google JWKS의 공개 RSA 키만 검증용 CryptoKey로 가져온다. */
export async function importRsaPublicKey(jwk: unknown): Promise<webcrypto.CryptoKey> {
  return crypto.subtle.importKey('jwk', rsaPublicJwk(jwk), RSA_ALGORITHM, false, ['verify'])
}

/** 합성 토큰의 decode·JSON 검사와 서명 검증 CPU를 측정할 때 사용한다. */
export async function verifySyntheticToken(
  token: string,
  key: webcrypto.CryptoKey,
): Promise<boolean> {
  const decoded = parseProbeToken(token)
  return crypto.subtle.verify(RSA_ALGORITHM, key, decoded.signature, decoded.signedBytes)
}

/** 외부 JWKS를 unknown에서 검증하고 RSA 서명 공개키의 허용 필드만 반환한다. */
export function parseGooglePublicKeys(body: unknown): RsaPublicJwk[] {
  if (
    !isRecord(body) ||
    !Array.isArray(body.keys) ||
    !body.keys.length ||
    body.keys.length > MAX_GOOGLE_PUBLIC_KEYS
  )
    throw new RangeError('공개키 목록을 확인해주세요.')
  const keys: unknown[] = body.keys
  return keys.map(rsaPublicJwk)
}
