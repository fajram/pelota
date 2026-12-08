import { NodeResizer, type NodeProps } from '@xyflow/react'
import { AGENTS_MD } from '../model'
import { useStore } from '../store'
import type { FileNode as FileNodeType } from '../types'
import { agentColor, ago, conversationTitle, initials } from '../util'

/** The preview without Markdown noise: first lines, no heading marks or bold. */
const plain = (md: string) =>
  md
    .replace(/^#+\s*/gm, '')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/^>\s*/gm, '')
    .trim()

/**
 * A file in a box: a text file (AGENTS.md first), an image, or a saved conversation.
 * Double-click to open it. Images can be resized.
 */
export function FileNode({ id, data, selected }: NodeProps<FileNodeType>) {
  const open = (e: React.MouseEvent) => {
    e.stopPropagation()
    useStore.getState().setOpenFile(id)
  }
  const classes = ['file-card', `kind-${data.kind}`, selected && 'is-selected', data.name === AGENTS_MD && 'is-agents-md']
    .filter(Boolean)
    .join(' ')

  if (data.kind === 'image') {
    return (
      <div className={classes} onDoubleClick={open} title={data.name}>
        <NodeResizer isVisible={selected} keepAspectRatio minWidth={60} minHeight={40} lineClassName="resize-line" handleClassName="resize-handle" />
        <img src={`/api/file/${encodeURIComponent(id)}?v=${encodeURIComponent(data.at ?? '')}`} alt={data.name} draggable={false} />
      </div>
    )
  }

  const agentsMd = data.name === AGENTS_MD
  // AGENTS.md usually starts with its own name as a heading; the card already shows it.
  const preview = (agentsMd ? data.preview?.replace(/^#\s*AGENTS\.md\s*/i, '') : data.preview) ?? ''
  const empty = !preview.trim()
  return (
    <div className={classes} onDoubleClick={open}>
      <header>
        <span className="file-icon" aria-hidden>
          {data.kind === 'conversation' ? <ChatIcon /> : <DocIcon />}
        </span>
        <span className="file-name">{data.kind === 'conversation' ? conversationTitle(data.at) : data.name}</span>
      </header>
      <p className={`file-preview${empty ? ' is-empty' : ''}`}>
        {empty
          ? agentsMd
            ? 'Instructions every agent follows here. Double-click to write them.'
            : 'Empty'
          : plain(data.kind === 'conversation' ? preview.replace(/^#.*\n+/, '') : preview)}
      </p>
      {data.by && (
        <footer title={data.at ? new Date(data.at).toLocaleString() : undefined}>
          <span className="avatar tiny" style={{ background: agentColor(data.by) }}>
            {initials(data.by)}
          </span>
          <span className="idea-by">{data.by}</span>
          {data.at && <span className="idea-at">{ago(data.at)}</span>}
        </footer>
      )}
    </div>
  )
}

export const DocIcon = () => (
  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4">
    <path d="M4 1.75h5.25L12.5 5v9.25H4z" strokeLinejoin="round" />
    <path d="M9 1.75V5.25h3.5M6 8.5h4.5M6 11h4.5" strokeLinecap="round" />
  </svg>
)
export const ChatIcon = () => (
  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4">
    <path d="M2.5 3.5h11v7.5H7l-3 2.5V11H2.5z" strokeLinejoin="round" />
  </svg>
)
export const ImageIcon = () => (
  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4">
    <rect x="2" y="2.75" width="12" height="10.5" rx="1.5" />
    <circle cx="6" cy="6.5" r="1.25" />
    <path d="M2.5 12l3.75-3.5 2.5 2.25L11 8.5l2.75 3" strokeLinejoin="round" />
  </svg>
)
export const PencilIcon = () => (
  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4">
    <path d="M10.75 2.5l2.75 2.75-8 8H2.75V10.5z" strokeLinejoin="round" />
    <path d="M9 4.25L11.75 7" />
  </svg>
)
export const PlugIcon = () => (
  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round">
    <path d="M6 1.75v3M10 1.75v3M4.25 4.75h7.5V7.5a3.75 3.75 0 0 1-7.5 0zM8 11.25v3" strokeLinejoin="round" />
  </svg>
)
