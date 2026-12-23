import { StrictMode, useEffect, useState } from 'react'
import { findBranch } from '../config/branches'
import {
  MAINTENANCE_CHECKING_MESSAGE,
  MAINTENANCE_MESSAGE,
  MAINTENANCE_RETURN_MESSAGE,
} from '../domain/maintenance'
import {
  MAINTENANCE_RESPONSE_EVENT,
  readMaintenanceState,
  type ServiceState,
} from '../services/maintenanceStatus'
import App from '../App'
import { BrandMark } from './BrandMark'
import { Alert } from './ui/alert'
import './ServiceMaintenanceGate.css'

const POLL_INTERVAL_MS = 15_000
const STATUS_TIMEOUT_MS = 5_000
const DRAFT_NOTICE_KEY = 'bjj-maintenance-unsaved'
const DIALOG_SELECTOR =
  'dialog[open], [role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]'
const EDIT_SCOPE_SELECTOR = 'form, [data-maintenance-edit-scope]'
type ResumeNotice = 'draft' | 'submitted'

const RESUME_MESSAGES = {
  draft: '저장하지 않은 입력이 있었습니다. 다시 입력해 주세요.',
  submitted: '점검 전 저장 요청이 있었습니다. 다시 처리하기 전에 저장 내역을 확인해 주세요.',
} as const

function readResumeNotice(): ResumeNotice | undefined {
  try {
    const notice = sessionStorage.getItem(DRAFT_NOTICE_KEY)
    if (notice === 'draft' || notice === 'submitted') return notice
  } catch {
    return
  }
}

function setResumeNotice(notice?: ResumeNotice) {
  try {
    if (notice) sessionStorage.setItem(DRAFT_NOTICE_KEY, notice)
    if (!notice) sessionStorage.removeItem(DRAFT_NOTICE_KEY)
  } catch {
    // Service recovery still works when this tab cannot use storage.
  }
}

export function ServiceMaintenanceGate() {
  const [state, setState] = useState<ServiceState>()
  const [resumeNotice] = useState(readResumeNotice)

  useEffect(() => {
    let opened = false
    let interrupted = false
    let reloading = false
    let monitoring = true
    let timer: ReturnType<typeof setTimeout> | undefined
    let check: AbortController | undefined
    const editedScopes = new WeakSet<Element>()

    function recordEdit(event: Event) {
      if (!(event.target instanceof HTMLElement)) return
      const scope = event.target.closest(EDIT_SCOPE_SELECTOR)
      if (scope?.closest(DIALOG_SELECTOR)) editedScopes.add(scope)
    }

    function discardEdits(event: Event) {
      if (!(event.target instanceof HTMLDialogElement) || event.target.open) return
      for (const scope of event.target.querySelectorAll(EDIT_SCOPE_SELECTOR))
        editedScopes.delete(scope)
    }

    function storeResumeNotice() {
      const dialogs = [...document.querySelectorAll(DIALOG_SELECTOR)]
      if (document.querySelector('[data-save-unconfirmed]')) {
        setResumeNotice('submitted')
        return
      }
      if (
        dialogs.some((dialog) =>
          [...dialog.querySelectorAll(EDIT_SCOPE_SELECTOR)].some((scope) =>
            editedScopes.has(scope),
          ),
        )
      ) {
        setResumeNotice('draft')
      }
    }

    function display(next: ServiceState) {
      if (next === 'open' && interrupted) {
        reloading = true
        window.location.reload()
        return
      }
      if (next === 'open') opened = true
      if (next !== 'open' && !interrupted) {
        interrupted = true
        if (opened && location.pathname.startsWith('/admin')) storeResumeNotice()
      }
      setState(next)
    }

    async function refresh() {
      if (!monitoring || reloading || check) return
      clearTimeout(timer)
      const currentCheck = new AbortController()
      check = currentCheck
      try {
        const signal = AbortSignal.any([
          currentCheck.signal,
          AbortSignal.timeout(STATUS_TIMEOUT_MS),
        ])
        const status = await readMaintenanceState(signal)
        if (check !== currentCheck) return
        monitoring = status.monitor
        display(status.state)
      } catch {
        if (check === currentCheck) display('checking')
      } finally {
        if (check === currentCheck) {
          check = undefined
          if (monitoring && !reloading) timer = setTimeout(refresh, POLL_INTERVAL_MS)
        }
      }
    }

    function handleBlock(event: Event) {
      if (!(event instanceof CustomEvent)) return
      if (event.detail !== 'maintenance' && event.detail !== 'checking') return
      monitoring = true
      check?.abort()
      check = undefined
      clearTimeout(timer)
      display(event.detail)
      timer = setTimeout(refresh, POLL_INTERVAL_MS)
    }

    function refreshWhenVisible() {
      if (document.visibilityState === 'visible') void refresh()
    }

    document.addEventListener('input', recordEdit)
    document.addEventListener('change', recordEdit)
    document.addEventListener('close', discardEdits, true)
    document.addEventListener('visibilitychange', refreshWhenVisible)
    window.addEventListener('online', refreshWhenVisible)
    window.addEventListener('pageshow', refreshWhenVisible)
    window.addEventListener(MAINTENANCE_RESPONSE_EVENT, handleBlock)
    void refresh()

    return () => {
      clearTimeout(timer)
      check?.abort()
      check = undefined
      document.removeEventListener('input', recordEdit)
      document.removeEventListener('change', recordEdit)
      document.removeEventListener('close', discardEdits, true)
      document.removeEventListener('visibilitychange', refreshWhenVisible)
      window.removeEventListener('online', refreshWhenVisible)
      window.removeEventListener('pageshow', refreshWhenVisible)
      window.removeEventListener(MAINTENANCE_RESPONSE_EVENT, handleBlock)
    }
  }, [])

  useEffect(() => {
    if (state === 'open' && resumeNotice) setResumeNotice()
  }, [state, resumeNotice])

  if (state === undefined) return null
  if (state !== 'open') return <ServiceNotice state={state} />
  return (
    <>
      {resumeNotice && (
        <Alert className="service-resume-notice">{RESUME_MESSAGES[resumeNotice]}</Alert>
      )}
      <StrictMode>
        <App />
      </StrictMode>
    </>
  )
}

function ServiceNotice({ state }: { state: Exclude<ServiceState, 'open'> }) {
  const match = /^\/kiosk(?:\/([^/]+))?\/?$/u.exec(location.pathname)
  const branch = findBranch(match?.[1])
  const kiosk = Boolean(match)
  const paused = state === 'maintenance'

  return (
    <main className="service-interruption" data-kiosk-surface={kiosk || undefined}>
      <header className="service-interruption-brand">
        <BrandMark size={38} />
        <span>
          {branch ? `MAT · ${branch.name}` : 'MAT'}
          {!kiosk && <small>주짓수 도장 관리</small>}
        </span>
      </header>
      <div className="service-interruption-stage">
        <section className="service-interruption-panel" role="status" aria-live="polite">
          <span className="service-interruption-emblem" aria-hidden="true">
            <span data-state={state} />
          </span>
          <h1>{paused ? MAINTENANCE_MESSAGE : MAINTENANCE_CHECKING_MESSAGE}</h1>
          {paused && <p>{MAINTENANCE_RETURN_MESSAGE}</p>}
        </section>
      </div>
    </main>
  )
}
