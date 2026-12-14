import { CardMenu, PinMark } from '../components/CardMenu'
import { ChangedMark } from '../components/ChangedMark'
import type { NodeProps } from '@xyflow/react'
import { useRef } from 'react'
import { useStore } from '../store'
import { isTokenRef } from '../model'
import type { SourceData, SourceNode as SourceNodeType } from '../types'
import { useFocusWhenVisible } from '../useFocusWhenVisible'

const validUrl = (data: SourceData) => {
  try {
    const u = new URL(data.url)
    return data.kind === 'mcp' ? u.protocol === 'https:' && !!data.name.trim() : /^https?:$/.test(u.protocol)
  } catch {
    return false
  }
}

/**
 * An MCP server (or a pasted link) on the canvas. Agents Pelota opens on the box start with its
 * MCP servers connected; links are listed for them to read.
 * Double-click to edit; an empty card disappears.
 */
export function SourceNode({ id, data, selected }: NodeProps<SourceNodeType>) {
  const editing = useStore((s) => s.editingId === id)
  const { setEditing, updateSource, removeNode } = useStore.getState()
  const ref = useRef<HTMLInputElement>(null)
  useFocusWhenVisible(ref, editing)

  // A token is kept by name ($GITHUB_TOKEN), never the secret: anything else is dropped, and said so
  const badToken = data.kind === 'mcp' && !!data.token && !isTokenRef(data.token)
  const finish = () => {
    setEditing(null)
    if (!validUrl(data)) return removeNode(id)
    if (data.kind === 'mcp' && badToken) {
      const { token: _secret, ...rest } = data
      updateSource(id, rest)
      useStore.getState().showToast("The token wasn't saved. Use its name, like $GITHUB_TOKEN, not the token itself.")
    }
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
              placeholder="$TOKEN_NAME (optional)"
              onChange={(e) => updateSource(id, { ...data, token: e.target.value.trim() || undefined })}
              aria-invalid={badToken}
            />
            {badToken && <p className="source-hint">Use its name, like $GITHUB_TOKEN. The token itself is never saved.</p>}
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
  // Below the title, like a file card's preview: an MCP server's address (and token name), a link's path.
  let detail = data.kind === 'mcp' ? [data.url.replace(/^https?:\/\//, '').replace(/\/$/, ''), data.token].filter(Boolean).join('\n') : ''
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
    <div className={classes} onDoubleClick={() => setEditing(id)}>
      <ChangedMark id={id} />
      {data.pinned && <PinMark />}
      <CardMenu id={id} selected={selected} pinned={data.pinned} onEdit={() => setEditing(id)} />
      {data.url && (
        <span className="tip" role="tooltip">
          {data.url}
        </span>
      )}
      <header>
        <span className="file-icon" aria-hidden>
          {data.kind === 'mcp' ? '🔌' : '🔗'}
        </span>
        <span className="file-name">{title}</span>
      </header>
      {detail && (
        <p className="file-preview source-detail">
          {detail.split('\n').map((line) => (
            <span key={line}>{line}</span>
          ))}
        </p>
      )}
    </div>
  )
}
