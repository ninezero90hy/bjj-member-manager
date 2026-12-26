import { Button } from './ui/button'
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { ArrowUpRight, Menu, Tablet, UserRound, X } from 'lucide-react'
import { Link } from 'react-router'
import type { Branch } from '../config/branches'
import { useAdminAuth } from '../hooks/useAdminAuth'
import { BrandMark } from './BrandMark'
import { SelectControl } from './SelectControl'
import { keepFocusInDialog } from './keepFocusInDialog'

type HeaderMenu = 'navigation' | 'account'

/** 공통 한 줄 헤더의 메뉴만 모달로 열어 업무 화면과 입력 상태를 유지한다. */
export function AdminMobileHeader({
  branch,
  availableBranches,
  returning,
  onSelectBranch,
  settings,
  children,
}: {
  branch: Branch
  availableBranches: readonly Branch[]
  returning: boolean
  onSelectBranch: (slug: string) => void
  settings?: ReactNode
  children: ReactNode
}) {
  const { epoch, session, logout } = useAdminAuth()
  const [selection, setMenu] = useState<{ kind: HeaderMenu; epoch: number } | null>(null)
  const menu =
    selection?.kind === 'account' && selection.epoch !== epoch ? null : (selection?.kind ?? null)
  const dialog = useRef<HTMLDialogElement>(null)
  const navigationButton = useRef<HTMLButtonElement>(null)
  const accountButton = useRef<HTMLButtonElement>(null)
  const logoutButton = useRef<HTMLButtonElement>(null)
  const lastMenu = useRef<HeaderMenu>('navigation')
  const hasOpened = useRef(false)
  const dialogId = useId()
  const open = menu !== null && !(returning && menu === 'account')

  useEffect(() => {
    const element = dialog.current
    if (!element) return
    if (!open) {
      if (element.open) element.close()
      if (!hasOpened.current) return
      hasOpened.current = false
      const trigger = lastMenu.current === 'navigation' ? navigationButton : accountButton
      const focusTarget = trigger.current ?? navigationButton.current
      focusTarget?.focus()
      return
    }
    hasOpened.current = true
    element.showModal()
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = previousOverflow
      if (element.open) element.close()
    }
  }, [open])

  useEffect(() => {
    if (!menu) return
    lastMenu.current = menu
    if (menu === 'navigation') navigationButton.current?.focus()
    if (menu === 'account') logoutButton.current?.focus()
  }, [menu])

  function toggleMenu(nextMenu: HeaderMenu) {
    setMenu(menu === nextMenu ? null : { kind: nextMenu, epoch })
  }

  function renderHeader() {
    return (
      <header className="topbar mobile-admin-header">
        <Button
          size="icon"
          variant="outline"
          ref={navigationButton}
          data-return-focus
          type="button"
          className="mobile-header-icon"
          aria-label={menu === 'navigation' ? '관리자 메뉴 닫기' : '관리자 메뉴 열기'}
          aria-expanded={menu === 'navigation'}
          aria-controls={dialogId}
          onClick={() => toggleMenu('navigation')}
        >
          {menu === 'navigation' ? <X aria-hidden="true" /> : <Menu aria-hidden="true" />}
        </Button>
        <Link to={`/admin/${branch.slug}`} className="brand">
          <BrandMark size={24} />
          MAT
        </Link>
        {!returning && (
          <SelectControl
            aria-label="관리 지점"
            data-return-protected
            value={branch.slug}
            onChange={(event) => onSelectBranch(event.target.value)}
          >
            {availableBranches.map((item) => (
              <option key={item.id} value={item.slug}>
                {item.name}
              </option>
            ))}
          </SelectControl>
        )}
        {!returning && session && (
          <Button
            size="icon"
            variant="outline"
            ref={accountButton}
            data-return-protected
            type="button"
            className="mobile-header-icon"
            aria-label={menu === 'account' ? '계정 메뉴 닫기' : '계정 메뉴 열기'}
            aria-expanded={menu === 'account'}
            aria-controls={dialogId}
            onClick={() => toggleMenu('account')}
          >
            {menu === 'account' ? <X aria-hidden="true" /> : <UserRound aria-hidden="true" />}
          </Button>
        )}
        {!open && settings}
      </header>
    )
  }

  return (
    <div className="mobile-header-slot">
      {!open && renderHeader()}
      <dialog
        ref={dialog}
        id={dialogId}
        className="mobile-header-dialog"
        aria-label={menu === 'account' ? '계정 메뉴' : '관리자 메뉴'}
        onKeyDown={keepFocusInDialog}
        onCancel={(event) => {
          event.preventDefault()
          setMenu(null)
        }}
      >
        {open && renderHeader()}
        <div className="mobile-header-overlay">
          <button
            type="button"
            className="mobile-header-scrim"
            aria-label="메뉴 배경 닫기"
            tabIndex={-1}
            onClick={() => setMenu(null)}
          />
          {menu === 'navigation' && (
            <nav
              className="mobile-navigation-panel"
              aria-label="관리자 메뉴"
              onClick={(event) => {
                if (
                  event.button !== 0 ||
                  event.metaKey ||
                  event.ctrlKey ||
                  event.shiftKey ||
                  event.altKey
                )
                  return
                if (!(event.target instanceof Element)) return
                const link = event.target.closest('a[href]')
                if (!link) return
                if (link.getAttribute('href')?.startsWith('/admin')) return
                setMenu(null)
              }}
            >
              {children}
              <div className="mobile-navigation-utilities">
                {!returning && (
                  <Link className="nav-link" to={`/kiosk/${branch.slug}`} data-return-protected>
                    <Tablet size={20} aria-hidden="true" />
                    태블릿 화면
                    <ArrowUpRight size={18} aria-hidden="true" />
                  </Link>
                )}
                {returning && (
                  <div className="nav-link admin-return-placeholder" aria-hidden="true">
                    <Tablet size={20} aria-hidden="true" />
                    태블릿 화면
                    <ArrowUpRight size={18} aria-hidden="true" />
                  </div>
                )}
              </div>
            </nav>
          )}
          {!returning && menu === 'account' && session && (
            <section className="mobile-account-panel" aria-label="현재 계정">
              <p className="person-name">{session.admin.name}</p>
              <Button
                size="lg"
                variant="outline"
                ref={logoutButton}
                type="button"
                onClick={() => void logout()}
              >
                로그아웃
              </Button>
            </section>
          )}
        </div>
      </dialog>
    </div>
  )
}
