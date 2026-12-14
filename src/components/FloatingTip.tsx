import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

/** A tooltip drawn on the page, above the canvas: for controls a board's cards can cover. */
export function useFloatingTip(text: string, above = false) {
  const id = useId()
  const [at, setAt] = useState<{ x: number; y: number } | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  const hide = () => {
    clearTimeout(timer.current)
    setAt(null)
  }
  const show = (e: React.SyntheticEvent<HTMLElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setAt({ x: r.left, y: above ? r.top - 4 : r.bottom + 8 }), 250) // the chrome's delay
  }
  const tip =
    at &&
    createPortal(
      <span id={id} className={`tip is-floating${above ? ' is-above' : ''}`} role="tooltip" style={{ left: at.x, top: at.y }}>
        {text}
      </span>,
      document.body,
    )
  return { tip, hide, props: { onPointerEnter: show, onPointerLeave: hide, onFocus: show, onBlur: hide, 'aria-describedby': at ? id : undefined } }
}
