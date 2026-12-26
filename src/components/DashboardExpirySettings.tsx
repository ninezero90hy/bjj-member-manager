import { Settings } from 'lucide-react'
import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react'
import { useMatch, useRevalidator } from 'react-router'
import type { Branch } from '../config/branches'
import { MAX_DASHBOARD_EXPIRY_DAYS, MIN_DASHBOARD_EXPIRY_DAYS } from '../domain/adminDashboard'
import { useAdminAuth } from '../hooks/useAdminAuth'
import { useAdminMutation } from '../hooks/useAdminMutation'
import {
  loadDashboardExpirySettings,
  saveDashboardExpirySettings,
} from '../services/adminDashboard'
import { AdminPortalActionDialog } from './AdminPortalActionDialog'
import { AdminSaveRetryDialog } from './AdminSaveRetryDialog'
import { SelectControl } from './SelectControl'
import { Button } from './ui/button'

const TITLE = '만료 예정 기간 설정'
const EXPIRY_OPTIONS = Array.from(
  { length: MAX_DASHBOARD_EXPIRY_DAYS - MIN_DASHBOARD_EXPIRY_DAYS + 1 },
  (_, index) => MIN_DASHBOARD_EXPIRY_DAYS + index,
)

function DashboardExpiryDialog({
  branch,
  version,
  openerRef,
  onClose,
  onSaved,
}: {
  branch: Branch
  version: number
  openerRef: RefObject<HTMLButtonElement | null>
  onClose: () => void
  onSaved: () => void
}) {
  const fieldId = useId()
  const [days, setDays] = useState<number>()
  const [loadFailed, setLoadFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const mutation = useAdminMutation()

  useEffect(() => {
    const operation = new AbortController()
    void loadDashboardExpirySettings(branch.id, version, operation.signal)
      .then((value) => {
        if (!operation.signal.aborted) setDays(value)
      })
      .catch(() => {
        if (!operation.signal.aborted) setLoadFailed(true)
      })
    return () => operation.abort()
  }, [branch.id, version, attempt])

  async function save() {
    if (days === undefined) return
    const saved = await mutation.submit((key, csrf, currentVersion, signal) =>
      saveDashboardExpirySettings(branch.id, currentVersion, { days, csrf, key }, signal),
    )
    if (saved) onSaved()
  }

  function retryLoad() {
    setLoadFailed(false)
    setAttempt((current) => current + 1)
  }

  return (
    <AdminPortalActionDialog
      open
      title={TITLE}
      description={`${branch.name} 도장 현황에 적용됩니다.`}
      closeDisabled={mutation.locked}
      saveUnconfirmed={mutation.saveUnconfirmed}
      busy={mutation.busy || (days === undefined && !loadFailed)}
      onClose={onClose}
      kind="dialog"
      openerRef={openerRef}
    >
      <form
        className="dashboard-expiry-settings-form"
        onSubmit={(event) => {
          event.preventDefault()
          void save()
        }}
      >
        <label htmlFor={fieldId}>만료 예정 기간</label>
        <SelectControl
          id={fieldId}
          value={days ?? ''}
          disabled={days === undefined || mutation.locked}
          onChange={(event) => setDays(Number(event.target.value))}
        >
          {days === undefined && (
            <option value="">{loadFailed ? '기간 조회 실패' : '기간을 확인하는 중입니다'}</option>
          )}
          {EXPIRY_OPTIONS.map((option) => (
            <option key={option} value={option}>
              {option}일
            </option>
          ))}
        </SelectControl>
        {loadFailed && (
          <div>
            <p role="alert">만료 예정 기간을 불러오지 못했습니다.</p>
            <Button type="button" variant="outline" onClick={retryLoad}>
              다시 불러오기
            </Button>
          </div>
        )}
        {mutation.error && <p role="alert">{mutation.error}</p>}
        <div className="admin-action-footer">
          <Button type="button" variant="outline" onClick={onClose} disabled={mutation.locked}>
            취소
          </Button>
          <Button type="submit" disabled={days === undefined || mutation.locked}>
            {mutation.busy ? '저장 중…' : '저장'}
          </Button>
        </div>
        {mutation.retryState && (
          <AdminSaveRetryDialog
            state={mutation.retryState}
            onRetry={() =>
              void mutation.retry().then((saved) => {
                if (saved) onSaved()
              })
            }
          />
        )}
      </form>
    </AdminPortalActionDialog>
  )
}

/** 헤더가 전환되어도 설정 창과 같은 요청을 유지하고, 홈에서 저장하면 집계를 다시 조회한다. */
export function DashboardExpirySettings({
  branch,
  available,
  scopeKey,
  children,
}: {
  branch: Branch | undefined
  available: boolean
  scopeKey: string
  children: (trigger: ReactNode) => ReactNode
}) {
  const { session } = useAdminAuth()
  const [openScope, setOpenScope] = useState<string>()
  const opener = useRef<HTMLButtonElement>(null)
  const home = useMatch('/admin/:branchSlug')
  const { revalidate } = useRevalidator()
  if (openScope !== undefined && openScope !== scopeKey) setOpenScope(undefined)
  const version =
    branch && session?.dojos.some((dojo) => dojo.id === branch.id)
      ? session.admin.version
      : undefined

  const trigger = available && version !== undefined && (
    <Button
      ref={opener}
      size="icon"
      variant="outline"
      type="button"
      className="mobile-header-icon dashboard-expiry-settings-trigger"
      aria-label={TITLE}
      aria-haspopup="dialog"
      data-return-protected
      onClick={() => setOpenScope(scopeKey)}
    >
      <Settings size={20} aria-hidden="true" />
    </Button>
  )
  return (
    <>
      {children(trigger)}
      {openScope === scopeKey && branch && version !== undefined && (
        <DashboardExpiryDialog
          key={scopeKey}
          branch={branch}
          version={version}
          openerRef={opener}
          onClose={() => setOpenScope(undefined)}
          onSaved={() => {
            setOpenScope(undefined)
            if (home?.params.branchSlug === branch.slug) void revalidate()
          }}
        />
      )}
    </>
  )
}
