import { generateKeyPair, exportJWK, createRemoteJWKSet, customFetch } from 'jose'
import { afterEach, expect, it, vi } from 'vitest'
import probe, { googleKeyLifecycleResponse } from './google-key-lifecycle-probe.ts'
import { GOOGLE_JWKS_CACHE_MILLISECONDS } from './auth/google.ts'

afterEach(() => vi.restoreAllMocks())

it('rejects production and unexpected paths or methods before starting a probe', () => {
  const url = 'https://fixture.invalid/public-key-lifecycle'
  expect(
    probe.fetch(new Request(url), { APP_ENV: 'production', GOOGLE_KEY_PROBE_ENABLED: 'true' })
      .status,
  ).toBe(503)
  expect(probe.fetch(new Request(url), { APP_ENV: 'development' }).status).toBe(503)
  const environment = { APP_ENV: 'development', GOOGLE_KEY_PROBE_ENABLED: 'true' }
  expect(probe.fetch(new Request('https://fixture.invalid/'), environment).status).toBe(404)
  expect(probe.fetch(new Request(url, { method: 'POST' }), environment).status).toBe(405)
})

it('keeps one resolver and distinguishes warm reuse from expired automatic fetch', async () => {
  const { publicKey } = await generateKeyPair('RS256')
  const jwk = await exportJWK(publicKey)
  let clock = 1_000_000
  vi.spyOn(Date, 'now').mockImplementation(() => clock)
  const fetchKeys = vi.fn(async () =>
    Response.json({ keys: [{ ...jwk, kid: 'fixture', alg: 'RS256', use: 'sig' }] }),
  )
  const createKeySet = vi.fn(() =>
    createRemoteJWKSet(new URL('https://fixture.invalid/keys'), {
      cacheMaxAge: GOOGLE_JWKS_CACHE_MILLISECONDS,
      cooldownDuration: 30_000,
      timeoutDuration: 5_000,
      [customFetch]: fetchKeys,
    }),
  )
  const response = googleKeyLifecycleResponse({
    createKeySet,
    sleep: async (milliseconds) => {
      clock += milliseconds
    },
  })
  const lines: unknown[] = (await response.text())
    .trim()
    .split('\n')
    .map((line: string) => JSON.parse(line))
  expect(createKeySet).toHaveBeenCalledOnce()
  expect(fetchKeys).toHaveBeenCalledTimes(2)
  expect(lines[0]).toMatchObject({ phase: 'initial-fetch', freshBefore: false, freshAfter: true })
  expect(lines[1]).toMatchObject({ phase: 'warm-resolution', freshBefore: true, freshAfter: true })
  expect(lines.at(-1)).toMatchObject({
    phase: 'ttl-resolution',
    freshBefore: false,
    freshAfter: true,
  })
})

it('reports a public key fetch failure without exposing its error', async () => {
  const response = googleKeyLifecycleResponse({
    createKeySet: () =>
      createRemoteJWKSet(new URL('https://fixture.invalid/keys'), {
        [customFetch]: async () => {
          throw new Error('fixture-private-error')
        },
      }),
  })
  const content = await response.text()
  expect(content).toContain('probe-failed')
  expect(content).not.toContain('fixture-private-error')
})
