import {
  createLocalJWKSet,
  errors,
  exportJWK,
  generateKeyPair,
  SignJWT,
  type JWTVerifyGetKey,
} from 'jose'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createGoogleVerifier,
  GoogleVerificationError,
  type GoogleJwksObservation,
} from './google.ts'

const CLIENT_ID = 'fictional-app.apps.googleusercontent.com'
const LOGIN_NONCE = 'fictional-browser-login-nonce'
const NOW = new Date('2026-10-05T03:00:00.000Z')
const NOW_SECONDS = Math.floor(NOW.getTime() / 1000)
const SIGNING_KEY_ID = 'fictional-google-signing-key'
const SIGNING_KEYS = await generateKeyPair('RS256')
const DIFFERENT_KEYS = await generateKeyPair('RS256')
const PUBLIC_KEY = await exportJWK(SIGNING_KEYS.publicKey)
const LOCAL_KEY_SET = createLocalJWKSet({
  keys: [{ ...PUBLIC_KEY, alg: 'RS256', use: 'sig', kid: SIGNING_KEY_ID }],
})
const VALID_CLAIMS = {
  iss: 'https://accounts.google.com',
  aud: CLIENT_ID,
  sub: 'fictional-google-subject',
  iat: NOW_SECONDS,
  exp: NOW_SECONDS + 60 * 60,
  nonce: LOGIN_NONCE,
  email: 'fictional-admin@example.com',
  email_verified: true,
  name: '가상 관리자',
}

function verifierWithKeySet(keySet: JWTVerifyGetKey = LOCAL_KEY_SET) {
  return createGoogleVerifier({ keySet, now: () => NOW })
}

function signClaims(claims: Record<string, unknown> = VALID_CLAIMS) {
  return new SignJWT(claims)
    .setProtectedHeader({ alg: 'RS256', kid: SIGNING_KEY_ID })
    .sign(SIGNING_KEYS.privateKey)
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Google ID token verification', () => {
  it.each(['https://accounts.google.com', 'accounts.google.com'])(
    'accepts an actual RSA signature from the configured keys and issuer %s',
    async (issuer) => {
      const credential = await signClaims({ ...VALID_CLAIMS, iss: issuer })

      await expect(verifierWithKeySet()(credential, CLIENT_ID, LOGIN_NONCE)).resolves.toEqual({
        sub: VALID_CLAIMS.sub,
        email: VALID_CLAIMS.email,
        name: VALID_CLAIMS.name,
      })
    },
  )

  it('uses the verified email as display text when optional name is absent', async () => {
    const { name: omittedName, ...claimsWithoutName } = VALID_CLAIMS
    expect(omittedName).toBe('가상 관리자')
    const credential = await signClaims(claimsWithoutName)

    await expect(verifierWithKeySet()(credential, CLIENT_ID, LOGIN_NONCE)).resolves.toMatchObject({
      name: VALID_CLAIMS.email,
    })
  })

  it('accepts multiple audiences only with this client as the authorized party', async () => {
    const credential = await signClaims({
      ...VALID_CLAIMS,
      aud: [CLIENT_ID, 'another-google-client'],
      azp: CLIENT_ID,
    })

    await expect(verifierWithKeySet()(credential, CLIENT_ID, LOGIN_NONCE)).resolves.toMatchObject({
      sub: VALID_CLAIMS.sub,
    })
  })

  it('does not trust a key URL supplied by the token', async () => {
    const credential = await new SignJWT(VALID_CLAIMS)
      .setProtectedHeader({
        alg: 'RS256',
        kid: SIGNING_KEY_ID,
        jku: 'https://attacker.invalid/keys',
      })
      .sign(DIFFERENT_KEYS.privateKey)

    await expect(verifierWithKeySet()(credential, CLIENT_ID, LOGIN_NONCE)).rejects.toMatchObject({
      code: 'INVALID_GOOGLE_TOKEN',
    })
  })

  it('rejects a valid-looking token signed with an untrusted private key', async () => {
    const credential = await new SignJWT(VALID_CLAIMS)
      .setProtectedHeader({ alg: 'RS256', kid: SIGNING_KEY_ID })
      .sign(DIFFERENT_KEYS.privateKey)

    await expect(verifierWithKeySet()(credential, CLIENT_ID, LOGIN_NONCE)).rejects.toMatchObject({
      code: 'INVALID_GOOGLE_TOKEN',
    })
  })

  it('rejects HS256 before resolving any public key', async () => {
    const readKey = vi.fn(LOCAL_KEY_SET)
    const credential = await new SignJWT(VALID_CLAIMS)
      .setProtectedHeader({ alg: 'HS256' })
      .sign(new Uint8Array(32).fill(1))

    await expect(
      verifierWithKeySet(readKey)(credential, CLIENT_ID, LOGIN_NONCE),
    ).rejects.toMatchObject({
      code: 'INVALID_GOOGLE_TOKEN',
    })
    expect(readKey).not.toHaveBeenCalled()
  })

  it.each([
    { label: 'wrong issuer', claims: { iss: 'https://attacker.invalid' } },
    { label: 'wrong audience', claims: { aud: 'another-google-client' } },
    { label: 'mixed audience types', claims: { aud: [CLIENT_ID, 123] } },
    { label: 'multiple audiences without azp', claims: { aud: [CLIENT_ID, 'another-client'] } },
    { label: 'expiry equal to now', claims: { iat: NOW_SECONDS - 10, exp: NOW_SECONDS } },
    { label: 'expired token', claims: { iat: NOW_SECONDS - 10, exp: NOW_SECONDS - 1 } },
    { label: 'issue time beyond five-second tolerance', claims: { iat: NOW_SECONDS + 6 } },
    { label: 'token older than ten minutes', claims: { iat: NOW_SECONDS - 601 } },
    { label: 'fractional issue time', claims: { iat: NOW_SECONDS - 0.5 } },
    { label: 'non-numeric issue time', claims: { iat: String(NOW_SECONDS) } },
    {
      label: 'expiry before tolerated issue time',
      claims: { iat: NOW_SECONDS + 5, exp: NOW_SECONDS + 4 },
    },
    { label: 'future not-before', claims: { nbf: NOW_SECONDS + 1 } },
    { label: 'wrong nonce', claims: { nonce: 'another-browser-nonce' } },
    { label: 'non-string nonce', claims: { nonce: 123 } },
    { label: 'empty subject', claims: { sub: '' } },
    { label: 'non-string subject', claims: { sub: 123 } },
    { label: 'oversized subject', claims: { sub: 's'.repeat(256) } },
    { label: 'whitespace subject', claims: { sub: ' subject ' } },
    { label: 'wrong authorized party', claims: { azp: 'another-google-client' } },
    { label: 'non-string authorized party', claims: { azp: 123 } },
    { label: 'unverified email', claims: { email_verified: false } },
    { label: 'string email verification', claims: { email_verified: 'true' } },
    { label: 'non-string email', claims: { email: 123 } },
    { label: 'malformed email', claims: { email: 'not-an-email' } },
    { label: 'email with whitespace', claims: { email: 'another user@example.com' } },
    { label: 'oversized email', claims: { email: `${'e'.repeat(250)}@example.com` } },
    { label: 'non-string name', claims: { name: 123 } },
    { label: 'empty name', claims: { name: '' } },
    { label: 'oversized name', claims: { name: '가'.repeat(201) } },
    { label: 'control character in name', claims: { name: '가상\n관리자' } },
  ])('rejects $label in a correctly signed token', async ({ claims }) => {
    const credential = await signClaims({ ...VALID_CLAIMS, ...claims })

    await expect(verifierWithKeySet()(credential, CLIENT_ID, LOGIN_NONCE)).rejects.toMatchObject({
      code: 'INVALID_GOOGLE_TOKEN',
    })
  })

  it.each(['iss', 'aud', 'sub', 'iat', 'exp', 'nonce', 'email', 'email_verified'])(
    'requires the %s claim',
    async (claim) => {
      const remainingClaims = Object.fromEntries(
        Object.entries(VALID_CLAIMS).filter(([claimName]) => claimName !== claim),
      )
      const credential = await signClaims(remainingClaims)

      await expect(verifierWithKeySet()(credential, CLIENT_ID, LOGIN_NONCE)).rejects.toMatchObject({
        code: 'INVALID_GOOGLE_TOKEN',
      })
    },
  )

  it('accepts a token exactly ten minutes old while it remains unexpired', async () => {
    const credential = await signClaims({ ...VALID_CLAIMS, iat: NOW_SECONDS - 600 })

    await expect(verifierWithKeySet()(credential, CLIENT_ID, LOGIN_NONCE)).resolves.toMatchObject({
      sub: VALID_CLAIMS.sub,
    })
  })

  // Google HTTP 시각이 로컬보다 약 1.8~2.1초 앞섰고 합성 +2초 토큰으로 같은 오류를 재현했다.
  // 사용자 실패 원인은 미확정이며, 발급 시각에만 최대 5초를 허용하는 명세로 기대값을 변경한다.
  it.each([1, 2, 5])(
    'accepts a signed token issued %i seconds ahead of the verifier',
    async (seconds) => {
      const credential = await signClaims({ ...VALID_CLAIMS, iat: NOW_SECONDS + seconds })

      await expect(verifierWithKeySet()(credential, CLIENT_ID, LOGIN_NONCE)).resolves.toMatchObject(
        {
          sub: VALID_CLAIMS.sub,
        },
      )
    },
  )

  it('uses one verification date for expiry and the exact ten-minute issue-age boundary', async () => {
    const now = vi
      .fn<() => Date>()
      .mockReturnValueOnce(NOW)
      .mockReturnValue(new Date(NOW.getTime() + 1000))
    const credential = await signClaims({ ...VALID_CLAIMS, iat: NOW_SECONDS - 600 })
    const verify = createGoogleVerifier({ keySet: LOCAL_KEY_SET, now })

    await expect(verify(credential, CLIENT_ID, LOGIN_NONCE)).resolves.toMatchObject({
      sub: VALID_CLAIMS.sub,
    })
    expect(now).toHaveBeenCalledOnce()
  })

  it.each(['', 'not-a-jwt', 'a.b.c=', `${'a'.repeat(16 * 1024)}.b.c`, 'é.b.c'])(
    'rejects malformed or oversized credential %s before key resolution',
    async (credential) => {
      const readKey = vi.fn(LOCAL_KEY_SET)

      await expect(
        verifierWithKeySet(readKey)(credential, CLIENT_ID, LOGIN_NONCE),
      ).rejects.toMatchObject({ code: 'INVALID_GOOGLE_TOKEN' })
      expect(readKey).not.toHaveBeenCalled()
    },
  )

  it.each([
    { clientId: '', nonce: LOGIN_NONCE },
    { clientId: CLIENT_ID, nonce: '' },
    { clientId: CLIENT_ID, nonce: ' '.repeat(5) },
    { clientId: CLIENT_ID, nonce: 'n'.repeat(257) },
  ])('rejects missing or invalid login context $clientId / $nonce', async ({ clientId, nonce }) => {
    const readKey = vi.fn(LOCAL_KEY_SET)
    const credential = await signClaims()

    await expect(verifierWithKeySet(readKey)(credential, clientId, nonce)).rejects.toMatchObject({
      code: 'INVALID_GOOGLE_TOKEN',
    })
    expect(readKey).not.toHaveBeenCalled()
  })

  it('rejects an unknown signing key as an invalid credential', async () => {
    const credential = await new SignJWT(VALID_CLAIMS)
      .setProtectedHeader({ alg: 'RS256', kid: 'unknown-key' })
      .sign(SIGNING_KEYS.privateKey)

    await expect(verifierWithKeySet()(credential, CLIENT_ID, LOGIN_NONCE)).rejects.toMatchObject({
      code: 'INVALID_GOOGLE_TOKEN',
    })
  })

  it.each([
    new TypeError('network failure with private upstream detail'),
    new errors.JWKSTimeout(),
    new errors.JOSEError('Expected 200 OK from the JSON Web Key Set HTTP response'),
    new errors.JOSEError('Failed to parse the JSON Web Key Set HTTP response as JSON'),
    new errors.JWKSInvalid('malformed key set'),
    new errors.JWKInvalid('malformed key'),
    new errors.JWKSMultipleMatchingKeys(),
  ])('separates public-key service failure from invalid credentials: %s', async (failure) => {
    const readKey: JWTVerifyGetKey = async () => {
      throw failure
    }
    const credential = await signClaims()

    await expect(
      verifierWithKeySet(readKey)(credential, CLIENT_ID, LOGIN_NONCE),
    ).rejects.toMatchObject({
      name: 'GoogleVerificationError',
      code: 'GOOGLE_UNAVAILABLE',
    })
  })

  it('does not attach the token claims or upstream secret to a public verification error', async () => {
    const readKey: JWTVerifyGetKey = async () => {
      throw new Error('private-upstream-secret')
    }
    const credential = await signClaims()
    const failure = await verifierWithKeySet(readKey)(credential, CLIENT_ID, LOGIN_NONCE).catch(
      (error: unknown) => error,
    )

    expect(failure).toBeInstanceOf(GoogleVerificationError)
    expect(JSON.stringify(failure)).not.toContain('private-upstream-secret')
    expect(JSON.stringify(failure)).not.toContain(credential)
    expect(failure).not.toHaveProperty('cause')
    expect(failure).not.toHaveProperty('payload')
  })
})

describe('public Google key cache observations', () => {
  function publicKeyResponse() {
    return Response.json({
      keys: [{ ...PUBLIC_KEY, alg: 'RS256', use: 'sig', kid: SIGNING_KEY_ID }],
    })
  }

  async function observedVerifier(observations: GoogleJwksObservation[]) {
    vi.resetModules()
    const module = await import('./google.ts')
    return module.createGoogleVerifier({
      now: () => NOW,
      observeJwks: (observation) => observations.push(observation),
    })
  }

  it('lazily identifies the unchanged singleton and records initial then fresh key selection', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(NOW.getTime())
    const randomId = vi.spyOn(crypto, 'randomUUID')
    const fetch = vi.fn(async () => publicKeyResponse())
    vi.stubGlobal('fetch', fetch)
    const observations: GoogleJwksObservation[] = []
    const verify = await observedVerifier(observations)
    expect(randomId).not.toHaveBeenCalled()
    const credential = await signClaims()
    await verify(credential, CLIENT_ID, LOGIN_NONCE)
    await verify(credential, CLIENT_ID, LOGIN_NONCE)

    expect(fetch).toHaveBeenCalledOnce()
    expect(randomId).toHaveBeenCalledOnce()
    expect(observations).toHaveLength(2)
    expect(observations[0]).toMatchObject({
      cacheStateBefore: 'initial',
      freshBefore: false,
      freshAfter: true,
      hasLoadedBefore: false,
      hasLoadedAfter: true,
      lastSuccessfulKeyResolutionAtBefore: null,
      lastSuccessfulKeyResolutionAtAfter: NOW.getTime(),
      keyResolved: true,
      concurrent: false,
    })
    expect(observations[1]).toMatchObject({
      cacheInstanceId: observations[0]?.cacheInstanceId,
      cacheStateBefore: 'fresh',
      freshBefore: true,
      freshAfter: true,
      hasLoadedBefore: true,
      lastSuccessfulKeyResolutionAtBefore: NOW.getTime(),
      concurrent: false,
    })
    const serialized = JSON.stringify(observations)
    for (const privateValue of [credential, SIGNING_KEY_ID, VALID_CLAIMS.sub, VALID_CLAIMS.email])
      expect(serialized).not.toContain(privateValue)
    expect(serialized).not.toContain('jwks')
    expect(serialized).not.toContain('cpu')
  })

  it('uses the resolver fresh flag at the actual ten-minute cache boundary', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(NOW.getTime())
    const fetch = vi.fn(async () => publicKeyResponse())
    vi.stubGlobal('fetch', fetch)
    const observations: GoogleJwksObservation[] = []
    const verify = await observedVerifier(observations)
    const credential = await signClaims()
    await verify(credential, CLIENT_ID, LOGIN_NONCE)
    clock.mockReturnValue(NOW.getTime() + 599_999)
    await verify(credential, CLIENT_ID, LOGIN_NONCE)
    clock.mockReturnValue(NOW.getTime() + 600_000)
    await verify(credential, CLIENT_ID, LOGIN_NONCE)

    expect(fetch).toHaveBeenCalledTimes(2)
    expect(observations[1]?.cacheStateBefore).toBe('fresh')
    expect(observations[2]).toMatchObject({
      cacheInstanceId: observations[0]?.cacheInstanceId,
      cacheStateBefore: 'expired',
      freshBefore: false,
      freshAfter: true,
      lastSuccessfulKeyResolutionAtBefore: NOW.getTime() + 599_999,
      keyResolved: true,
      concurrent: false,
    })
  })

  it('marks overlapping resolutions unconfirmed rather than assigning a fetch to either request', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(NOW.getTime())
    let completeFetch: ((response: Response) => void) | undefined
    const pending = new Promise<Response>((resolve) => {
      completeFetch = resolve
    })
    const fetch = vi.fn(() => pending)
    vi.stubGlobal('fetch', fetch)
    const observations: GoogleJwksObservation[] = []
    const verify = await observedVerifier(observations)
    const credential = await signClaims()
    const first = verify(credential, CLIENT_ID, LOGIN_NONCE)
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled())
    const second = verify(credential, CLIENT_ID, LOGIN_NONCE)
    if (!completeFetch) throw new Error('가상 공개 키 응답을 준비하지 못했습니다.')
    completeFetch(publicKeyResponse())
    await Promise.all([first, second])

    expect(observations).toHaveLength(2)
    expect(observations.every((entry) => entry.concurrent)).toBe(true)
    expect(observations.every((entry) => entry.cacheStateBefore === 'concurrent')).toBe(true)
    expect(JSON.stringify(observations)).not.toContain('fetchCount')
  })

  it('keeps a failed public key lookup observable without leaking its upstream error', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('private-upstream-detail')
      }),
    )
    const observations: GoogleJwksObservation[] = []
    const verify = await observedVerifier(observations)
    const credential = await signClaims()
    await expect(verify(credential, CLIENT_ID, LOGIN_NONCE)).rejects.toMatchObject({
      code: 'GOOGLE_UNAVAILABLE',
    })
    expect(observations[0]).toMatchObject({
      cacheStateBefore: 'initial',
      freshAfter: false,
      keyResolved: false,
      lastSuccessfulKeyResolutionAtAfter: null,
    })
    expect(JSON.stringify(observations)).not.toContain('private-upstream-detail')
  })

  it('does not enable cache observation for injected test keys or ordinary verification', async () => {
    const observe = vi.fn()
    const credential = await signClaims()
    await createGoogleVerifier({ keySet: LOCAL_KEY_SET, now: () => NOW, observeJwks: observe })(
      credential,
      CLIENT_ID,
      LOGIN_NONCE,
    )
    expect(observe).not.toHaveBeenCalled()

    vi.resetModules()
    const module = await import('./google.ts')
    const randomId = vi.spyOn(crypto, 'randomUUID')
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => publicKeyResponse()),
    )
    await module.createGoogleVerifier({ now: () => NOW })(credential, CLIENT_ID, LOGIN_NONCE)
    expect(randomId).not.toHaveBeenCalled()
  })

  it('keeps the real verification result when an optional observer throws', async () => {
    vi.resetModules()
    const module = await import('./google.ts')
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => publicKeyResponse()),
    )
    const credential = await signClaims()
    const verify = module.createGoogleVerifier({
      now: () => NOW,
      observeJwks: () => {
        throw new Error('private-observer-failure')
      },
    })
    await expect(verify(credential, CLIENT_ID, LOGIN_NONCE)).resolves.toMatchObject({
      sub: VALID_CLAIMS.sub,
    })
  })
})
