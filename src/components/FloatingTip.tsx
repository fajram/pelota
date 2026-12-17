import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

// One floating tip for the whole canvas. The innermost data-tip wins, so a
// link or author inside a card never competes with the card's own tooltip.
export function FloatingTip() {
  const id = useId()
  const tip = useRef<HTMLSpanElement>(null)
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)

  useEffect(() => {
    let pending: HTMLElement | null = null
    let timer: number | undefined
    const hide = () => {
      if (!pending) return
      window.clearTimeout(timer)
      pending = null
      setAnchor(null)
    }
    const show = (event: PointerEvent | FocusEvent) => {
      if (event instanceof PointerEvent && (event.buttons || event.pointerType === 'touch')) return
      const el = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-tip]') : null
      if (el === pending) return
      hide()
      if (!el?.dataset.tip || (event.type === 'focusin' && !el.matches(':focus-visible'))) return
      pending = el
      timer = window.setTimeout(() => {
        if (el.isConnected && el.dataset.tip) setAnchor(el)
      }, 250)
    }
    const leave = (event: PointerEvent) => {
      if (!(event.relatedTarget instanceof Node)) hide()
    }
    const listeners = new AbortController()
    const options = { capture: true, signal: listeners.signal }
    document.addEventListener('pointerover', show, options)
    document.addEventListener('pointerout', leave, options)
    document.addEventListener('focusin', show, options)
    for (const name of ['focusout', 'pointerdown', 'keydown', 'scroll', 'pelota:canvas-move', 'blur', 'resize']) {
      window.addEventListener(name, hide, { ...options, capture: name !== 'blur' })
    }
    return () => {
      listeners.abort()
      window.clearTimeout(timer)
    }
  }, [])

  useLayoutEffect(() => {
    const popup = tip.current
    if (!anchor || !popup) return
    const r = anchor.getBoundingClientRect()
    const above = anchor.hasAttribute('data-tip-above') || r.bottom + popup.offsetHeight + 16 > innerHeight
    popup.style.left = Math.max(8, Math.min(r.left, innerWidth - popup.offsetWidth - 8)) + 'px'
    popup.style.top = Math.max(8, above ? r.top - popup.offsetHeight - 4 : r.bottom + 8) + 'px'
    anchor.setAttribute('aria-describedby', id)
    const observer = new ResizeObserver(() => {
      if (!anchor.getClientRects().length) setAnchor(null)
    })
    observer.observe(anchor)
    return () => {
      observer.disconnect()
      anchor.removeAttribute('aria-describedby')
    }
  }, [anchor, id])

  if (!anchor) return null
  return createPortal(
    <span ref={tip} id={id} className={anchor.hasAttribute('data-tip-above') ? 'tip is-floating is-above' : 'tip is-floating'} role="tooltip">
      {anchor.dataset.tip}
    </span>,
    document.body,
  )
}
