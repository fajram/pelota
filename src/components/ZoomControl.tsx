import { DashIcon, PlusIcon } from '@primer/octicons-react'
import { useReactFlow, useViewportStore } from '@xyflow/react'
import { useEffect } from 'react'

const EASE = { duration: 150 }

/**
 * Bottom-right zoom: − / percentage / +. Click the percentage for 100%.
 * Zoom stops at 100% (maxZoom in App.tsx), where + is disabled.
 * Keys: Shift+0 → 100%, Shift+1 → fit everything, ⌘+ / ⌘− → zoom in and out.
 */
export function ZoomControl() {
  const zoom = useViewportStore((s) => Math.round(s.transform[2] * 100))
  const { zoomTo, zoomIn, zoomOut, fitView } = useReactFlow()

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest?.('input, textarea, select, [contenteditable]')) return
      if (e.shiftKey && !e.metaKey && !e.ctrlKey && e.code === 'Digit0') {
        e.preventDefault()
        void zoomTo(1, EASE)
      } else if (e.shiftKey && !e.metaKey && !e.ctrlKey && e.code === 'Digit1') {
        e.preventDefault()
        void fitView({ padding: 0.3, maxZoom: 1, ...EASE })
      } else if ((e.metaKey || e.ctrlKey) && (e.key === '=' || e.key === '+')) {
        e.preventDefault()
        void zoomIn(EASE)
      } else if ((e.metaKey || e.ctrlKey) && e.key === '-') {
        e.preventDefault()
        void zoomOut(EASE)
      } else if ((e.metaKey || e.ctrlKey) && e.key === '0') {
        e.preventDefault()
        void zoomTo(1, EASE)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [zoomTo, zoomIn, zoomOut, fitView])

  return (
    <div className="zoom" role="group" aria-label="Zoom">
      <button onClick={() => void zoomOut(EASE)} aria-label="Zoom out">
        <DashIcon size={16} />
        <span className="tip" role="tooltip">Zoom out<kbd>⌘−</kbd></span>
      </button>
      <button className="zoom-pct" onClick={() => void zoomTo(1, EASE)} aria-label="Zoom to 100%">
        <span className="zoom-value">{zoom}%</span>
        <span className="tip" role="tooltip">Zoom to 100%<kbd>⇧0</kbd></span>
      </button>
      <button onClick={() => void zoomIn(EASE)} aria-label="Zoom in" disabled={zoom >= 100}>
        <PlusIcon size={16} />
        <span className="tip" role="tooltip">Zoom in<kbd>⌘+</kbd></span>
      </button>
    </div>
  )
}
