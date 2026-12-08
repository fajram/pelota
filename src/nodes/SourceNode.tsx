import type { NodeProps } from '@xyflow/react'
import { useRef } from 'react'
import { SOURCE_PRESETS } from '../model'
import { useStore } from '../store'
import type { SourceData, SourceNode as SourceNodeType } from '../types'
import { useFocusWhenVisible } from '../useFocusWhenVisible'

const validUrl = (data: SourceData) => {
  try {
    const u = new URL(data.url)
    if (data.kind === 'mcp' && data.token && !/^\$[A-Za-z_]\w*$/.test(data.token)) return false // a $NAME, never the secret
    return data.kind === 'mcp' ? u.protocol === 'https:' && !!data.name.trim() : /^https?:$/.test(u.protocol)
  } catch {
    return false
  }
}

/**
 * An MCP server (or a pasted link) on the canvas. Agents Primer opens on the box start with its
 * MCP servers connected; links are listed for them to read.
 * Double-click to edit; an empty card disappears.
 */
export function SourceNode({ id, data, selected }: NodeProps<SourceNodeType>) {
  const editing = useStore((s) => s.editingId === id)
  const { setEditing, updateSource, removeNode } = useStore.getState()
  const ref = useRef<HTMLInputElement>(null)
  useFocusWhenVisible(ref, editing)

  const finish = () => {
    setEditing(null)
    if (!validUrl(data)) removeNode(id)
  }

  const classes = ['source', `is-${data.kind}`, selected && 'is-selected', editing && 'is-editing'].filter(Boolean).join(' ')

  if (editing) {
    return (
      <form
        className={`${classes} nodrag`}
        onSubmit={(e) => {
          e.preventDefault()
          finish()
        }}
        onKeyDown={(e) => e.key === 'Escape' && finish()}
        // Finish when focus leaves the card.
        onBlur={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && finish()}
      >
        {data.kind === 'mcp' ? (
          <>
            <div className="source-kinds">
              <span className="source-form-title">MCP server</span>
              {SOURCE_PRESETS.map((p) => (
                <button
                  key={p.name}
                  type="button"
                  className="preset"
                  onClick={() => updateSource(id, { kind: 'mcp', name: p.name, url: p.url, token: p.token })}
                >
                  {p.name}
                </button>
              ))}
            </div>
            <input value={data.name} placeholder="Name" onChange={(e) => updateSource(id, { ...data, name: e.target.value })} />
            <input
              ref={ref}
              value={data.url}
              placeholder="https://…/mcp"
              onChange={(e) => updateSource(id, { ...data, url: e.target.value.trim() })}
            />
            <input
              value={data.token ?? ''}
              placeholder="$TOKEN_NAME from your environment"
              onChange={(e) => updateSource(id, { ...data, token: e.target.value.trim() || undefined })}
            />
            <small className="source-form-hint">Agents you open on this board start with it connected.</small>
          </>
        ) : (
          <input ref={ref} value={data.url} placeholder="Paste a link" onChange={(e) => updateSource(id, { ...data, url: e.target.value.trim() })} />
        )}
        <button type="submit" className="button" disabled={!validUrl(data)}>
          Done
        </button>
      </form>
    )
  }

  let title = data.kind === 'mcp' ? data.name : data.url
  let detail = data.kind === 'mcp' ? `MCP${data.token ? ` · ${data.token}` : ''}` : ''
  if (data.kind === 'link') {
    try {
      const u = new URL(data.url)
      title = u.hostname.replace(/^www\./, '')
      detail = decodeURIComponent(u.pathname + u.search).replace(/^\/$/, '')
    } catch {
      // keep the raw text
    }
  }

  return (
    <div className={classes} onDoubleClick={() => setEditing(id)} title={data.url}>
      <span className="source-icon" aria-hidden>
        {data.kind === 'mcp' ? '⚡︎' : '↗'}
      </span>
      <span className="source-text">
        <strong>{title}</strong>
        {detail && <small>{detail}</small>}
      </span>
    </div>
  )
}
