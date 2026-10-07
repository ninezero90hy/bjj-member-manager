import { useEffect, useRef, useState } from 'react'
import type { Branch } from '../config/branches'
import { useAdminAuth } from '../hooks/useAdminAuth'
import { adminAuth, requiresAdminSessionRefresh } from '../services/adminAuth'
import {
  prepareSheetsAuthorization,
  spreadsheetIdFromInput,
  writeMemberSheet,
} from '../services/googleSheets'
import { loadMemberSnapshot } from '../services/memberTransfer'

export function GoogleSheetsExportPanel({
  branch,
  onBusyChange,
}: {
  branch: Branch
  onBusyChange: (busy: boolean) => void
}) {
  const { session, refreshSession } = useAdminAuth()
  const [target, setTarget] = useState('')
  const [acknowledged, setAcknowledged] = useState(false)
  const [ready, setReady] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [resultUrl, setResultUrl] = useState('')
  const [preparation, setPreparation] = useState(0)
  const authorize = useRef<((signal: AbortSignal) => Promise<string>) | undefined>(undefined)
  const operation = useRef<AbortController | undefined>(undefined)
  useEffect(() => {
    const controller = new AbortController()
    void adminAuth
      .configuration(controller.signal)
      .then(async (configuration) => {
        if (!configuration.configured || !configuration.clientId)
          throw new Error('Google 클라이언트 설정을 확인해주세요.')
        const request = await prepareSheetsAuthorization(configuration.clientId)
        if (controller.signal.aborted) return
        authorize.current = request
        setReady(true)
        setMessage('')
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setMessage('Google 시트 권한 화면을 준비하지 못했습니다. 설정과 연결을 확인해주세요.')
      })
    return () => {
      controller.abort()
      operation.current?.abort()
      authorize.current = undefined
    }
  }, [preparation])
  async function submit() {
    if (!session || !authorize.current || operation.current || !acknowledged || resultUrl) return
    const controller = new AbortController()
    try {
      const id = spreadsheetIdFromInput(target)
      operation.current = controller
      setBusy(true)
      onBusyChange(true)
      setMessage('')
      const token = await authorize.current(controller.signal)
      const snapshot = await loadMemberSnapshot(branch.id, session.admin.version, controller.signal)
      if (controller.signal.aborted) return
      const sheetId = crypto.getRandomValues(new Uint32Array(1))[0] & 0x7fffffff
      const title = `MAT ${branch.name} ${new Date().toISOString().replaceAll(':', '-')} ${sheetId}`
      setResultUrl(`https://docs.google.com/spreadsheets/d/${id}/edit#gid=${sheetId}`)
      await writeMemberSheet(token, id, sheetId, title, snapshot, controller.signal)
      if (!controller.signal.aborted)
        setMessage(`${snapshot.members.length}명 Google 시트 내보내기를 확인했습니다.`)
    } catch (failure) {
      if (controller.signal.aborted) return
      if (requiresAdminSessionRefresh(failure)) {
        void refreshSession()
        return
      }
      setMessage(
        failure instanceof Error ? failure.message : 'Google 시트 내보내기를 확인하지 못했습니다.',
      )
    } finally {
      if (!controller.signal.aborted) {
        setBusy(false)
        onBusyChange(false)
      }
      operation.current = undefined
    }
  }
  return (
    <section className="form-input-section" aria-label="Google 시트 수동 내보내기">
      <h3>Google 시트로 수동 내보내기</h3>
      <p className="helper-text">
        지정 문서에 현재 지점 전체 기본정보를 새 탭으로 기록합니다. 기존 탭을 덮어쓰지 않으며 시트를
        수정해도 회원 정보는 변경되지 않습니다. 앱 로그인과 별도로 Google 시트 접근 권한에 동의해야
        합니다.
      </p>
      <label className="form-input-field">
        Google 스프레드시트 주소 또는 문서 ID
        <input
          value={target}
          onChange={(event) => setTarget(event.target.value)}
          disabled={busy || !!resultUrl}
        />
      </label>
      <label>
        <input
          type="checkbox"
          checked={acknowledged}
          disabled={busy || !!resultUrl}
          onChange={(event) => setAcknowledged(event.target.checked)}
        />{' '}
        전화번호·메모를 포함한 개인정보가 해당 문서의 공유 대상에게 공개될 수 있음을 확인했습니다.
      </label>
      <div className="toolbar">
        <button
          className="button button-outline"
          disabled={!ready || !acknowledged || busy || !!resultUrl}
          onClick={() => void submit()}
        >
          Google 동의 후 새 탭 내보내기
        </button>
        {!ready && (
          <button
            className="button button-outline"
            disabled={busy}
            onClick={() => setPreparation(preparation + 1)}
          >
            Google 시트 연결 다시 준비
          </button>
        )}
      </div>
      {message && <p role="status">{message}</p>}
      {resultUrl && (
        <p>
          <a href={resultUrl} target="_blank" rel="noopener noreferrer">
            Google 대상 탭 확인
          </a>{' '}
          · 새 내보내기는 이 화면을 닫고 다시 열어 시작해주세요. 내보내기 결과를 확인하지 못했다면
          먼저 대상 탭을 확인해주세요.
        </p>
      )}
    </section>
  )
}
