import { expect, it } from 'vitest'
import measurement from './google-key-lifecycle-measurement.ts'

it('keeps the public probe disabled outside the explicit development measurement environment', async () => {
  const request = new Request('https://fixture.invalid/api/runtime/public-key-lifecycle')
  expect((await measurement.fetch(request, {})).status).toBe(503)
  expect(
    (
      await measurement.fetch(request, {
        APP_ENV: 'production',
        AUTH_MEASUREMENT_ENABLED: 'true',
        AUTH_ENABLED: 'true',
        PREVIEW_ENABLED: 'true',
      })
    ).status,
  ).toBe(503)
  expect(
    (
      await measurement.fetch(new Request(request.url, { method: 'POST' }), {
        APP_ENV: 'development',
        AUTH_MEASUREMENT_ENABLED: 'true',
        AUTH_ENABLED: 'true',
        PREVIEW_ENABLED: 'true',
      })
    ).status,
  ).toBe(405)
})

it('delegates existing authentication paths to the unchanged measurement router', async () => {
  const response = await measurement.fetch(new Request('https://fixture.invalid/api/admin/me'), {})
  expect(response.status).toBe(503)
  expect(await response.json()).toMatchObject({ code: 'MEASUREMENT_NOT_CONFIGURED' })
})
