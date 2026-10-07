import { loadIdentityScript } from './googleIdentity'
import { requestActivity } from './requestActivity'
import type { MemberSnapshot } from '../domain/memberTransfer'
import { memberTransferTable } from '../domain/memberTransfer'

export const GOOGLE_SHEETS_SCOPE = 'https://www.googleapis.com/auth/spreadsheets'
const GOOGLE_AUTHORIZATION_TIMEOUT_MS = 120_000
const GOOGLE_WRITE_TIMEOUT_MS = 15_000
const SHEET_ID_PATTERN = /^[A-Za-z0-9_-]{20,200}$/u
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function record(value: unknown): Record<string, unknown> | undefined {
  if (!isRecord(value)) return
  return value
}

/** HTTPS Google 문서 주소 또는 문서 ID만 받아 다른 출처로의 전송을 막는다. */
export function spreadsheetIdFromInput(input: string): string {
  const trimmed = input.trim()
  if (SHEET_ID_PATTERN.test(trimmed)) return trimmed
  try {
    const url = new URL(trimmed)
    const id = /^\/spreadsheets\/d\/([A-Za-z0-9_-]{20,200})(?:\/|$)/u.exec(url.pathname)?.[1]
    if (url.origin === 'https://docs.google.com' && !url.username && !url.password && id) return id
  } catch {
    /* 잘못된 주소도 아래에서 거절한다. */
  }
  throw new Error('Google 스프레드시트 HTTPS 주소 또는 문서 ID를 확인해주세요.')
}

/** 팝업 준비만 수행한다. 반환한 함수는 사용자 클릭에서 호출하며 토큰은 메모리에서만 사용한다. */
export async function prepareSheetsAuthorization(clientId: string) {
  await loadIdentityScript()
  const google = 'google' in window ? record(window.google) : undefined
  const oauth = record(record(google?.accounts)?.oauth2)
  if (
    typeof oauth?.initTokenClient !== 'function' ||
    typeof oauth.hasGrantedAllScopes !== 'function'
  )
    throw new Error('Google 시트 권한 화면을 불러오지 못했습니다.')
  const initialize = oauth.initTokenClient.bind(oauth)
  const granted = oauth.hasGrantedAllScopes.bind(oauth)
  return (signal: AbortSignal): Promise<string> =>
    new Promise((resolve, reject) => {
      const finish = (token?: string) => {
        clearTimeout(timeout)
        signal.removeEventListener('abort', cancel)
        if (token) {
          resolve(token)
          return
        }
        reject(new Error('Google 시트 권한 동의를 확인하지 못했습니다.'))
      }
      const cancel = () => finish()
      const timeout = setTimeout(cancel, GOOGLE_AUTHORIZATION_TIMEOUT_MS)
      signal.addEventListener('abort', cancel, { once: true })
      if (signal.aborted) {
        finish()
        return
      }
      const createClient = () =>
        initialize({
          client_id: clientId,
          scope: GOOGLE_SHEETS_SCOPE,
          include_granted_scopes: false,
          callback: (response: unknown) => {
            if (signal.aborted) return
            const token = record(response)?.access_token
            if (
              typeof token !== 'string' ||
              !token ||
              granted(response, GOOGLE_SHEETS_SCOPE) !== true
            ) {
              finish()
              return
            }
            finish(token)
          },
          error_callback: () => finish(),
        })
      try {
        const client = record(createClient())
        if (typeof client?.requestAccessToken !== 'function') {
          finish()
          return
        }
        client.requestAccessToken({ prompt: 'consent' })
      } catch {
        finish()
      }
    })
}

/** 새 탭과 문자열 셀 기록을 하나의 Google batch로 보낸다. 기존 탭은 수정하지 않는다. */
export function memberSheetRequest(snapshot: MemberSnapshot, sheetId: number, title: string) {
  return {
    requests: [
      {
        addSheet: {
          properties: {
            sheetId,
            title,
            gridProperties: {
              rowCount: Math.max(snapshot.members.length + 1, 2),
              columnCount: 5,
              frozenRowCount: 1,
            },
          },
        },
      },
      {
        updateCells: {
          start: { sheetId, rowIndex: 0, columnIndex: 0 },
          rows: memberTransferTable(snapshot.members).map((row) => ({
            values: row.map((text) => ({ userEnteredValue: { stringValue: text } })),
          })),
          fields: 'userEnteredValue',
        },
      },
    ],
  }
}

/** Google 기록 결과 미확정 시 새 요청을 자동 생성하지 않고 사용자가 대상 탭을 확인하도록 한다. */
export async function writeMemberSheet(
  token: string,
  spreadsheetId: string,
  sheetId: number,
  title: string,
  snapshot: MemberSnapshot,
  signal: AbortSignal,
): Promise<void> {
  if (!SHEET_ID_PATTERN.test(spreadsheetId)) throw new Error('시트 문서 ID를 확인해주세요.')
  const controller = new AbortController()
  const cancel = () => controller.abort()
  signal.addEventListener('abort', cancel, { once: true })
  const timeout = setTimeout(cancel, GOOGLE_WRITE_TIMEOUT_MS)
  if (signal.aborted) controller.abort()
  const finishActivity = requestActivity.start()
  try {
    const response = await fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}:batchUpdate`,
      {
        method: 'POST',
        signal: controller.signal,
        credentials: 'omit',
        cache: 'no-store',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(memberSheetRequest(snapshot, sheetId, title)),
      },
    )
    const result: unknown = await response.json()
    const reply = record(result)
    const replies = reply?.replies
    const first = Array.isArray(replies) ? record(replies[0]) : undefined
    const properties = record(record(first?.addSheet)?.properties)
    if (!response.ok || reply?.spreadsheetId !== spreadsheetId || properties?.sheetId !== sheetId)
      throw new Error('SHEET_UNCONFIRMED')
  } catch {
    throw new Error(
      'Google 시트 기록 결과를 확인하지 못했습니다. 대상 탭에서 결과를 먼저 확인해주세요. 자동 재전송은 하지 않습니다.',
    )
  } finally {
    clearTimeout(timeout)
    signal.removeEventListener('abort', cancel)
    finishActivity()
  }
}
