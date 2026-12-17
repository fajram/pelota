import { useReactFlow, useViewport } from '@xyflow/react'
import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react'
import { pathOf, straightLine, type Pt } from '../sketch'

/**
 * Draw on the canvas. Strokes are kept in canvas coordinates while the pencil is on; when it's
 * put away they become one sketch (handed to `onDone`).
 */
export type PencilHistory = { undo: () => void; redo: () => void }

export function PencilLayer({ onDone, ref }: { onDone: (strokes: Pt[][]) => void; ref: Ref<PencilHistory> }) {
  const { screenToFlowPosition } = useReactFlow()
  const { x, y, zoom } = useViewport()
  const [strokes, setStrokes] = useState<Pt[][]>([])
  const live = useRef<Pt[] | null>(null)
  const straight = useRef(false)
  const all = useRef<Pt[][]>([])
  const undone = useRef<Pt[][]>([])
  // The pencil owns both shortcuts until it is put away. Undoing mid-stroke
  // detaches the pointer so further moves and pointerup won't restore the line.
  useImperativeHandle(ref, () => ({
    undo() {
      const stroke = live.current ?? all.current.at(-1)
      if (!stroke) return
      if (live.current) live.current = null
      else all.current = all.current.slice(0, -1)
      undone.current.push(stroke)
      setStrokes(all.current)
    },
    redo() {
      const stroke = undone.current.pop()
      if (!stroke) return
      all.current = [...all.current, stroke]
      setStrokes(all.current)
    },
  }), [])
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
        if (e.button !== 0 || !e.isPrimary) return
        undone.current = []
        e.currentTarget.setPointerCapture(e.pointerId)
        straight.current = e.shiftKey
        live.current = [at(e)]
        setStrokes([...all.current, live.current])
      }}
      onPointerMove={(e) => {
        if (!e.isPrimary || !live.current) return
        const p = at(e)
        const last = live.current[live.current.length - 1]!
        if (Math.hypot(p.x - last.x, p.y - last.y) < 1.5 / zoom) return
        straight.current ||= e.shiftKey
        live.current = straight.current ? straightLine(live.current[0]!, p) : [...live.current, p]
        setStrokes([...all.current, live.current])
      }}
      onPointerCancel={() => {
        live.current = null
        setStrokes(all.current)
      }}
      onPointerUp={(e) => {
        if (!e.isPrimary) return
        if (live.current && straight.current) live.current = straightLine(live.current[0]!, at(e))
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
    </div>
  )
}
