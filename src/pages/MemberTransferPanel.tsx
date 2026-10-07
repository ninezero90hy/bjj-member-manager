import { GoogleSheetsExportPanel } from './GoogleSheetsExportPanel'
import { useEffect, useRef, useState } from 'react'
import type { Branch } from '../config/branches'
import type { ImportRow } from '../domain/memberTransfer'
import { useAdminAuth } from '../hooks/useAdminAuth'
import { useMemberImport } from '../hooks/useMemberImport'
import {
  readMemberWorkbook,
  memberWorkbook,
  downloadMemberWorkbook,
} from '../services/memberSpreadsheet'
import { loadMemberSnapshot } from '../services/memberTransfer'
import { requiresAdminSessionRefresh } from '../services/adminAuth'

export function MemberTransferPanel({ branch, onClose }: { branch: Branch; onClose: () => void }) {
  const { session, refreshSession } = useAdminAuth()
  const [rows, setRows] = useState<ImportRow[]>([])
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [sheetsBusy, setSheetsBusy] = useState(false)
  const operation = useRef<AbortController | undefined>(undefined)
  const saving = useMemberImport(branch.id)
  useEffect(() => () => operation.current?.abort(), [])
  const run = async (action: (signal: AbortSignal) => Promise<void>) => {
    if (operation.current) return
    const controller = new AbortController()
    operation.current = controller
    setBusy(true)
    setMessage('')
    try {
      await action(controller.signal)
    } catch (failure) {
      if (controller.signal.aborted) return
      if (requiresAdminSessionRefresh(failure)) {
        setRows([])
        void refreshSession()
        return
      }
      setMessage(failure instanceof Error ? failure.message : '파일 처리에 실패했습니다.')
    } finally {
      if (!controller.signal.aborted) setBusy(false)
      operation.current = undefined
    }
  }
  if (!session) return null
  return (
    <section className="panel form-input-section" aria-label="회원 파일 가져오기·내보내기">
      <h2>{branch.name} 회원 가져오기·내보내기</h2>
      <p className="helper-text">
        신규 회원의 기본정보만 등록합니다. 기존 회원 수정·회원권·결제·출석 이관은 포함하지 않습니다.
        전체 지점 기본정보 내보내기에는 탈퇴 회원도 포함됩니다. 개인정보가 포함된 파일은 안전하게
        보관해주세요.
      </p>
      <div className="toolbar">
        <button
          className="button button-outline"
          disabled={busy || saving.busy}
          onClick={() =>
            void run(async (signal) => {
              const file = await memberWorkbook()
              if (!signal.aborted) downloadMemberWorkbook(file, 'MAT-신규회원-양식.xlsx')
            })
          }
        >
          신규 회원 엑셀 양식
        </button>
        <button
          className="button button-outline"
          disabled={busy || saving.busy}
          onClick={() =>
            void run(async (signal) => {
              const snapshot = await loadMemberSnapshot(branch.id, session.admin.version, signal)
              const file = await memberWorkbook(snapshot.members)
              if (!signal.aborted) {
                downloadMemberWorkbook(file, `MAT-${branch.slug}-회원.xlsx`)
                setMessage(`${snapshot.members.length}명 내보내기 파일을 생성했습니다.`)
              }
            })
          }
        >
          지점 전체 엑셀 내보내기
        </button>
      </div>
      <label className="form-input-field">
        신규 회원 XLSX 선택
        <input
          type="file"
          accept=".xlsx"
          disabled={busy || saving.locked}
          onChange={(event) => {
            const file = event.target.files?.[0]
            setRows([])
            if (file)
              void run(async (signal) => {
                const reviewed = await readMemberWorkbook(file)
                if (!signal.aborted) setRows(reviewed)
              })
          }}
        />
      </label>
      <p className="helper-text">
        양식 열과 순서를 유지하고 전화번호·등록일(YYYY-MM-DD)을 텍스트로 입력해주세요. 최대
        500명·2MB, 단일 시트이며 수식은 허용하지 않습니다. 완전히 같은 행은 오류로 표시합니다. 같은
        전화번호의 가족은 각각 등록할 수 있습니다.
      </p>
      {rows.length > 0 && (
        <>
          <p role="status">
            검토 {rows.length}행 · 오류 {rows.filter((row) => row.error).length}행 · 저장 확인{' '}
            {saving.saved}명
          </p>
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>행</th>
                  <th>이름</th>
                  <th>전화번호</th>
                  <th>검토 결과</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.row}>
                    <td>{row.row}</td>
                    <td>{row.input?.name ?? '—'}</td>
                    <td>{row.input?.phone ?? '—'}</td>
                    <td>{row.error ?? '신규 등록 가능'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <button
            className="button button-primary"
            disabled={
              busy || saving.busy || rows.some((row) => row.error) || saving.saved === rows.length
            }
            onClick={() => void saving.submit(rows)}
          >
            {saving.locked ? '같은 가져오기 다시 확인' : `${rows.length}명 신규 등록`}
          </button>
        </>
      )}
      {(message || saving.error) && <p role="alert">{saving.error || message}</p>}
      {saving.locked && (
        <p className="helper-text">
          행마다 저장이 확정됩니다. 오류가 나면 다음 행은 진행하지 않고 확인된 행은 재등록하지
          않습니다. 화면을 닫으면 이 작업을 이어서 확인할 수 없으므로 회원 목록에서 결과를 먼저
          확인해주세요.
        </p>
      )}
      <GoogleSheetsExportPanel key={branch.id} branch={branch} onBusyChange={setSheetsBusy} />
      <div className="toolbar">
        <button
          className="button button-outline"
          disabled={busy || saving.busy || sheetsBusy}
          onClick={onClose}
        >
          가져오기·내보내기 닫기
        </button>
      </div>
    </section>
  )
}
