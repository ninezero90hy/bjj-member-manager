import { timingSafeEqual } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  assertRequestOrigin,
  authConfiguration,
  authCookie,
  authJson,
  credentialHash,
  equalSecret,
  equalCredentialHashes,
  randomCredential,
  readAuthBody,
  readAuthCookie,
  type AuthConfiguration,
  type AuthEnvironment,
} from './http.ts'

const ORIGIN = 'https://admin.example.com'
const HTTP_ORIGIN = 'http://localhost:5173'
const CLIENT_ID = 'fictional-client.apps.googleusercontent.com'
const COOKIE_CREDENTIAL = 'c'.repeat(43)
const MAXIMUM_BODY_BYTES = 20_480
const SECURE_CONFIGURATION: AuthConfiguration = {
  clientId: CLIENT_ID,
  origin: ORIGIN,
  secure: true,
}
const LOCAL_CONFIGURATION: AuthConfiguration = {
  clientId: CLIENT_ID,
  origin: HTTP_ORIGIN,
  secure: false,
}
const CONFIGURED_ENVIRONMENT: AuthEnvironment = {
  APP_ENV: 'production',
  AUTH_ENABLED: 'true',
  GOOGLE_CLIENT_ID: CLIENT_ID,
  AUTH_ORIGIN: ORIGIN,
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function jsonRequest(body: BodyInit | null, headers: HeadersInit = {}) {
  return new Request(`${ORIGIN}/api/admin/auth/google`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body,
  })
}

describe('administrator authentication configuration', () => {
  it('accepts the exact configured HTTPS origin', () => {
    expect(authConfiguration(CONFIGURED_ENVIRONMENT)).toEqual(SECURE_CONFIGURATION)
  })

  it.each(['localhost', '127.0.0.1', '[::1]'])(
    'allows local HTTP for %s only in a development or test environment',
    (host) => {
      for (const environment of ['development', 'test']) {
        const origin = `http://${host}:5173`
        expect(
          authConfiguration({
            ...CONFIGURED_ENVIRONMENT,
            APP_ENV: environment,
            AUTH_ORIGIN: origin,
          }),
        ).toMatchObject({ origin, secure: false })
      }
    },
  )

  it.each([
    { label: 'disabled authentication', overrides: { AUTH_ENABLED: 'false' } },
    { label: 'missing Google client', overrides: { GOOGLE_CLIENT_ID: undefined } },
    { label: 'missing origin', overrides: { AUTH_ORIGIN: undefined } },
    { label: 'malformed origin', overrides: { AUTH_ORIGIN: 'not-a-url' } },
    { label: 'origin with a path', overrides: { AUTH_ORIGIN: `${ORIGIN}/admin` } },
    { label: 'origin with a trailing slash', overrides: { AUTH_ORIGIN: `${ORIGIN}/` } },
    {
      label: 'origin with credentials',
      overrides: { AUTH_ORIGIN: 'https://user@admin.example.com' },
    },
    { label: 'HTTP in production', overrides: { AUTH_ORIGIN: HTTP_ORIGIN } },
    {
      label: 'HTTP outside loopback during development',
      overrides: { APP_ENV: 'development', AUTH_ORIGIN: 'http://192.168.1.20:5173' },
    },
    {
      label: 'HTTP with unknown environment',
      overrides: { APP_ENV: 'staging', AUTH_ORIGIN: HTTP_ORIGIN },
    },
  ])('rejects $label', ({ overrides }) => {
    expect(() => authConfiguration({ ...CONFIGURED_ENVIRONMENT, ...overrides })).toThrowError(
      expect.objectContaining({ code: 'AUTH_NOT_CONFIGURED', status: 503 }),
    )
  })
})

describe('authentication cookies and browser request boundaries', () => {
  it('uses a secure host-only HttpOnly cookie for HTTPS', () => {
    const cookie = authCookie('bjj_login', COOKIE_CREDENTIAL, SECURE_CONFIGURATION, 300)

    expect(cookie).toBe(
      `__Host-bjj_login=${COOKIE_CREDENTIAL}; Path=/; HttpOnly; SameSite=Lax; Max-Age=300; Secure`,
    )
    expect(cookie).not.toContain('Domain=')
    expect(authCookie('bjj_login', '', SECURE_CONFIGURATION, 0)).toContain(
      '__Host-bjj_login=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Secure',
    )
  })

  it('uses a distinct unprefixed cookie for local HTTP', () => {
    const cookie = authCookie('bjj_login', COOKIE_CREDENTIAL, LOCAL_CONFIGURATION, 300)

    expect(cookie).toBe(
      `bjj_login=${COOKIE_CREDENTIAL}; Path=/; HttpOnly; SameSite=Lax; Max-Age=300`,
    )
  })

  it('reads only the expected host cookie among unrelated cookies', () => {
    const request = new Request(ORIGIN, {
      headers: {
        Cookie: `theme=dark; bjj_login=${'d'.repeat(43)}; __Host-bjj_login=${COOKIE_CREDENTIAL}`,
      },
    })

    expect(readAuthCookie(request, 'bjj_login', SECURE_CONFIGURATION)).toBe(COOKIE_CREDENTIAL)
  })

  it.each([
    '',
    `bjj_login=${COOKIE_CREDENTIAL}`,
    `__Host-bjj_login=${COOKIE_CREDENTIAL}; __Host-bjj_login=${COOKIE_CREDENTIAL}`,
    `__Host-bjj_login=${COOKIE_CREDENTIAL}; __Host-bjj_login=${'d'.repeat(43)}`,
    `__Host-bjj_login=${'c'.repeat(42)}`,
    `__Host-bjj_login=${'c'.repeat(44)}`,
    '__Host-bjj_login=%2F',
    '__Host-bjj_login=',
  ])('rejects missing, ambiguous or malformed credential cookie %s', (cookie) => {
    const request = new Request(ORIGIN, { headers: { Cookie: cookie } })

    expect(readAuthCookie(request, 'bjj_login', SECURE_CONFIGURATION)).toBeUndefined()
  })

  it('requires an exact Origin for a mutation', () => {
    const request = new Request(ORIGIN, { method: 'POST', headers: { Origin: ORIGIN } })

    expect(() => assertRequestOrigin(request, SECURE_CONFIGURATION)).not.toThrow()
  })

  it('accepts same-origin GET without Origin only with the custom request header', () => {
    const request = new Request(ORIGIN, { headers: { 'X-Bjj-Request': '1' } })

    expect(() => assertRequestOrigin(request, SECURE_CONFIGURATION)).not.toThrow()
  })

  it.each<{ method: string; headers: HeadersInit }>([
    { method: 'POST', headers: {} },
    { method: 'POST', headers: { Origin: 'null' } },
    { method: 'POST', headers: { Origin: 'https://attacker.example.com' } },
    { method: 'POST', headers: { Origin: `${ORIGIN}.attacker.example.com` } },
    { method: 'POST', headers: { Origin: ORIGIN, 'Sec-Fetch-Site': 'cross-site' } },
    { method: 'GET', headers: {} },
    { method: 'GET', headers: { 'X-Bjj-Request': '0' } },
    { method: 'GET', headers: { Origin: 'https://attacker.example.com', 'X-Bjj-Request': '1' } },
    { method: 'GET', headers: { 'Sec-Fetch-Site': 'cross-site', 'X-Bjj-Request': '1' } },
  ])('rejects a cross-origin or unmarked request: $method $headers', ({ method, headers }) => {
    const request = new Request(ORIGIN, { method, headers })

    expect(() => assertRequestOrigin(request, SECURE_CONFIGURATION)).toThrowError(
      expect.objectContaining({ code: 'INVALID_ORIGIN', status: 403 }),
    )
  })

  it('marks authentication responses as uncacheable and prevents MIME sniffing', async () => {
    const response = authJson({ code: 'TEST_FAILURE' }, 401, { 'Cache-Control': 'public' })

    expect(response.status).toBe(401)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(response.headers.get('Content-Type')).toContain('application/json')
    expect(await response.json()).toEqual({ code: 'TEST_FAILURE' })
  })
})

describe('authentication request body limits', () => {
  it('accepts a JSON object with a charset parameter', async () => {
    const request = jsonRequest('{"credential":"fictional-token"}', {
      'Content-Type': 'Application/JSON; charset=utf-8',
    })

    await expect(readAuthBody(request)).resolves.toEqual({ credential: 'fictional-token' })
  })

  it.each(['text/plain', 'application/jsonp', 'application/json-invalid'])(
    'rejects %s',
    async (type) => {
      await expect(readAuthBody(jsonRequest('{}', { 'Content-Type': type }))).rejects.toMatchObject(
        {
          code: 'INVALID_INPUT',
          status: 415,
        },
      )
    },
  )

  it.each([null, '', 'null', '[]', '"string"', '1', '{'])(
    'rejects a missing or non-object body %s',
    async (body) => {
      await expect(readAuthBody(jsonRequest(body))).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        status: 400,
      })
    },
  )

  it('rejects invalid UTF-8 instead of replacing malformed bytes', async () => {
    const bytes = new Uint8Array([0x7b, 0x22, 0x78, 0x22, 0x3a, 0x22, 0xc3, 0x28, 0x22, 0x7d])

    await expect(readAuthBody(jsonRequest(bytes))).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      status: 400,
    })
  })

  it('accepts exactly the maximum byte length', async () => {
    const emptyObjectBytes = new TextEncoder().encode(JSON.stringify({ note: '' })).byteLength
    const body = { note: 'x'.repeat(MAXIMUM_BODY_BYTES - emptyObjectBytes) }

    await expect(readAuthBody(jsonRequest(JSON.stringify(body)))).resolves.toEqual(body)
  })

  it('counts actual UTF-8 bytes even when Content-Length understates the body', async () => {
    const body = JSON.stringify({ note: '가'.repeat(7_000) })
    expect(body.length).toBeLessThan(MAXIMUM_BODY_BYTES)

    await expect(readAuthBody(jsonRequest(body, { 'Content-Length': '1' }))).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      status: 413,
    })
  })

  it('cancels a streamed request once the actual body crosses the limit', async () => {
    const cancelled = vi.fn()
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(MAXIMUM_BODY_BYTES))
        controller.enqueue(new Uint8Array(1))
      },
      cancel: cancelled,
    })
    const requestInit = {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: stream,
      duplex: 'half',
    }

    await expect(readAuthBody(new Request(ORIGIN, requestInit))).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      status: 413,
    })
    expect(cancelled).toHaveBeenCalledOnce()
  })
})

describe('authentication credential derivation', () => {
  it('generates independent 256-bit URL-safe browser credentials', () => {
    const first = randomCredential()
    const second = randomCredential()

    expect(first).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(second).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(first).not.toBe(second)
  })

  it('stores a deterministic SHA-256 digest rather than the original credential', async () => {
    await expect(credentialHash('abc')).resolves.toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    )
  })

  it('compares equal and differing secret-derived values', async () => {
    const digest = await credentialHash('fictional-secret')

    await expect(equalSecret(digest, digest)).resolves.toBe(true)
    await expect(equalSecret(digest, `${digest.slice(0, -1)}x`)).resolves.toBe(false)
    await expect(equalSecret(digest, digest.slice(0, -1))).resolves.toBe(false)
  })

  it.each([
    { left: 'fictional-value', right: 'fictional-value', expected: true },
    { left: 'fictional-value', right: 'fictional-other', expected: false },
    { left: 'fictional-value', right: 'short', expected: false },
    { left: '가상 값 🥋', right: '가상 값 🥋', expected: true },
    { left: '가상 값 🥋', right: '가상 값 🏅', expected: false },
    { left: '', right: '', expected: true },
    { left: '', right: 'fictional-value', expected: false },
  ])(
    'compares fixed-size digests with the native extension: $left / $right',
    async ({ left, right, expected }) => {
      const subtle = crypto.subtle
      const nativeComparison = vi.fn<(left: ArrayBuffer, right: ArrayBuffer) => boolean>(
        (leftDigest, rightDigest) =>
          timingSafeEqual(new Uint8Array(leftDigest), new Uint8Array(rightDigest)),
      )
      const importKey = vi.fn<typeof subtle.importKey>()
      const sign = vi.fn<typeof subtle.sign>()
      const verify = vi.fn<typeof subtle.verify>()
      vi.stubGlobal('crypto', {
        subtle: {
          digest: subtle.digest.bind(subtle),
          timingSafeEqual: nativeComparison,
          importKey,
          sign,
          verify,
        },
      })

      await expect(equalSecret(left, right)).resolves.toBe(expected)

      expect(nativeComparison).toHaveBeenCalledOnce()
      const [leftDigest, rightDigest] = nativeComparison.mock.calls[0]
      expect(leftDigest.byteLength).toBe(32)
      expect(rightDigest.byteLength).toBe(32)
      expect(importKey).not.toHaveBeenCalled()
      expect(sign).not.toHaveBeenCalled()
      expect(verify).not.toHaveBeenCalled()
    },
  )

  it('uses HMAC only when the native comparison extension is absent', async () => {
    const subtle = crypto.subtle
    const importKey = vi.fn(subtle.importKey.bind(subtle))
    const sign = vi.fn(subtle.sign.bind(subtle))
    const verify = vi.fn(subtle.verify.bind(subtle))
    const digest = vi.fn<typeof subtle.digest>()
    vi.stubGlobal('crypto', { subtle: { importKey, sign, verify, digest } })

    await expect(equalSecret('가상 값 🥋', '가상 값 🥋')).resolves.toBe(true)
    await expect(equalSecret('가상 값 🥋', 'short')).resolves.toBe(false)

    expect(importKey).toHaveBeenCalledTimes(2)
    expect(sign).toHaveBeenCalledTimes(2)
    expect(verify).toHaveBeenCalledTimes(2)
    expect(digest).not.toHaveBeenCalled()
  })

  it('does not switch to HMAC after a native comparison failure', async () => {
    const subtle = crypto.subtle
    const nativeComparison = vi.fn<(left: ArrayBuffer, right: ArrayBuffer) => boolean>(() => {
      throw new Error('fictional-native-failure')
    })
    const importKey = vi.fn<typeof subtle.importKey>()
    vi.stubGlobal('crypto', {
      subtle: {
        digest: subtle.digest.bind(subtle),
        timingSafeEqual: nativeComparison,
        importKey,
      },
    })

    await expect(equalSecret('fictional-value', 'fictional-value')).rejects.toThrow(
      'fictional-native-failure',
    )
    expect(importKey).not.toHaveBeenCalled()
  })
})

describe('fixed credential hash comparison', () => {
  it('compares validated hashes without digesting them again', async () => {
    const digest = vi.fn()
    const nativeComparison = vi.fn<(left: ArrayBuffer, right: ArrayBuffer) => boolean>(
      (left, right) => timingSafeEqual(new Uint8Array(left), new Uint8Array(right)),
    )
    vi.stubGlobal('crypto', { subtle: { digest, timingSafeEqual: nativeComparison } })
    await expect(equalCredentialHashes('a'.repeat(64), 'a'.repeat(64))).resolves.toBe(true)
    await expect(equalCredentialHashes('a'.repeat(64), 'b'.repeat(64))).resolves.toBe(false)
    expect(digest).not.toHaveBeenCalled()
    expect(nativeComparison).toHaveBeenCalledTimes(2)
    expect(new Uint8Array(nativeComparison.mock.calls[0][0])).toHaveLength(64)
  })

  it.each(['', 'a'.repeat(63), 'a'.repeat(65), 'A'.repeat(64), 'z'.repeat(64)])(
    'rejects malformed hash %s before native comparison',
    async (hash) => {
      const nativeComparison = vi.fn()
      vi.stubGlobal('crypto', { subtle: { timingSafeEqual: nativeComparison } })
      await expect(equalCredentialHashes(hash, 'a'.repeat(64))).resolves.toBe(false)
      await expect(equalCredentialHashes('a'.repeat(64), hash)).resolves.toBe(false)
      expect(nativeComparison).not.toHaveBeenCalled()
    },
  )

  it('retains the HMAC fallback when native comparison is absent', async () => {
    await expect(equalCredentialHashes('a'.repeat(64), 'a'.repeat(64))).resolves.toBe(true)
    await expect(equalCredentialHashes('a'.repeat(64), 'b'.repeat(64))).resolves.toBe(false)
  })
})
