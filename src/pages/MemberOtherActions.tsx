import { ChevronDown } from 'lucide-react'
import { useEffect, useId, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import { PortalAdminActionDialogs } from '../components/AdminActionDialog'
import { Button } from '../components/ui/button'

const TRIGGER_GAP = 6
const VIEWPORT_GUTTER = 8
// 작업 버튼 높이 44px에 메뉴의 위아래 여백과 테두리를 더한 한 행의 높이.
const SINGLE_ACTION_MENU_HEIGHT = 70

/** 구매 안내와 카드 배치에서 독립적으로 메뉴를 버튼에 고정한다. */
function positionMenu(button: HTMLButtonElement, menu: HTMLDivElement) {
  const viewport = window.visualViewport
  const viewportLeft = viewport?.offsetLeft ?? 0
  const viewportTop = viewport?.offsetTop ?? 0
  const viewportWidth = viewport?.width ?? document.documentElement.clientWidth
  const viewportHeight = viewport?.height ?? document.documentElement.clientHeight
  const trigger = button.getBoundingClientRect()
  const availableBelow =
    viewportTop + viewportHeight - VIEWPORT_GUTTER - trigger.bottom - TRIGGER_GAP
  const availableAbove = trigger.top - TRIGGER_GAP - viewportTop - VIEWPORT_GUTTER

  menu.style.maxWidth = `${Math.max(0, viewportWidth - 2 * VIEWPORT_GUTTER)}px`
  const naturalHeight = menu.scrollHeight + menu.offsetHeight - menu.clientHeight
  const opensBelow =
    naturalHeight <= availableBelow ||
    (availableAbove < SINGLE_ACTION_MENU_HEIGHT && availableBelow > availableAbove)
  menu.style.maxHeight = `${Math.max(0, opensBelow ? availableBelow : availableAbove)}px`
  const { width, height } = menu.getBoundingClientRect()
  const top = opensBelow
    ? trigger.bottom + TRIGGER_GAP
    : Math.max(viewportTop + VIEWPORT_GUTTER, trigger.top - TRIGGER_GAP - height)
  const right = Math.min(trigger.right, viewportLeft + viewportWidth - VIEWPORT_GUTTER)
  menu.style.top = `${top}px`
  menu.style.left = `${Math.max(viewportLeft + VIEWPORT_GUTTER, right - width)}px`
  menu.dataset.positioned = ''
}

/** 현재 회원권에서 가능한 작업을 고르고 각 작업 창의 닫기 초점을 메뉴 버튼으로 돌린다. */
export function MemberOtherActions({ children }: { children: ReactNode }) {
  const id = useId()
  const button = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)

  useEffect(() => {
    if (!open) return
    const trigger = button.current
    const surface = menu.current
    if (!trigger || !surface) return
    const update = () => {
      if (surface.matches(':popover-open')) positionMenu(trigger, surface)
    }
    const subscription = new AbortController()
    const { signal } = subscription
    window.addEventListener('scroll', update, { capture: true, signal })
    window.addEventListener('resize', update, { signal })
    window.visualViewport?.addEventListener('scroll', update, { signal })
    window.visualViewport?.addEventListener('resize', update, { signal })
    const observer = new ResizeObserver(update)
    observer.observe(trigger)
    const heading = trigger.closest('.member-summary-heading')
    if (heading) observer.observe(heading)
    return () => {
      observer.disconnect()
      subscription.abort()
    }
  }, [open])

  function toggleMenu(event: MouseEvent<HTMLButtonElement>) {
    const surface = menu.current
    if (!surface) return
    event.preventDefault()
    const trigger = event.currentTarget
    trigger.focus({ preventScroll: true })
    if (surface.matches(':popover-open')) {
      surface.hidePopover()
      return
    }
    surface.showPopover({ source: trigger })
    positionMenu(trigger, surface)
  }

  function chooseAction(event: MouseEvent<HTMLDivElement>) {
    const { currentTarget, target } = event
    if (!(target instanceof Element) || !currentTarget.contains(target)) return
    if (!target.closest('button:not(:disabled)')) return

    // 업무 창이 열리기 전에 버튼에 초점을 두면 native dialog가 닫힐 때 이 위치로 돌아온다.
    currentTarget.hidePopover()
    button.current?.focus({ preventScroll: true })
  }

  return (
    <div className="member-other-actions">
      <Button
        ref={button}
        type="button"
        size="lg"
        variant="outline"
        popoverTarget={id}
        onClick={toggleMenu}
      >
        다른 처리 <ChevronDown size={16} aria-hidden="true" />
      </Button>
      <div
        id={id}
        ref={menu}
        popover="auto"
        className="member-other-actions-menu"
        onToggle={(event) => {
          if (event.target !== event.currentTarget) return
          const surface = event.currentTarget
          const isOpen = surface.matches(':popover-open')
          if (!isOpen) delete surface.dataset.positioned
          setOpen(isOpen)
        }}
        onClick={chooseAction}
      >
        <PortalAdminActionDialogs>{children}</PortalAdminActionDialogs>
      </div>
    </div>
  )
}
