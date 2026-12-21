import { PencilIcon, HeadingIcon } from '@primer/octicons-react'
import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react'
import { pathOf, straightLine, type Pt } from '../sketch'
import { useStore } from '../store'
import { addFile } from '../sync'
import type { FileNode } from '../types'

type Label = Pt & { text: string; fontSize: number }
type Stroke = Pt & { path: string; width: number; height: number }
type Mark = Stroke | ReturnType<typeof fitLabel>

function makeStroke(points: Pt[]): Stroke {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity
  for (const p of points) {
    left = Math.min(left, p.x)
    top = Math.min(top, p.y)
    right = Math.max(right, p.x)
    bottom = Math.max(bottom, p.y)
  }
  return { x: left, y: top, width: right - left, height: bottom - top, path: pathOf(points, left, top) }
}

const ink = '#ed008c'
const spacing = 1.25
const baseline = (label: Label, line: number) => label.y + label.fontSize * (1 + line * spacing)

// Use the same metrics for the editable text, the preview and the PNG.
function fitLabel(label: Label, size: { w: number; h: number; line: number }) {
  const ctx = document.createElement('canvas').getContext('2d')!
  const lines = label.text.split('\n')
  const em = size.line * 6
  ctx.font = `600 ${em}px sans-serif`
  const longest = lines.reduce((w, line) => Math.max(w, ctx.measureText(line).width), 0)
  const fontSize = Math.min(em, size.h / (lines.length * spacing), size.w / (longest / em + 0.25))
  const width = Math.min(size.w, (longest / em + 0.25) * fontSize)
  const height = lines.length * fontSize * spacing
  return { ...label, width, height, fontSize, x: Math.max(0, Math.min(size.w - width, label.x)), y: Math.max(0, Math.min(size.h - height, label.y)) }
}

/** Keep paths in image pixels so the preview and exported PNG agree at any zoom. */
export function Annotate({ file, src, cancel, title }: { title: ReactNode; file: FileNode; src: string; cancel: () => void }) {
  const image = useRef<HTMLImageElement>(null)
  const active = useRef<{ id: number; points: Pt[]; straight: boolean } | null>(null)
  const [tool, setTool] = useState<'pencil' | 'text'>('pencil')
  const [{ history, index }, setHistory] = useState<{ history: Mark[][]; index: number }>({ history: [[]], index: 0 })
  const marks = history[index]!
  const record = (...steps: Mark[][]) => setHistory((h) => ({
    history: [...h.history.slice(0, h.index + 1), ...steps],
    index: h.index + steps.length,
  }))
  const [selected, select] = useState<number | null>(null)
  const drag = useRef<{ index: number; from: Pt; origin: Mark; pointer: number } | null>(null)
  const [moving, setMoving] = useState<{ index: number; at: Mark } | null>(null)
  const [label, setLabel] = useState<Label | null>(null)
  const [draft, setDraft] = useState('')
  const [size, setSize] = useState({ w: 0, h: 0, line: 0 })
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const undo = (redo = false) => {
    select(null)
    if (active.current) {
      active.current = null
      setDraft('')
    } else setHistory((h) => ({
      ...h, index: Math.max(0, Math.min(h.history.length - 1, h.index + (redo ? 1 : -1))),
    }))
  }
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) {
        if (!label) return
        if (e.key === 'Escape') {
          e.stopPropagation()
          setLabel(null)
        }
        return
      }
      if (e.key === 'Tab' || e.key === 'Enter' || e.key === ' ') return
      e.stopPropagation()
      if (saving || drag.current) return
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault()
        if (selected !== null) {
          record(marks.filter((_, i) => i !== selected))
          select(null)
        }
        return
      }
      if (e.key === 'Escape') cancel()
      if (!(e.ctrlKey || e.metaKey || e.altKey) && !active.current) {
        if (e.key.toLowerCase() === 'h') setTool('text')
        if (e.key.toLowerCase() === 'p') setTool('pencil')
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault()
        if (!active.current || !e.shiftKey) undo(e.shiftKey)
      }
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [cancel, saving, label, selected, marks])

  const editing = label && fitLabel(label, size)
  const commitLabel = () => {
    if (editing?.text.trim()) record([...marks, editing])
    setLabel(null)
  }

  // Capture on the image overlay so a mark can move even beyond its original bounds.
  const moveMark = (e: PointerEvent<HTMLDivElement>) => {
    if (e.type !== 'pointerdown' && !drag.current) return
    const r = e.currentTarget.getBoundingClientRect()
    if (e.type === 'pointerdown') {
      const target = (e.target as Element).closest('[data-mark]')
      if (!target || saving || e.button !== 0 || drag.current) return
      const index = Number(target.getAttribute('data-mark'))
      const origin = index === -1 ? editing : marks[index]
      if (!origin) return
      e.stopPropagation()
      if (index !== -1) {
        e.preventDefault()
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
        select(index)
        e.currentTarget.setPointerCapture(e.pointerId)
      }
      drag.current = { index, origin, pointer: e.pointerId, from: { x: e.clientX, y: e.clientY } }
      return
    }
    const d = drag.current
    if (!d || d.pointer !== e.pointerId) return
    e.stopPropagation()
    if (e.type === 'pointerup' || e.type === 'pointercancel') drag.current = null
    const dx = e.clientX - d.from.x
    const dy = e.clientY - d.from.y
    if (!moving && Math.hypot(dx, dy) < 3) return
    const at = {
      ...d.origin,
      x: Math.max(0, Math.min(size.w - d.origin.width, d.origin.x + dx * size.w / r.width)),
      y: Math.max(0, Math.min(size.h - d.origin.height, d.origin.y + dy * size.h / r.height)),
    }
    if (e.type === 'pointermove') {
      e.currentTarget.setPointerCapture(e.pointerId)
      setMoving({ index: d.index, at })
      return
    }
    setMoving(null)
    if (e.type === 'pointercancel') return
    if (d.index === -1) {
      if ('text' in at && at.text.trim()) {
        // Finish typing on drag. Undo the move separately from adding the label.
        record([...marks, d.origin], [...marks, at])
        setLabel(null)
        select(marks.length)
      }
    } else record(marks.map((m, i) => i === d.index ? at : m))
  }
  const editor = moving?.index === -1 && 'text' in moving.at ? moving.at : editing

  const stroke = (e: PointerEvent<SVGSVGElement>) => {
    if (e.type !== 'pointerdown' && active.current?.id !== e.pointerId) return
    const r = e.currentTarget.getBoundingClientRect()
    const point = { x: (e.clientX - r.left) * size.w / r.width, y: (e.clientY - r.top) * size.h / r.height }
    if (e.type === 'pointerdown') {
      if (saving || active.current || e.button !== 0) return
      select(null)
      if (tool === 'text') {
        e.preventDefault()
        commitLabel()
        const fontSize = Math.min(size.line * 6, size.h / 1.5)
        setLabel({ x: point.x, y: point.y - fontSize * 0.65, text: '', fontSize })
        return
      }
      e.currentTarget.setPointerCapture(e.pointerId)
      active.current = { id: e.pointerId, points: [point], straight: e.shiftKey }
      setDraft(pathOf([point]))
      return
    }
    if (active.current?.id !== e.pointerId) return
    const mark = active.current
    mark.straight ||= e.shiftKey
    if (mark.straight) mark.points = straightLine(mark.points[0]!, point)
    else mark.points.push(point)
    if (e.type === 'pointerup') {
      record([...marks, makeStroke(active.current.points)])
      active.current = null
      setDraft('')
    } else setDraft(pathOf(active.current.points))
  }

  const save = async () => {
    if (!image.current || !file.parentId || saving || !marks.length) return
    setSaving(true)
    try {
      const canvas = document.createElement('canvas')
      canvas.width = size.w
      canvas.height = size.h
      const ctx = canvas.getContext('2d')
      if (!ctx) throw new Error('Could not draw the copy. Try a smaller image.')
      ctx.drawImage(image.current, 0, 0, size.w, size.h)
      ctx.lineCap = ctx.lineJoin = 'round'
      ctx.strokeStyle = ink
      ctx.lineWidth = size.line
      ctx.fillStyle = ink
      for (const mark of marks) {
        if ('path' in mark) {
          ctx.save()
          ctx.translate(mark.x, mark.y)
          ctx.stroke(new Path2D(mark.path))
          ctx.restore()
        } else {
          ctx.font = `600 ${mark.fontSize}px sans-serif`
          mark.text.split('\n').forEach((line, i) => ctx.fillText(line, mark.x, baseline(mark, i)))
        }
      }
      const base64 = canvas.toDataURL('image/png').split(',')[1]
      if (!base64) throw new Error('Could not save the copy. Try a smaller image.')
      const name = file.data.name.replace(/\.[^.]+$/, '') + ' annotated.png'
      const id = await addFile({ box: file.parentId, kind: 'image', name, base64 })
      useStore.setState((s) => ({ openFileId: null, nodes: s.nodes.map((n) => n.selected || n.id === id ? { ...n, selected: n.id === id } : n) }))
      useStore.getState().bringToFront(id)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the annotated copy.')
      setSaving(false)
    }
  }

  return (
    <div className="modal-backdrop" onPointerDown={(e) => { if (e.target === e.currentTarget && !marks.length && !label && !saving) cancel() }}>
      <div className="modal doc is-image" role="dialog" aria-label="Annotate image">
        <div className="modal-bar annotation-bar">
          {title}
          <div className="annotation-tools" role="group" aria-label="Annotation tools">
            <button className="icon-button" aria-label="Pencil" data-tip="Pencil (P)" aria-pressed={tool === 'pencil'} disabled={saving} onClick={() => setTool('pencil')}><PencilIcon /></button>
            <button className="icon-button" aria-label="Text" data-tip="Text (H)" aria-pressed={tool === 'text'} disabled={saving} onClick={() => setTool('text')}><HeadingIcon /></button>
          </div>
          <button className="button" disabled={saving} onClick={cancel}>Cancel</button>
          <button className="button primary" disabled={saving || (!marks.length && !label?.text.trim()) || !!draft} onClick={save}>Save</button>
        </div>
        {error && <p role="alert">{error}</p>}
        <div className="image-view">
          <div className="annotation" data-moving={!!moving} onPointerDownCapture={moveMark} onPointerMoveCapture={moveMark}
            onPointerUpCapture={moveMark} onPointerCancelCapture={moveMark}>
            <img ref={image} src={src} alt={file.data.name} draggable={false} onError={() => setError('Could not load the image. Close it and try again.')} onLoad={({ currentTarget: img }) => {
              setSize({ w: img.naturalWidth, h: img.naturalHeight, line: Math.max(1, 3 * img.naturalWidth / img.clientWidth) })
            }} />
            {!!size.w && <svg data-tool={tool} viewBox={`0 0 ${size.w} ${size.h}`} preserveAspectRatio="none" fill="none" stroke={ink} strokeWidth={size.line} strokeLinecap="round" strokeLinejoin="round"
              onPointerDown={stroke} onPointerMove={stroke} onPointerUp={stroke} onPointerCancel={(e) => { if (active.current?.id === e.pointerId) undo() }}>
              {marks.map((mark, i) => {
                const item = moving?.index === i ? moving.at : mark
                if ('path' in item) return (
                  <g key={i} data-mark={i} data-selected={selected === i} transform={`translate(${item.x} ${item.y})`}>
                    <path d={item.path} stroke="transparent" strokeWidth={size.line * 4} />
                    <path d={item.path} />
                  </g>
                )
                return (
                  <text key={i} data-mark={i} data-selected={selected === i} fontSize={item.fontSize} fontFamily="sans-serif" fontWeight="600" fill={ink} stroke="none">
                    {item.text.split('\n').map((line, j) => <tspan key={j} x={item.x} y={baseline(item, j)}>{line}</tspan>)}
                  </text>
                )
              })}
              {draft && <path d={draft} />}
            </svg>}
            {editor && (
              <div className="annotation-editor">
                <textarea className="annotation-label" data-mark="-1" aria-label="Annotation text" autoFocus wrap="off"
                  value={editor.text}
                  style={{ left: `${100 * editor.x / size.w}%`, top: `${100 * editor.y / size.h}%`,
                    width: `${100 * editor.width / size.w}%`, height: `${100 * editor.height / size.h}%`,
                    fontSize: `${100 * editor.fontSize / size.w}cqw`, color: ink }}
                  onChange={(e) => setLabel({ ...editor, text: e.target.value })}
                  onBlur={commitLabel}
                  onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) e.currentTarget.blur() }}
                />
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
