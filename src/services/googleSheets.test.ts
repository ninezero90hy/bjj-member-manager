import { afterEach, expect, it, vi } from 'vitest'
import { requestActivity } from './requestActivity'
import {
  spreadsheetIdFromInput,
  memberSheetRequest,
  writeMemberSheet,
  prepareSheetsAuthorization,
  GOOGLE_SHEETS_SCOPE,
} from './googleSheets'
const spreadsheetId = 'synthetic-spreadsheet-123456'
const snapshot = {
  branchId: 'suwon',
  members: [
    {
      id: 'synthetic-first',
      name: '가상',
      phone: '01011111234',
      registeredDate: '2026-10-07',
      note: '=IMPORTXML("private")',
    },
  ],
}
afterEach(() => vi.unstubAllGlobals())
it('accepts only Google HTTPS spreadsheet IDs and rejects malicious or private destinations', () => {
  expect(
    spreadsheetIdFromInput(`https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit#gid=0`),
  ).toBe(spreadsheetId)
  expect(spreadsheetIdFromInput(spreadsheetId)).toBe(spreadsheetId)
  for (const input of [
    'http://docs.google.com/spreadsheets/d/' + spreadsheetId,
    'https://evil.test/spreadsheets/d/' + spreadsheetId,
    'https://user:password@docs.google.com/spreadsheets/d/' + spreadsheetId,
    'javascript:alert(1)',
    'short',
  ])
    expect(() => spreadsheetIdFromInput(input)).toThrow()
})
it('sends an atomic new tab plus literal string cells and verifies the created tab result', async () => {
  const request = vi.fn<typeof fetch>().mockResolvedValue(
    Response.json({
      spreadsheetId,
      replies: [{ addSheet: { properties: { sheetId: 123 } } }, {}],
    }),
  )
  vi.stubGlobal('fetch', request)
  const completion = writeMemberSheet(
    'synthetic-google-token',
    spreadsheetId,
    123,
    'MAT 가상',
    snapshot,
    new AbortController().signal,
  )
  expect(requestActivity.getSnapshot()).toBe(true)
  await completion
  expect(requestActivity.getSnapshot()).toBe(false)
  expect(request).toHaveBeenCalledTimes(1)
  expect(request.mock.calls[0][0]).toBe(
    `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}:batchUpdate`,
  )
  expect(request.mock.calls[0][1]).toMatchObject({
    credentials: 'omit',
    headers: { Authorization: 'Bearer synthetic-google-token' },
  })
  expect(
    memberSheetRequest(snapshot, 123, 'MAT 가상').requests[1].updateCells?.rows[1].values[2]
      .userEnteredValue,
  ).toEqual({ stringValue: '01011111234' })
  expect(
    memberSheetRequest(snapshot, 123, 'MAT 가상').requests[1].updateCells?.rows[1].values[4]
      .userEnteredValue,
  ).toEqual({ stringValue: '=IMPORTXML("private")' })
})
it.each([403, 429, 503, 200])(
  'does not retry or claim completion on failed/mismatched Google response %s',
  async (status) => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        Response.json({ spreadsheetId: 'other', private: 'synthetic-token' }, { status }),
      )
    vi.stubGlobal('fetch', request)
    await expect(
      writeMemberSheet('token', spreadsheetId, 123, 'MAT', snapshot, new AbortController().signal),
    ).rejects.toThrow('확인하지 못했습니다')
    expect(requestActivity.getSnapshot()).toBe(false)
    expect(request).toHaveBeenCalledTimes(1)
  },
)
it('requests separate Sheets consent only from the prepared user action, checking granted scope', async () => {
  const request = vi.fn()
  const initialize = vi
    .fn<(options: Record<string, unknown>) => unknown>()
    .mockImplementation((options) => ({
      requestAccessToken: () => {
        request()
        if (typeof options.callback === 'function')
          options.callback({ access_token: 'synthetic-token' })
      },
    }))
  const granted = vi.fn().mockReturnValue(true)
  vi.stubGlobal('window', {
    google: {
      accounts: { id: {}, oauth2: { initTokenClient: initialize, hasGrantedAllScopes: granted } },
    },
  })
  const authorize = await prepareSheetsAuthorization('synthetic-client')
  expect(request).not.toHaveBeenCalled()
  expect(await authorize(new AbortController().signal)).toBe('synthetic-token')
  expect(initialize.mock.calls[0][0]).toMatchObject({
    client_id: 'synthetic-client',
    scope: GOOGLE_SHEETS_SCOPE,
    include_granted_scopes: false,
  })
  expect(granted).toHaveBeenCalledWith({ access_token: 'synthetic-token' }, GOOGLE_SHEETS_SCOPE)
})

it('preserves the Google SDK client receiver and prototype methods', async () => {
  const response = { access_token: 'synthetic-token' }
  class TokenClient {
    readonly receive: (response: unknown) => void
    constructor(receive: (response: unknown) => void) {
      this.receive = receive
    }
    requestAccessToken() {
      this.receive(response)
    }
  }
  const initialize = (options: Record<string, unknown>) =>
    new TokenClient((reply) => {
      if (typeof options.callback === 'function') options.callback(reply)
    })
  const oauth = {
    initTokenClient: initialize,
    hasGrantedAllScopes(): boolean {
      return this === oauth
    },
  }
  vi.stubGlobal('window', {
    google: {
      accounts: {
        id: {},
        oauth2: oauth,
      },
    },
  })
  const authorize = await prepareSheetsAuthorization('synthetic-client')
  expect(await authorize(new AbortController().signal)).toBe('synthetic-token')
})
