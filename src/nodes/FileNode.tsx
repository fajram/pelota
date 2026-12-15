import { FileIcon, ImageIcon as OctImage, PencilIcon as OctPencil, PlugIcon as OctPlug } from '@primer/octicons-react'
import { NodeResizer, type NodeProps } from '@xyflow/react'
import { openFile } from '../sync'
import { useStore } from '../store'
import type { FileNode as FileNodeType } from '../types'
import { ago, conversationTitle, shortAgent } from '../util'
import { AgentIcon } from '../components/AgentIcon'
import { CardMenu, PinMark } from '../components/CardMenu'
import { ChangedMark } from '../components/ChangedMark'
import { Diagram } from '../components/Diagram'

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
  const classes = ['file-card', `kind-${data.kind}`, selected && 'is-selected', data.guide && 'is-agents-md', data.pinned && 'is-pinned']
    .filter(Boolean)
    .join(' ')

  if (data.kind === 'image') {
    return (
      <div className={classes} onDoubleClick={open} title={data.name}>
        <ChangedMark id={id} />
        {data.pinned && <PinMark />}
        <NodeResizer isVisible={selected} onResizeStart={() => useStore.getState().checkpoint()} keepAspectRatio minWidth={60} minHeight={40} lineClassName="resize-line" handleClassName="resize-handle" />
        <img src={`/api/file/${encodeURIComponent(data.copyFrom ?? id)}?v=${encodeURIComponent(data.at ?? '')}`} alt={data.name} draggable={false} />
      </div>
    )
  }

  if (data.kind === 'other') {
    // Any other file (a PDF, a design file, …): double-click opens it in its own app.
    const openIt = (e: React.MouseEvent) => {
      e.stopPropagation()
      openFile(id).catch((err: Error) => useStore.getState().showToast(err.message, { tone: 'error' }))
    }
    return (
      <div className={classes} onDoubleClick={openIt} title={`${data.name}: double-click to open`}>
        <ChangedMark id={id} />
        {data.pinned && <PinMark />}
        {!data.guide && <CardMenu id={id} selected={selected} pinned={data.pinned} onEdit={() => void openFile(id).catch((err: Error) => useStore.getState().showToast(err.message, { tone: 'error' }))} editLabel="Open" />}
        <header>
          <span className="file-icon" aria-hidden>
            📎
          </span>
          <span className="file-name">{data.name}</span>
        </header>
        <p className="file-preview is-empty">{[extOf(data.name).toUpperCase(), sizeOf(data.size)].filter(Boolean).join(' · ')}</p>
      </div>
    )
  }

  const agentsMd = !!data.guide
  // AGENTS.md usually starts with its own name as a heading; the card already shows it.
  const preview = (agentsMd ? data.preview?.replace(/^#\s*(AGENTS|CLAUDE)\.md\s*/i, '') : data.preview) ?? ''
  const empty = !preview.trim()
  const text = (
    <p className={`file-preview${empty ? ' is-empty' : ''}`}>
      {empty
        ? agentsMd
          ? 'Instructions every agent follows here. Double-click to write them.'
          : 'Empty'
        : plain(data.kind === 'conversation' ? preview.replace(/^#.*\n+/, '') : preview)}
    </p>
  )
  return (
    <div className={`${classes}${data.diagram ? ' has-diagram' : ''}`} onDoubleClick={open}>
      <ChangedMark id={id} />
      {data.pinned && <PinMark />}
      <CardMenu id={id} selected={selected} pinned={data.pinned} onEdit={() => useStore.getState().setOpenFile(id, data.kind === 'text')} editLabel={data.kind === 'conversation' ? 'Open' : 'Edit'} editOnly={data.guide} />
      {data.diagram && <NodeResizer isVisible={selected} onResizeStart={() => useStore.getState().checkpoint()} minWidth={160} minHeight={120} lineClassName="resize-line" handleClassName="resize-handle" />}
      <header>
        <span className="file-icon" aria-hidden>
          {data.kind === 'conversation' ? '💬' : agentsMd ? '📖' : '📄'}
        </span>
        <span className="file-name">{data.kind === 'conversation' ? conversationTitle(data.at) : data.name}</span>
      </header>
      {data.diagram ? <Diagram code={data.diagram} fallback={text} /> : text}
      {(data.by || !data.guide) && (
        // An agent's file is signed by it; anything else on the board was put there by the person.
        <footer title={data.at ? new Date(data.at).toLocaleString() : undefined}>
          <AgentIcon name={data.by ?? 'You'} tiny />
          <span className="idea-by">{shortAgent(data.by ?? 'You')}</span>
          {data.at && <span className="idea-at">{ago(data.at)}</span>}
        </footer>
      )}
    </div>
  )
}

const extOf = (name: string) => (/\.([^.]+)$/.exec(name)?.[1] ?? '')
const sizeOf = (bytes?: number) =>
  bytes === undefined ? '' : bytes < 1000 ? `${bytes} B` : bytes < 1_000_000 ? `${Math.round(bytes / 1000)} KB` : `${(bytes / 1_000_000).toFixed(1)} MB`

// Icons: Octicons (GitHub, MIT), drawn on a 16 px grid.
export const DocIcon = () => <FileIcon size={16} />
export const ImageIcon = () => <OctImage size={16} />
export const PencilIcon = () => <OctPencil size={16} />
export const PlugIcon = () => <OctPlug size={16} />
