import { useReactFlow, useViewport } from '@xyflow/react'
import { useEffect, useRef, useState } from 'react'
import { pathOf, type Pt } from '../sketch'

/**
 * Draw on the canvas. Strokes are kept in canvas coordinates while the pencil is on; when it's
 * put away they become one sketch (handed to `onDone`).
 */
export function PencilLayer({ onDone }: { onDone: (strokes: Pt[][]) => void }) {
  const { screenToFlowPosition } = useReactFlow()
  const { x, y, zoom } = useViewport()
  const [strokes, setStrokes] = useState<Pt[][]>([])
  const live = useRef<Pt[] | null>(null)
  const all = useRef<Pt[][]>([])
  const done = useRef(onDone)
  useEffect(() => {
    done.current = onDone
  }, [onDone])
  useEffect(() => () => done.current(all.current), [])

  const at = (e: React.PointerEvent) => screenToFlowPosition({ x: e.clientX, y: e.clientY })
  return (
    <div
      className="pencil-layer"
      onPointerDown={(e) => {
        if (e.button !== 0) return
        e.currentTarget.setPointerCapture(e.pointerId)
        live.current = [at(e)]
        setStrokes([...all.current, live.current])
      }}
      onPointerMove={(e) => {
        if (!live.current) return
        const p = at(e)
        const last = live.current[live.current.length - 1]!
        if (Math.hypot(p.x - last.x, p.y - last.y) < 1.5 / zoom) return
        live.current = [...live.current, p]
        setStrokes([...all.current, live.current])
      }}
      onPointerUp={() => {
        if (live.current) all.current = [...all.current, live.current]
        live.current = null
        setStrokes(all.current)
      }}
    >
      <svg className="pencil-ink" width="100%" height="100%">
        <g transform={`translate(${x} ${y}) scale(${zoom})`}>
          {strokes.map((s, i) => (
            <path key={i} d={pathOf(s)} />
          ))}
        </g>
      </svg>
      <p className="pencil-hint">Draw anywhere · Esc or P when you're done</p>
    </div>
  )
}
