import type { webcrypto } from 'node:crypto'
import {
  importRsaPublicKey,
  parseGooglePublicKeys,
  SYNTHETIC_JWT,
  SYNTHETIC_RSA_PUBLIC_JWK,
  verifySyntheticToken,
} from './auth-probe.ts'

const GOOGLE_PUBLIC_KEYS_URL = 'https://www.googleapis.com/oauth2/v3/certs'
const GOOGLE_PUBLIC_KEYS_TIMEOUT_MS = 10_000
const MAX_PUBLIC_KEYS_RESPONSE_BYTES = 64 * 1024

type ProbeScenario = 'baseline' | 'cold' | 'warm' | 'google-keys-refresh'
type ProbeResponse = {
  scenario: ProbeScenario | 'unknown'
  synthetic: true
  verified?: boolean
  imported?: boolean
  keyCount?: number
}
type PublicKeysStage = 'fetch' | 'read' | 'validate' | 'import'

const PUBLIC_KEYS_ERROR_NAMES = new Set([
  'Error',
  'TypeError',
  'RangeError',
  'SyntaxError',
  'AbortError',
  'TimeoutError',
  'DataError',
  'NotSupportedError',
  'OperationError',
])
const PUBLIC_KEYS_CONTENT_TYPES = new Set([
  'application/json',
  'text/plain',
  'text/html',
  'application/octet-stream',
])

// 요청·토큰·Google 응답을 저장하지 않고 고정된 합성 공개키만 isolate 안에서 재사용한다.
const syntheticKeyCache = new Map<string, webcrypto.CryptoKey>()

function scenarioForPath(path: string): ProbeScenario | undefined {
  if (path === '/baseline') return 'baseline'
  if (path === '/cold') return 'cold'
  if (path === '/warm') return 'warm'
  if (path === '/google-keys-refresh') return 'google-keys-refresh'
}

function jsonResponse(body: ProbeResponse, status = 200, headers: Record<string, string> = {}) {
  return Response.json(body, {
    status,
    headers: { 'Cache-Control': 'no-store', ...headers },
  })
}

async function publicKeysJson(response: Response): Promise<unknown> {
  if (!response.ok || !response.body) throw new Error('공개키 응답을 확인할 수 없습니다.')
  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let responseBytes = 0
  let responseText = ''
  try {
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) break
      responseBytes += chunk.value.byteLength
      if (responseBytes > MAX_PUBLIC_KEYS_RESPONSE_BYTES) {
        await reader.cancel()
        throw new Error('공개키 응답 크기를 초과했습니다.')
      }
      responseText += decoder.decode(chunk.value, { stream: true })
    }
    responseText += decoder.decode()
    return JSON.parse(responseText)
  } finally {
    reader.releaseLock()
  }
}

function publicKeysFailureReason(error: unknown): string {
  if (!(error instanceof Error)) return 'other'
  const message = error.message.toLowerCase()
  if (message.includes('cache')) return 'cache_option'
  if (message.includes('redirect')) return 'redirect_option'
  if (message.includes('abortsignal')) return 'abort_signal'
  if (message.includes('timeout')) return 'timeout'
  if (message.includes('fetch')) return 'fetch'
  return 'other'
}

/** 공개키 갱신 실패는 단계와 고정 분류만 기록하고 원문을 로그에 남기지 않는다. */
async function refreshGooglePublicKeys(): Promise<number> {
  let stage: PublicKeysStage = 'fetch'
  let upstreamStatus: number | undefined
  let contentType: string | undefined
  try {
    const response = await fetch(GOOGLE_PUBLIC_KEYS_URL, {
      headers: { Accept: 'application/json' },
      cache: 'no-store',
      redirect: 'manual',
      signal: AbortSignal.timeout(GOOGLE_PUBLIC_KEYS_TIMEOUT_MS),
    })
    upstreamStatus = response.status
    const receivedType = response.headers.get('Content-Type')?.split(';')[0]?.trim().toLowerCase()
    contentType =
      receivedType && PUBLIC_KEYS_CONTENT_TYPES.has(receivedType) ? receivedType : 'other'
    stage = 'read'
    const body = await publicKeysJson(response)
    stage = 'validate'
    const keys = parseGooglePublicKeys(body)
    stage = 'import'
    for (const key of keys) await importRsaPublicKey(key)
    return keys.length
  } catch (error: unknown) {
    const errorName =
      error instanceof Error && PUBLIC_KEYS_ERROR_NAMES.has(error.name) ? error.name : 'OtherError'
    console.warn({
      scenario: 'google-keys-refresh',
      synthetic: true,
      stage,
      errorName,
      reason: publicKeysFailureReason(error),
      upstreamStatus,
      contentType,
    })
    throw error
  }
}

async function measureScenario(scenario: ProbeScenario): Promise<ProbeResponse> {
  if (scenario === 'baseline') return { scenario, synthetic: true }
  if (scenario === 'google-keys-refresh') {
    const keyCount = await refreshGooglePublicKeys()
    return { scenario, synthetic: true, keyCount }
  }
  if (scenario === 'cold') {
    const key = await importRsaPublicKey(SYNTHETIC_RSA_PUBLIC_JWK)
    const verified = await verifySyntheticToken(SYNTHETIC_JWT, key)
    return { scenario, synthetic: true, verified, imported: true }
  }
  const cachedKey = syntheticKeyCache.get(SYNTHETIC_RSA_PUBLIC_JWK.kid)
  const key = cachedKey ?? (await importRsaPublicKey(SYNTHETIC_RSA_PUBLIC_JWK))
  if (!cachedKey) syntheticKeyCache.set(SYNTHETIC_RSA_PUBLIC_JWK.kid, key)
  const verified = await verifySyntheticToken(SYNTHETIC_JWT, key)
  return { scenario, synthetic: true, verified, imported: !cachedKey }
}

export default {
  /** 인증·업무 API와 분리된 고정 공개키 측정 경로만 제공한다. */
  async fetch(request: Request): Promise<Response> {
    const scenario = scenarioForPath(new URL(request.url).pathname)
    if (!scenario) return jsonResponse({ scenario: 'unknown', synthetic: true }, 404)
    if (request.method !== 'GET')
      return jsonResponse({ scenario, synthetic: true }, 405, { Allow: 'GET' })
    try {
      return jsonResponse(await measureScenario(scenario))
    } catch {
      return jsonResponse({ scenario, synthetic: true }, 503)
    }
  },
}
