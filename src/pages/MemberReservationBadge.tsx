import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { BusinessStatusBadge } from '../components/ui/badge'
import type { MemberReservation } from '../domain/memberManagement'
import { reservationStartHint } from './SessionReservationFields'

const VIEWPORT_GUTTER = 8

/** 예약 태그의 설명을 표와 카드의 스크롤 영역 밖에 배치한다. */
export function MemberReservationBadge({ reservation }: { reservation: MemberReservation }) {
  const id = useId()
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const tooltip = useRef<HTMLSpanElement>(null)
  const membership = reservation.type === 'membership'
  const label = membership ? '회원권 예약' : '휴회 예약'

  useEffect(() => {
    const button = trigger.current
    const bubble = tooltip.current
    if (!open || !button || !bubble) return
    bubble.showPopover?.()
    function place() {
      if (!button || !bubble) return
      const { left, top, bottom, width } = button.getBoundingClientRect()
      const maxLeft = document.documentElement.clientWidth - bubble.offsetWidth - VIEWPORT_GUTTER
      const centered = left + (width - bubble.offsetWidth) / 2
      const above = top - bubble.offsetHeight
      const topPosition = above >= VIEWPORT_GUTTER ? above : bottom
      bubble.style.left = `${Math.max(VIEWPORT_GUTTER, Math.min(maxLeft, centered))}px`
      bubble.style.top = `${Math.max(
        VIEWPORT_GUTTER,
        Math.min(topPosition, window.innerHeight - bubble.offsetHeight - VIEWPORT_GUTTER),
      )}px`
    }
    place()
    const subscription = new AbortController()
    const { signal } = subscription
    document.addEventListener(
      'pointerdown',
      (event) => {
        if (
          event.target instanceof Node &&
          !button.contains(event.target) &&
          !bubble.contains(event.target)
        )
          setOpen(false)
      },
      { capture: true, signal },
    )
    window.addEventListener(
      'keydown',
      (event) => {
        if (event.key === 'Escape') setOpen(false)
      },
      { signal },
    )
    window.addEventListener('scroll', () => setOpen(false), { capture: true, signal })
    window.addEventListener('resize', place, { signal })
    return () => subscription.abort()
  }, [open])

  function closePointer(target: EventTarget | null) {
    if (trigger.current?.matches(':focus-visible')) return
    if (
      target instanceof Node &&
      (tooltip.current?.contains(target) || trigger.current?.contains(target))
    )
      return
    setOpen(false)
  }

  return (
    <>
      <button
        className="member-reservation-trigger"
        type="button"
        ref={trigger}
        aria-describedby={open ? id : undefined}
        onPointerEnter={(event) => {
          if (event.pointerType !== 'touch') setOpen(true)
        }}
        onPointerLeave={(event) => {
          if (event.pointerType !== 'touch') closePointer(event.relatedTarget)
        }}
        onFocus={(event) => {
          if (event.currentTarget.matches(':focus-visible')) setOpen(true)
        }}
        onBlur={() => setOpen(false)}
        onClick={() => setOpen(true)}
      >
        <BusinessStatusBadge tone={membership ? 'info' : 'warning'}>{label}</BusinessStatusBadge>
      </button>
      {open &&
        createPortal(
          <span
            ref={tooltip}
            id={id}
            role="tooltip"
            className="truncated-text-tooltip"
            popover={typeof HTMLElement.prototype.showPopover === 'function' ? 'manual' : undefined}
            onPointerLeave={(event) => closePointer(event.relatedTarget)}
          >
            {membership && (
              <span className="member-reservation-product">{reservation.productName}</span>
            )}
            <span className="member-reservation-dates">
              {reservation.type === 'membership' && reservation.estimatedStart
                ? '예상 시작일 ' + reservation.startDate
                : reservation.startDate + ' ~ ' + reservation.endDate}
              {reservation.type === 'membership' &&
                reservation.estimatedStart &&
                reservation.fixedEnd && (
                  <span className="member-reservation-product">
                    지정한 마지막 이용일 {reservation.endDate}
                  </span>
                )}
            </span>
            {reservation.type === 'membership' && reservation.estimatedStart && (
              <span className="member-reservation-product">{reservationStartHint}</span>
            )}
          </span>,
          document.body,
        )}
    </>
  )
}
