import { autosaves, closeTab, updateTab, type Tab } from '../tabs'
import { CodeEditor, WrapButton } from './CodeEditor'
import { Annotate } from './Annotate'
import { FileIcon, FileCodeIcon } from '@primer/octicons-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useStore } from '../store'
import { readFileText, renameFile, saveFileText } from '../sync'
import type { FileNode } from '../types'
import { conversationTitle, isCodeFile } from '../util'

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

export function Viewer({ id, data, image, tab }: { id: string; data: FileNode['data']; image?: FileNode; tab?: Tab }) {
  const code = data.kind === 'text' && isCodeFile(data.name)
  const close = () => tab ? void closeTab(tab.id) : useStore.getState().setOpenFile(null)
  const [text, setText] = useState<string | null>(null)
  const [name, setName] = useState(data.name)
  const [previousName, setPreviousName] = useState(data.name)
  if (previousName !== data.name) {
    setName(data.name)
    setPreviousName(data.name)
  }
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pending = useRef<string | null>(null)
  const [wrapped, setWrapped] = useState(false)
  const editor = useRef<HTMLTextAreaElement>(null)
  const conversation = data.kind === 'conversation'
  const markdown = conversation || (data.kind === 'text' && /\.(md|markdown)$/i.test(data.name))
  const viewKey = conversation ? 'pelota.conversationView' : 'pelota.markdownView'
  const [preview, setPreview] = useState(() => {
    const saved = localStorage.getItem(viewKey)
    return conversation ? saved !== 'source' : !tab?.source && saved === 'preview'
  })
  const showingPreview = markdown && preview && !tab?.source && !!text
  const switchView = (next: boolean) => {
    localStorage.setItem(viewKey, next ? 'preview' : 'source')
    if (tab) updateTab(tab.id, { source: false })
    setPreview(next)
    if (!next) requestAnimationFrame(() => editor.current?.focus())
  }

  const [status, setStatus] = useState('')
  const writing = useRef<Promise<boolean> | null>(null)
  const tabId = tab?.id
  const save = useCallback(async () => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
    if (writing.current) return writing.current
    if (pending.current === null || !tabId) return true
    const write = async () => {
      setStatus('Saving…')
      while (pending.current !== null) {
        const draft = pending.current
        try {
          await saveFileText(id, draft)
        } catch {
          setStatus('Save failed')
          useStore.getState().showToast("Couldn't save the file.", { tone: 'error' })
          return false
        }
        if (pending.current === draft) pending.current = null
      }
      setStatus('Saved')
      updateTab(tabId, { dirty: false })
      return true
    }
    writing.current = write().finally(() => { writing.current = null })
    return writing.current
  }, [id, tabId])

  useEffect(() => {
    if (!tabId) return
    autosaves.set(tabId, save)
    return () => {
      autosaves.delete(tabId)
      if (timer.current) clearTimeout(timer.current)
    }
  }, [save, tabId])

  // Refresh a board file when its card changes, without replacing an edit in flight.
  useEffect(() => {
    if (!tabId || pending.current !== null) return
    let live = true
    void readFileText(id).then(t => {
      if (!live || pending.current !== null) return
      if (!t) setPreview(false)
      setText(t)
    }).catch(() => {
      if (live) useStore.getState().showToast("Couldn't open the file.", { tone: 'error' })
    })
    return () => { live = false }
  }, [id, tabId, data.preview, data.size, data.at])

  const { kind } = data
  const agentsMd = !!data.guide
  const src = `/api/file/${encodeURIComponent(id)}?canvas=${encodeURIComponent(useStore.getState().boardId)}&v=${encodeURIComponent(data.at ?? '')}`

  const rename = () => {
    const next = name.trim()
    if (next && next !== data.name) void renameFile(id, next)
    else setName(data.name)
  }

  const title = agentsMd || kind === 'conversation' ? (
    <h2>{kind === 'conversation' ? conversationTitle(data.at) : data.name}</h2>
  ) : (
    <textarea
      className="file-title"
      data-tip={name}
      rows={1}
      cols={Math.max(name.length, 4)}
      value={name}
      onChange={(e) => {
        setName(e.target.value.replace(/[\r\n]/g, ''))
      }}
      onBlur={rename}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
          e.preventDefault()
          e.currentTarget.blur()
        }
      }}
      aria-label="File name"
      spellCheck={false}
    />
  )
  if (image) return <Annotate file={image} src={src} cancel={close} title={title} />

  return (

      <div className="modal doc" role="region" aria-label={data.name}
        onKeyDown={(e) => {
          e.stopPropagation()
          if (e.key === 'Escape' && !e.nativeEvent.isComposing) close()
          if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
            e.preventDefault()
            save()
          }
        }}
        onPaste={(e) => e.stopPropagation()} onCopy={(e) => e.stopPropagation()}>
        <div className="modal-bar">
          {title}
          {status && <span className="save-status" role="status">{status}</span>}
          <div className="doc-views" role="group" aria-label={markdown ? 'Markdown view' : 'File view'}>
            {code && <WrapButton wrapped={wrapped} toggle={() => setWrapped(!wrapped)} />}
            {markdown && <>
              <button className="icon-button" aria-label="Source" aria-pressed={!showingPreview} onClick={() => switchView(false)}>
                <FileCodeIcon size={16} /><span className="tip">Source</span>
              </button>
              <button className="icon-button" aria-label="Preview" aria-pressed={showingPreview} disabled={!text} onClick={() => switchView(true)}>
                <FileIcon size={16} /><span className="tip">Preview</span>
              </button>
            </>}
          </div>
        </div>
        {showingPreview && <MarkdownPreview text={text} />}
        <CodeEditor wrap={code && !wrapped ? 'off' : 'soft'} loading={text === null} tabId={tabId} file={code ? data.name : undefined}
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
            if (tabId) updateTab(tabId, { dirty: true })
            setStatus('Edited')
            setText(e.target.value)
            pending.current = e.target.value
            if (timer.current) clearTimeout(timer.current)
            timer.current = setTimeout(save, SAVE_MS)
          }}
          spellCheck={!conversation && !code}
          autoFocus={kind !== 'conversation'}
        />
      </div>

  )
}
