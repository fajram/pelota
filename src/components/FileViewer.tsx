import { Annotate } from './Annotate'
import { EyeIcon, TerminalIcon, XIcon } from '@primer/octicons-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useStore } from '../store'
import { readFileText, renameFile, saveFileText } from '../sync'
import type { FileNode } from '../types'
import { conversationTitle } from '../util'

const SAVE_MS = 400

function MarkdownPreview({ text }: { text: string }) {
  const [html, setHtml] = useState<string | null>(null)
  const article = useRef<HTMLElement>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let live = true
    article.current?.focus()
    import('./markdown').then(({ renderMarkdown }) => {
      if (live) setHtml(renderMarkdown(text))
    }).catch(() => live && setFailed(true))
    return () => { live = false }
  }, [text])
  if (failed) return <p className="doc-preview">Couldn't show the preview. Switch to Source to read the file.</p>
  return <article ref={article} className="doc-preview" tabIndex={0} dangerouslySetInnerHTML={{ __html: html ?? 'Loading…' }} />
}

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
  const editor = useRef<HTMLTextAreaElement>(null)
  const conversation = file.data.kind === 'conversation'
  const markdown = conversation || (file.data.kind === 'text' && /\.(md|markdown)$/i.test(file.data.name))
  const viewKey = conversation ? 'pelota.conversationView' : 'pelota.markdownView'
  const [preview, setPreview] = useState(() => {
    const saved = localStorage.getItem(viewKey)
    return conversation ? saved !== 'source' : !useStore.getState().openInSource && saved === 'preview'
  })
  const showingPreview = markdown && preview && !!text
  const switchView = (next: boolean) => {
    localStorage.setItem(viewKey, next ? 'preview' : 'source')
    setPreview(next)
    if (!next) requestAnimationFrame(() => editor.current?.focus())
  }

  const save = useCallback(() => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
    if (pending.current !== null) void saveFileText(id, pending.current)
    pending.current = null
  }, [id])

  useEffect(() => {
    let live = true
    if (file.data.kind !== 'image') void readFileText(id).then((t) => {
      if (!live) return
      if (!t) setPreview(false)
      setText(t)
    })
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && useStore.getState().setOpenFile(null)
    window.addEventListener('keydown', onKey)
    return () => {
      live = false
      window.removeEventListener('keydown', onKey)
      save()
    }
  }, [id, save, file.data.kind])

  const { kind } = file.data
  const agentsMd = !!file.data.guide
  const src = `/api/file/${encodeURIComponent(file.id)}?v=${encodeURIComponent(file.data.at ?? '')}`

  const rename = () => {
    const next = name.trim()
    if (next && next !== file.data.name) void renameFile(file.id, next)
    else setName(file.data.name)
  }

  const title = agentsMd || kind === 'conversation' ? (
    <h2>{kind === 'conversation' ? conversationTitle(file.data.at) : file.data.name}</h2>
  ) : (
    <input
      className="file-title"
      size={Math.max(name.length, 4)}
      value={name}
      onChange={(e) => setName(e.target.value)}
      onBlur={rename}
      onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
      aria-label="File name"
      spellCheck={false}
    />
  )
  if (kind === 'image') return <Annotate file={file} src={src} cancel={close} title={title} />

  return (
    <div className="modal-backdrop" onPointerDown={(e) => e.target === e.currentTarget && close()}>
      <div className="modal doc" role="dialog" aria-label={file.data.name}
        onKeyDown={(e) => { if (e.key !== 'Escape') e.stopPropagation() }}
        onPaste={(e) => e.stopPropagation()} onCopy={(e) => e.stopPropagation()}>
        <div className="modal-bar">
          {title}
          {markdown && (
            <div className="doc-views" role="group" aria-label="Markdown view">
              <button className="icon-button" aria-label="Source" aria-pressed={!showingPreview} onClick={() => switchView(false)}>
                <TerminalIcon size={16} /><span className="tip">Source</span>
              </button>
              <button className="icon-button" aria-label="Preview" aria-pressed={showingPreview} disabled={!text} onClick={() => switchView(true)}>
                <EyeIcon size={16} /><span className="tip">Preview</span>
              </button>
            </div>
          )}
          <button className="icon-button" onClick={close} aria-label="Close">
            <XIcon size={16} />
          </button>
        </div>
        {showingPreview && <MarkdownPreview text={text} />}
        <textarea
          ref={editor}
          hidden={showingPreview}
          className="doc-editor"
          value={text ?? ''}
          placeholder={
            text === null
              ? 'Loading…'
              : conversation ? 'Empty conversation' : agentsMd
                ? '# AGENTS.md\n\nWhat should every agent know here? Goals, decisions, how you like to work…'
                : 'Write…'
          }
          readOnly={text === null || kind === 'conversation'}
          onChange={conversation ? undefined : (e) => {
            setText(e.target.value)
            pending.current = e.target.value
            if (timer.current) clearTimeout(timer.current)
            timer.current = setTimeout(save, SAVE_MS)
          }}
          spellCheck={kind !== 'conversation'}
          autoFocus={kind !== 'conversation'}
        />
      </div>
    </div>
  )
}
