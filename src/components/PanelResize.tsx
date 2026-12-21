import { useLayoutEffect, useRef, useState } from 'react'

const key = 'pelota.panelWidth'
const clamp = (width: number) => Math.max(340, Math.min(width, Math.floor(window.innerWidth * 0.7)))

function layout(handle: HTMLElement, width: number) {
  document.documentElement.style.setProperty('--panel-width', width + 'px')
  const available = window.innerWidth <= 860 ? window.innerWidth : window.innerWidth - width
  handle.toggleAttribute('data-compact', available <= 760)
  handle.toggleAttribute('data-tight', available <= 640)
}

export function PanelResize() {
  const handle = useRef<HTMLDivElement>(null)
  const drag = useRef<{ x: number; width: number } | null>(null)
  const [width, setWidth] = useState(() => Number(localStorage.getItem(key)) || 0)
  const [viewport, setViewport] = useState(window.innerWidth)
  useLayoutEffect(() => {
    const resize = () => setViewport(window.innerWidth)
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [])
  const actual = clamp(width || Math.round(viewport * 0.38))
  useLayoutEffect(() => {
    layout(handle.current!, actual)
    return () => { document.documentElement.style.removeProperty('--panel-width') }
  }, [actual, viewport])

  function remember(next: number) {
    setWidth(next)
    if (next) localStorage.setItem(key, String(next))
    else localStorage.removeItem(key)
  }

  return (
    <div ref={handle} className="panel-resize" role="separator" tabIndex={0} aria-label="Resize side panel"
      aria-orientation="vertical" aria-valuemin={340} aria-valuemax={Math.max(340, Math.floor(viewport * 0.7))} aria-valuenow={actual}
      onPointerDown={e => {
        if (e.button !== 0 || !e.isPrimary) return
        e.preventDefault()
        drag.current = { x: e.clientX, width: actual }
        e.currentTarget.setPointerCapture(e.pointerId)
      }}
      onPointerMove={e => {
        const start = drag.current
        if (!start || !e.currentTarget.hasPointerCapture(e.pointerId)) return
        // Update both panes before React Flow measures the viewport. Commit on release.
        const next = clamp(start.width + start.x - e.clientX)
        layout(e.currentTarget, next)
        e.currentTarget.setAttribute('aria-valuenow', String(next))
      }}
      onLostPointerCapture={e => {
        const next = Number(e.currentTarget.getAttribute('aria-valuenow'))
        if (drag.current && next !== drag.current.width) remember(next)
        drag.current = null
      }}
      onDoubleClick={() => remember(0)}
      onKeyDown={e => {
        e.stopPropagation()
        if (e.key === 'ArrowLeft') remember(clamp(actual + 10))
        else if (e.key === 'ArrowRight') remember(clamp(actual - 10))
        else if (e.key === 'Enter') remember(0)
        else return
        e.preventDefault()
      }}
    />
  )
}
