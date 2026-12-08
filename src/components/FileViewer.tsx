import { XIcon } from '@primer/octicons-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useStore } from '../store'
import { readFileText, renameFile, saveFileText } from '../sync'
import type { FileNode } from '../types'
import { conversationTitle } from '../util'

const SAVE_MS = 400

/** Open a file: edit a text file (saves as you type), read a conversation, or see an image. */
export function FileViewer() {
  const file = useStore((s) => s.nodes.find((n): n is FileNode => n.id === s.openFileId && n.type === 'file'))
  return file ? <Viewer key={file.id} file={file} /> : null
}

function Viewer({ file }: { file: FileNode }) {
  const close = () => useStore.getState().setOpenFile(null)
  const [text, setText] = useState<string | null>(null)
  const [name, setName] = useState(file.data.name)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pending = useRef<string | null>(null)
  const id = file.id

  const save = useCallback(() => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
    if (pending.current !== null) void saveFileText(id, pending.current)
    pending.current = null
  }, [id])

  useEffect(() => {
    let live = true
    void readFileText(id).then((t) => live && setText(t))
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && useStore.getState().setOpenFile(null)
    window.addEventListener('keydown', onKey)
    return () => {
      live = false
      window.removeEventListener('keydown', onKey)
      save()
    }
  }, [id, save])

  const { kind } = file.data
  const agentsMd = !!file.data.guide
  const hint = agentsMd
    ? 'Every agent working on this board follows these instructions'
    : kind === 'conversation'
      ? `Saved conversation${file.data.by ? ` with ${file.data.by}` : ''}. Agents read it when they need the detail`
      : kind === 'image'
        ? 'Agents can open this image'
        : 'Agents read this file'

  const rename = () => {
    const next = name.trim()
    if (next && next !== file.data.name) void renameFile(file.id, next)
    else setName(file.data.name)
  }

  return (
    <div className="modal-backdrop" onPointerDown={(e) => e.target === e.currentTarget && close()}>
      <div className={`modal doc${kind === 'image' ? ' is-image' : ''}`} role="dialog" aria-label={file.data.name}>
        <div className="modal-bar">
          {agentsMd || kind === 'conversation' ? (
            <h2>{kind === 'conversation' ? conversationTitle(file.data.at) : file.data.name}</h2>
          ) : (
            <input
              className="file-title"
              value={name}
              onChange={(e) => setName(e.target.value)}
              onBlur={rename}
              onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
              aria-label="File name"
              spellCheck={false}
            />
          )}
          <span className="hint">{hint}</span>
          <button className="icon-button" onClick={close} aria-label="Close">
            <XIcon size={16} />
          </button>
        </div>
        {kind === 'image' ? (
          <div className="image-view">
            <img src={`/api/file/${encodeURIComponent(file.id)}?v=${encodeURIComponent(file.data.at ?? '')}`} alt={file.data.name} />
          </div>
        ) : (
          <textarea
            className="doc-editor"
            value={text ?? ''}
            placeholder={
              text === null
                ? 'Loading…'
                : agentsMd
                  ? '# AGENTS.md\n\nWhat should every agent know here? Goals, decisions, how you like to work…'
                  : 'Write…'
            }
            readOnly={text === null || kind === 'conversation'}
            onChange={(e) => {
              setText(e.target.value)
              pending.current = e.target.value
              if (timer.current) clearTimeout(timer.current)
              timer.current = setTimeout(save, SAVE_MS)
            }}
            spellCheck={kind !== 'conversation'}
            autoFocus={kind !== 'conversation'}
          />
        )}
      </div>
    </div>
  )
}
