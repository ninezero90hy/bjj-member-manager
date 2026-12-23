import { createPortal } from 'react-dom'
import { useLayoutEffect, useRef, useState } from 'react'

const TOUCH_HOLD_MS = 450

function isClipped(element: HTMLElement) {
  return (
    element.clientWidth > 0 &&
    (element.scrollWidth > element.clientWidth || element.scrollHeight > element.clientHeight)
  )
}

const sizeCallbacks = new Map<Element, () => void>()
let observer: ResizeObserver | undefined

function observeText(element: HTMLElement, measure: () => void) {
  observer ??= new ResizeObserver((entries) => {
    for (const { target } of entries) sizeCallbacks.get(target)?.()
  })
  sizeCallbacks.set(element, measure)
  observer.observe(element)
  return () => {
    observer?.unobserve(element)
    sizeCallbacks.delete(element)
  }
}

/** 넘친 한 줄 텍스트의 원문을 화면 위에 표시하고 기존 링크나 버튼 동작을 유지한다. */
export function TruncatedText({ text, className }: { text: string; className?: string }) {
  const anchor = useRef<HTMLSpanElement>(null)
  const tooltip = useRef<HTMLSpanElement>(null)
  const [clipped, setClipped] = useState(false)
  const [host, setHost] = useState<HTMLElement | null>(null)
  const [insideControl, setInsideControl] = useState(false)
  const touchTimer = useRef<number>(undefined)
  const held = useRef(false)
  const focused = useRef(false)
  const hovered = useRef(false)

  function showTooltip() {
    const node = anchor.current
    if (!node || !isClipped(node)) return
    setHost(node.closest<HTMLElement>('[role="dialog"], dialog') ?? document.body)
  }

  function clearTouchTimer() {
    window.clearTimeout(touchTimer.current)
  }

  useLayoutEffect(() => clearTouchTimer, [])

  useLayoutEffect(() => {
    const node = anchor.current
    if (!node) return
    const control = node.closest('button, a')
    setInsideControl(Boolean(control))
    function measure() {
      if (!node) return
      setClipped(isClipped(node))
    }
    function showOnFocus() {
      focused.current = true
      if (node && isClipped(node) && control?.matches(':focus-visible')) showTooltip()
    }
    function closeOnBlur() {
      focused.current = false
      if (!hovered.current) setHost(null)
    }
    control?.addEventListener('focus', showOnFocus)
    control?.addEventListener('blur', closeOnBlur)
    measure()
    const stop = observeText(node, measure)
    void document.fonts.ready.then(() => {
      if (node.isConnected) measure()
    })
    return () => {
      stop()
      control?.removeEventListener('focus', showOnFocus)
      control?.removeEventListener('blur', closeOnBlur)
    }
  }, [text])

  useLayoutEffect(() => {
    const node = anchor.current
    const bubble = tooltip.current
    if (!host || !clipped || !node || !bubble) return
    const useTopLayer = typeof bubble.showPopover === 'function'
    if (useTopLayer) bubble.showPopover()
    const place = () => {
      const bounds = node.getBoundingClientRect()
      const fallbackHost = !useTopLayer && host !== document.body ? host : undefined
      const frame = fallbackHost?.getBoundingClientRect()
      const minLeft = Math.max(8, frame ? frame.left + 8 : 8)
      const minTop = Math.max(8, frame ? frame.top + 8 : 8)
      const maxRight = Math.min(window.innerWidth - 8, frame ? frame.right - 8 : Infinity)
      const maxBottom = Math.min(window.innerHeight - 8, frame ? frame.bottom - 8 : Infinity)
      bubble.style.maxHeight = Math.max(0, maxBottom - minTop) + 'px'
      const left = Math.max(minLeft, Math.min(bounds.left, maxRight - bubble.offsetWidth))
      const top =
        bounds.bottom + bubble.offsetHeight <= maxBottom
          ? bounds.bottom
          : Math.max(minTop, bounds.top - bubble.offsetHeight)
      bubble.style.left = left - (frame?.left ?? 0) + (fallbackHost?.scrollLeft ?? 0) + 'px'
      bubble.style.top = top - (frame?.top ?? 0) + (fallbackHost?.scrollTop ?? 0) + 'px'
    }
    place()
    function closeOutside(event: PointerEvent) {
      if (
        event.target instanceof Node &&
        (node?.contains(event.target) || bubble?.contains(event.target))
      )
        return
      setHost(null)
    }
    function handleTooltipKey(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        setHost(null)
        return
      }
      if (!focused.current || !bubble || bubble.scrollHeight <= bubble.clientHeight) return
      const scrollOffsets: Partial<Record<string, number>> = {
        Home: -bubble.scrollHeight,
        End: bubble.scrollHeight,
        PageUp: -bubble.clientHeight,
        PageDown: bubble.clientHeight,
      }
      const offset = scrollOffsets[event.key]
      if (offset === undefined) return
      event.preventDefault()
      event.stopPropagation()
      bubble.scrollTop += offset
    }
    const close = () => setHost(null)
    const onScroll = (event: Event) => {
      if (event.target === bubble) return
      if (focused.current) {
        place()
        return
      }
      close()
    }
    document.addEventListener('pointerdown', closeOutside, true)
    window.addEventListener('keydown', handleTooltipKey, true)
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', close)
    return () => {
      document.removeEventListener('pointerdown', closeOutside, true)
      window.removeEventListener('keydown', handleTooltipKey, true)
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', close)
    }
  }, [host, clipped, text])

  return (
    <>
      <span
        ref={anchor}
        className={className ? 'truncated-text ' + className : 'truncated-text'}
        data-multiline={/[\r\n]/.test(text) || undefined}
        tabIndex={clipped && !insideControl ? 0 : undefined}
        onFocus={() => {
          focused.current = true
          showTooltip()
        }}
        onBlur={() => {
          focused.current = false
          if (!hovered.current) setHost(null)
        }}
        onPointerEnter={(event) => {
          if (event.pointerType === 'touch') return
          hovered.current = true
          showTooltip()
        }}
        onPointerLeave={(event) => {
          if (event.pointerType === 'touch') return
          hovered.current = false
          if (!focused.current && event.relatedTarget !== tooltip.current) setHost(null)
        }}
        onPointerDown={(event) => {
          held.current = false
          if (event.pointerType !== 'touch' || !insideControl || !clipped) return
          touchTimer.current = window.setTimeout(() => {
            held.current = true
            showTooltip()
          }, TOUCH_HOLD_MS)
        }}
        onPointerCancel={clearTouchTimer}
        onPointerUp={(event) => {
          clearTouchTimer()
          if (event.pointerType === 'touch' && !insideControl) showTooltip()
        }}
        onContextMenu={(event) => {
          if (
            insideControl &&
            clipped &&
            event.nativeEvent instanceof PointerEvent &&
            event.nativeEvent.pointerType === 'touch'
          )
            event.preventDefault()
        }}
        onClick={(event) => {
          if (!held.current) return
          held.current = false
          event.preventDefault()
          event.stopPropagation()
        }}
      >
        {text}
      </span>
      {host &&
        clipped &&
        createPortal(
          <span
            ref={tooltip}
            popover={typeof HTMLElement.prototype.showPopover === 'function' ? 'manual' : undefined}
            data-in-dialog={host !== document.body || undefined}
            role="tooltip"
            className="truncated-text-tooltip"
            onClick={(event) => event.stopPropagation()}
            onPointerLeave={(event) => {
              if (!focused.current && event.relatedTarget !== anchor.current) setHost(null)
            }}
          >
            {text}
          </span>,
          host,
        )}
    </>
  )
}
