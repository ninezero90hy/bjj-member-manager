import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  SYNTHETIC_JWT,
  SYNTHETIC_RSA_PUBLIC_JWK,
  importRsaPublicKey,
  parseGooglePublicKeys,
  parseProbeToken,
  verifySyntheticToken,
} from './auth-probe.ts'

const PROBE_ORIGIN = 'https://synthetic-probe.example'
const GOOGLE_PUBLIC_KEYS_URL = 'https://www.googleapis.com/oauth2/v3/certs'

/** 서명은 유지하고 진단용 토큰의 한 구간만 바꾼다. */
function replaceTokenSegment(index: number, replacement: string): string {
  const segments = SYNTHETIC_JWT.split('.')
  if (segments.length !== 3) {
    throw new Error('가상 JWT fixture의 구간 수가 잘못됐습니다.')
  }

  return segments
    .map((segment, segmentIndex) => (segmentIndex === index ? replacement : segment))
    .join('.')
}

/** 토큰 JSON을 unknown에서 확인해 나머지 진단 claims를 보존한다. */
function tokenObject(index: number): Record<string, unknown> {
  const segment = SYNTHETIC_JWT.split('.')[index]
  if (!segment) {
    throw new Error('가상 JWT fixture의 구간을 찾을 수 없습니다.')
  }

  const decoded: unknown = JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'))
  if (typeof decoded !== 'object' || decoded === null || Array.isArray(decoded)) {
    throw new Error('가상 JWT fixture는 JSON 객체여야 합니다.')
  }

  return Object.fromEntries(Object.entries(decoded))
}

function encodeTokenObject(claims: Record<string, unknown>): string {
  return Buffer.from(JSON.stringify(claims)).toString('base64url')
}

beforeEach(() => {
  vi.resetModules()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      throw new Error('단위 테스트에서 외부 네트워크 요청을 허용하지 않습니다.')
    }),
  )
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('synthetic RS256 CPU probe', () => {
  it('parses and verifies only the signed synthetic fixture', async () => {
    expect(() => parseProbeToken(SYNTHETIC_JWT)).not.toThrow()
    const key = await importRsaPublicKey(SYNTHETIC_RSA_PUBLIC_JWK)

    expect(key.type).toBe('public')
    expect(key.extractable).toBe(false)
    expect(await verifySyntheticToken(SYNTHETIC_JWT, key)).toBe(true)
  })

  it('rejects an altered signature while retaining valid base64url', async () => {
    const signature = SYNTHETIC_JWT.split('.')[2]
    if (!signature) {
      throw new Error('가상 JWT fixture의 서명이 없습니다.')
    }

    const firstCharacter = signature[0] === 'A' ? 'B' : 'A'
    const changedToken = replaceTokenSegment(2, `${firstCharacter}${signature.slice(1)}`)
    const key = await importRsaPublicKey(SYNTHETIC_RSA_PUBLIC_JWK)

    expect(() => parseProbeToken(changedToken)).not.toThrow()
    expect(await verifySyntheticToken(changedToken, key)).toBe(false)
  })

  it('rejects a changed payload without changing the permitted claims', async () => {
    const changedPayload = { ...tokenObject(1), probeNote: 'changed-without-resigning' }
    const changedToken = replaceTokenSegment(1, encodeTokenObject(changedPayload))
    const key = await importRsaPublicKey(SYNTHETIC_RSA_PUBLIC_JWK)

    expect(() => parseProbeToken(changedToken)).not.toThrow()
    expect(await verifySyntheticToken(changedToken, key)).toBe(false)
  })

  it('rejects a token declaring a different signing algorithm', () => {
    const changedHeader = { ...tokenObject(0), alg: 'HS256' }

    expect(() =>
      parseProbeToken(replaceTokenSegment(0, encodeTokenObject(changedHeader))),
    ).toThrow()
  })

  it('rejects malformed token, base64url and JSON input', () => {
    const malformedTokens = [
      '',
      'header.payload',
      `${SYNTHETIC_JWT}.extra`,
      replaceTokenSegment(0, '!'),
      replaceTokenSegment(1, 'a'),
      replaceTokenSegment(0, Buffer.from('{').toString('base64url')),
      replaceTokenSegment(1, Buffer.from('{').toString('base64url')),
      replaceTokenSegment(1, encodeTokenObject({ iss: 'missing-other-claims' })),
      replaceTokenSegment(2, '!'),
    ]

    for (const token of malformedTokens) {
      expect(() => parseProbeToken(token)).toThrow()
    }
  })

  it('rejects another key, issuer, audience or a non-synthetic payload', () => {
    const changedHeaders = [{ ...tokenObject(0), kid: 'another-key' }]
    const changedPayloads = [
      { ...tokenObject(1), iss: 'https://accounts.google.com' },
      { ...tokenObject(1), aud: 'another-client' },
      { ...tokenObject(1), synthetic: false },
    ]

    for (const header of changedHeaders) {
      expect(() => parseProbeToken(replaceTokenSegment(0, encodeTokenObject(header)))).toThrow()
    }
    for (const payload of changedPayloads) {
      expect(() => parseProbeToken(replaceTokenSegment(1, encodeTokenObject(payload)))).toThrow()
    }
  })

  it('rejects absent, empty, non-RSA and private Google key sets', () => {
    const invalidKeySets: unknown[] = [
      null,
      {},
      { keys: [] },
      { keys: 'not-an-array' },
      { keys: [{ ...SYNTHETIC_RSA_PUBLIC_JWK, kty: 'EC' }] },
      { keys: [{ ...SYNTHETIC_RSA_PUBLIC_JWK, kid: '' }] },
      { keys: [{ ...SYNTHETIC_RSA_PUBLIC_JWK, d: 'private-key-material' }] },
    ]

    for (const keySet of invalidKeySets) {
      expect(() => parseGooglePublicKeys(keySet)).toThrow()
    }
  })

  it('projects a valid public Google key without unknown fields', () => {
    const keys = parseGooglePublicKeys({
      keys: [{ ...SYNTHETIC_RSA_PUBLIC_JWK, unrelated: 'must-not-be-projected' }],
    })

    expect(keys).toHaveLength(1)
    expect(keys[0]).toEqual(SYNTHETIC_RSA_PUBLIC_JWK)
    expect(keys[0]).not.toHaveProperty('unrelated')
    expect(keys[0]).not.toHaveProperty('d')
  })

  it('rejects invalid or private input before importing a public key', async () => {
    const invalidPublicKeys: unknown[] = [
      undefined,
      { ...SYNTHETIC_RSA_PUBLIC_JWK, kty: 'EC' },
      { ...SYNTHETIC_RSA_PUBLIC_JWK, n: '' },
      { ...SYNTHETIC_RSA_PUBLIC_JWK, d: 'private-key-material' },
    ]

    for (const publicKey of invalidPublicKeys) {
      await expect(importRsaPublicKey(publicKey)).rejects.toThrow()
    }
  })
})

describe('isolated synthetic probe Worker', () => {
  it('returns a baseline without verifying or importing a key', async () => {
    const { default: worker } = await import('./auth-probe-worker.ts')
    const response = await worker.fetch(new Request(`${PROBE_ORIGIN}/baseline`))

    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(await response.json()).toEqual({ scenario: 'baseline', synthetic: true })
    expect(fetch).not.toHaveBeenCalled()
    expect(console.warn).not.toHaveBeenCalled()
  })

  it('imports and verifies the synthetic key for each cold request', async () => {
    const importPublicKey = vi.spyOn(crypto.subtle, 'importKey')
    const verifySignature = vi.spyOn(crypto.subtle, 'verify')
    const { default: worker } = await import('./auth-probe-worker.ts')
    for (const request of [
      new Request(`${PROBE_ORIGIN}/cold`),
      new Request(`${PROBE_ORIGIN}/cold`),
    ]) {
      const response = await worker.fetch(request)

      expect(response.status).toBe(200)
      expect(response.headers.get('Cache-Control')).toBe('no-store')
      expect(await response.json()).toEqual({
        scenario: 'cold',
        synthetic: true,
        verified: true,
        imported: true,
      })
    }
    expect(importPublicKey).toHaveBeenCalledTimes(2)
    expect(verifySignature).toHaveBeenCalledTimes(2)
    expect(fetch).not.toHaveBeenCalled()
    expect(console.warn).not.toHaveBeenCalled()
  })

  it('imports once and then reuses the same warm key', async () => {
    const importPublicKey = vi.spyOn(crypto.subtle, 'importKey')
    const verifySignature = vi.spyOn(crypto.subtle, 'verify')
    const { default: worker } = await import('./auth-probe-worker.ts')
    const firstResponse = await worker.fetch(new Request(`${PROBE_ORIGIN}/warm`))
    const secondResponse = await worker.fetch(new Request(`${PROBE_ORIGIN}/warm`))

    expect(firstResponse.status).toBe(200)
    expect(secondResponse.status).toBe(200)
    expect(firstResponse.headers.get('Cache-Control')).toBe('no-store')
    expect(secondResponse.headers.get('Cache-Control')).toBe('no-store')
    expect(await firstResponse.json()).toEqual({
      scenario: 'warm',
      synthetic: true,
      verified: true,
      imported: true,
    })
    expect(await secondResponse.json()).toEqual({
      scenario: 'warm',
      synthetic: true,
      verified: true,
      imported: false,
    })
    expect(importPublicKey).toHaveBeenCalledTimes(1)
    expect(verifySignature).toHaveBeenCalledTimes(2)
    expect(fetch).not.toHaveBeenCalled()
    expect(console.warn).not.toHaveBeenCalled()
  })

  it('refreshes only the fixed Google public keys URL without token verification', async () => {
    const fetchPublicKeys = vi.fn(async (request: unknown) => {
      expect(request).toBe(GOOGLE_PUBLIC_KEYS_URL)
      return Response.json({ keys: [SYNTHETIC_RSA_PUBLIC_JWK] })
    })
    vi.stubGlobal('fetch', fetchPublicKeys)
    const { default: worker } = await import('./auth-probe-worker.ts')
    const refreshRequests = [
      new Request(`${PROBE_ORIGIN}/google-keys-refresh`),
      new Request(`${PROBE_ORIGIN}/google-keys-refresh`),
    ]
    for (const request of refreshRequests) {
      const response = await worker.fetch(request)

      expect(response.status).toBe(200)
      expect(response.headers.get('Cache-Control')).toBe('no-store')
      expect(await response.json()).toEqual({
        scenario: 'google-keys-refresh',
        synthetic: true,
        keyCount: 1,
      })
    }
    expect(fetchPublicKeys).toHaveBeenCalledTimes(2)
    expect(fetchPublicKeys.mock.calls[0]?.[0]).toBe(GOOGLE_PUBLIC_KEYS_URL)
    expect(fetchPublicKeys).toHaveBeenCalledWith(
      GOOGLE_PUBLIC_KEYS_URL,
      expect.objectContaining({
        cache: 'no-store',
        redirect: 'manual',
        signal: expect.any(AbortSignal),
      }),
    )
    expect(console.warn).not.toHaveBeenCalled()
  })

  it('rejects a Google key redirect without following or exposing its Location', async () => {
    const redirectLocation = 'https://redirected-keys.example/private-location'
    const redirectBody = '<html>private-redirect-body</html>'
    const fetchPublicKeys = vi.fn(async (request: unknown) => {
      expect(request).toBe(GOOGLE_PUBLIC_KEYS_URL)
      return new Response(redirectBody, {
        status: 302,
        headers: { Location: redirectLocation, 'Content-Type': 'text/html' },
      })
    })
    vi.stubGlobal('fetch', fetchPublicKeys)
    const { default: worker } = await import('./auth-probe-worker.ts')
    const response = await worker.fetch(new Request(`${PROBE_ORIGIN}/google-keys-refresh`))
    const body: unknown = await response.json()

    expect(response.status).toBe(503)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(response.headers.get('Location')).toBeNull()
    expect(body).toEqual({ scenario: 'google-keys-refresh', synthetic: true })
    expect(body).not.toHaveProperty('verified')
    expect(fetchPublicKeys).toHaveBeenCalledTimes(1)
    expect(fetchPublicKeys).toHaveBeenCalledWith(
      GOOGLE_PUBLIC_KEYS_URL,
      expect.objectContaining({ cache: 'no-store', redirect: 'manual' }),
    )
    expect(console.warn).toHaveBeenCalledTimes(1)
    expect(console.warn).toHaveBeenCalledWith({
      scenario: 'google-keys-refresh',
      synthetic: true,
      stage: 'read',
      errorName: 'Error',
      reason: 'other',
      upstreamStatus: 302,
      contentType: 'text/html',
    })
    const serializedWarnings = JSON.stringify(vi.mocked(console.warn).mock.calls)
    for (const sensitiveValue of [redirectLocation, redirectBody, GOOGLE_PUBLIC_KEYS_URL]) {
      expect(serializedWarnings).not.toContain(sensitiveValue)
      expect(JSON.stringify(body)).not.toContain(sensitiveValue)
    }
  })

  it('logs only public failure categories without exposing Google input or error details', async () => {
    const failedRefreshCases = [
      {
        stage: 'fetch',
        errorName: 'Error',
        reason: 'other',
        upstreamStatus: undefined,
        contentType: undefined,
        refresh: async () => {
          throw new Error('private-upstream-detail')
        },
      },
      {
        stage: 'read',
        errorName: 'Error',
        reason: 'other',
        upstreamStatus: 503,
        contentType: 'application/json',
        refresh: async () => Response.json({ detail: 'private-upstream-detail' }, { status: 503 }),
      },
      {
        stage: 'validate',
        errorName: 'RangeError',
        reason: 'other',
        upstreamStatus: 200,
        contentType: 'application/json',
        refresh: async () =>
          Response.json({
            keys: [{ ...SYNTHETIC_RSA_PUBLIC_JWK, d: 'private-upstream-detail' }],
          }),
      },
      {
        stage: 'fetch',
        errorName: 'TypeError',
        reason: 'cache_option',
        upstreamStatus: undefined,
        contentType: undefined,
        refresh: async () => {
          throw new TypeError('Unsupported cache option: private-upstream-detail')
        },
      },
    ]
    const permittedWarningFields = new Set([
      'scenario',
      'synthetic',
      'stage',
      'errorName',
      'reason',
      'upstreamStatus',
      'contentType',
    ])
    const { default: worker } = await import('./auth-probe-worker.ts')
    for (const failedRefresh of failedRefreshCases) {
      vi.mocked(console.warn).mockClear()
      const fetchPublicKeys = vi.fn(failedRefresh.refresh)
      vi.stubGlobal('fetch', fetchPublicKeys)
      const response = await worker.fetch(new Request(`${PROBE_ORIGIN}/google-keys-refresh`))
      const body: unknown = await response.json()

      expect(response.status).toBe(503)
      expect(response.headers.get('Cache-Control')).toBe('no-store')
      expect(body).not.toHaveProperty('verified')
      expect(body).toEqual({ scenario: 'google-keys-refresh', synthetic: true })
      expect(fetchPublicKeys).toHaveBeenCalledTimes(1)
      const warningCalls = vi.mocked(console.warn).mock.calls
      expect(warningCalls).toHaveLength(1)
      expect(warningCalls[0]).toHaveLength(1)
      const warning: unknown = warningCalls[0]?.[0]
      if (typeof warning !== 'object' || warning === null || Array.isArray(warning)) {
        throw new Error('진단 로그는 고정된 공개 필드의 객체여야 합니다.')
      }
      expect(Object.keys(warning).every((field) => permittedWarningFields.has(field))).toBe(true)
      expect(warning).toEqual({
        scenario: 'google-keys-refresh',
        synthetic: true,
        stage: failedRefresh.stage,
        errorName: failedRefresh.errorName,
        reason: failedRefresh.reason,
        upstreamStatus: failedRefresh.upstreamStatus,
        contentType: failedRefresh.contentType,
      })
      const serializedWarning = JSON.stringify(warning)
      for (const sensitiveValue of [
        'private-upstream-detail',
        SYNTHETIC_JWT,
        SYNTHETIC_RSA_PUBLIC_JWK.n,
        GOOGLE_PUBLIC_KEYS_URL,
      ]) {
        expect(serializedWarning).not.toContain(sensitiveValue)
        expect(JSON.stringify(body)).not.toContain(sensitiveValue)
      }
    }
  })

  it('rejects unknown routes and write methods without calling Google', async () => {
    const { default: worker } = await import('./auth-probe-worker.ts')
    const unknownResponse = await worker.fetch(new Request(`${PROBE_ORIGIN}/login`))
    const writeResponse = await worker.fetch(
      new Request(`${PROBE_ORIGIN}/google-keys-refresh`, { method: 'POST' }),
    )

    expect(unknownResponse.status).toBe(404)
    expect(writeResponse.status).toBe(405)
    expect(writeResponse.headers.get('Allow')).toBe('GET')
    expect(unknownResponse.headers.get('Cache-Control')).toBe('no-store')
    expect(writeResponse.headers.get('Cache-Control')).toBe('no-store')
    expect(await unknownResponse.json()).toEqual({ scenario: 'unknown', synthetic: true })
    expect(await writeResponse.json()).toEqual({ scenario: 'google-keys-refresh', synthetic: true })
    expect(fetch).not.toHaveBeenCalled()
    expect(console.warn).not.toHaveBeenCalled()
  })
})
