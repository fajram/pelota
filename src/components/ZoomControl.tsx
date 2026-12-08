import { DashIcon, PlusIcon } from '@primer/octicons-react'
import { useReactFlow, useViewport } from '@xyflow/react'
import { useEffect } from 'react'

const EASE = { duration: 220 }

/**
 * Bottom-right zoom: − / percentage / +. Click the percentage for 100%.
 * Keys: Shift+0 → 100%, Shift+1 → fit everything, ⌘+ / ⌘− → zoom in and out.
 */
export function ZoomControl() {
  const { zoom } = useViewport()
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
      <button onClick={() => void zoomOut(EASE)} aria-label="Zoom out" title="Zoom out (⌘−)">
        <DashIcon size={16} />
      </button>
      <button className="zoom-pct" onClick={() => void zoomTo(1, EASE)} title="Zoom to 100% (Shift+0)">
        {Math.round(zoom * 100)}%
      </button>
      <button onClick={() => void zoomIn(EASE)} aria-label="Zoom in" title="Zoom in (⌘+)">
        <PlusIcon size={16} />
      </button>
    </div>
  )
}
