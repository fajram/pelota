import { LinkExternalIcon } from '@primer/octicons-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { closeTab, updateTab, useTabs } from '../tabs'
import { CodeEditor, WrapButton } from './CodeEditor'
import { useEditors } from '../installedAgents'
import { api, flush, openEditor } from '../sync'

type Source = { file: string; version: string; text: string }

export function ProjectEditor({ id, box, path }: { id: string; box: string; path: string }) {
  const target = useMemo(() => ({ box, pick: path }), [box, path])
  const [wrapped, setWrapped] = useState(false)
  const editor = useRef<HTMLTextAreaElement>(null)
  const [source, setSource] = useState<Source>()
  const [text, setText] = useState('')
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  const [saving, setSaving] = useState(false)
  const [plain, setPlain] = useState(false)
  const editors = useEditors()
  const external = editors.find(e => e.preferred && e.status !== 'missing') ?? editors.find(e => e.status !== 'missing')
  const label = 'Open in ' + (external?.label ?? 'VS Code')
  const dirty = !!source && text !== source.text

  const visible = useTabs(s => s.active === id && !s.collapsed)
  useEffect(() => {
    if (!visible || dirty || saving) return
    let request: AbortController | undefined
    async function reload() {
      request?.abort()
      const { signal } = request = new AbortController()
      try {
        await flush()
        const result = await api<Source | { external: true }>('/project-source', target, signal)
        const tab = useTabs.getState().tabs.find(t => t.id === id)
        if (signal.aborted || !tab || tab.dirty || tab.saving) return
        if ('external' in result) {
          setError('This file needs an external editor.')
          return
        }
        setError('')
        setSource(previous => {
          if (previous?.version === result.version) return previous
          return result
        })
        setText(result.text)
      } catch (e) {
        if (!signal.aborted && e instanceof Error) setError(e.message)
      }
    }
    void reload()
    window.addEventListener('focus', reload)
    return () => {
      request?.abort()
      window.removeEventListener('focus', reload)
    }
  }, [visible, dirty, saving, target, id])

  const loaded = !!source
  useEffect(() => {
    if (loaded && useTabs.getState().active === id) editor.current?.focus({ preventScroll: true })
  }, [loaded, id])

  async function save() {
    const input = editor.current
    if (!source || !input || saving) return
    // Never send a stale React snapshot or write different text from the syntax layer.
    const layer = input.previousElementSibling
    const draft = input.value
    if (draft !== text || (layer?.tagName === 'PRE' && layer.textContent !== draft + '\u200b')) {
      setPlain(true)
      setText(draft)
      updateTab(id, { dirty: draft !== source.text })
      setError('Save stopped. The displayed code and draft differed. Check the text before saving again.')
      return
    }
    if (!dirty) return
    updateTab(id, { saving: true })
    setSaving(true)
    setError('')
    try {
      const { version } = await api<{ version: string }>('/project-source', { ...target, edit: { version: source.version, text: draft } })
      setSource({ file: source.file, version, text: draft })
      setSaved(true)
      updateTab(id, { dirty: false })
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't save this file.")
    } finally {
      updateTab(id, { saving: false })
      setSaving(false)
    }
  }

  const close = () => void closeTab(id)
  return (
      <section className="modal doc" role="region" aria-label="Project file" onKeyDown={e => {
        e.stopPropagation()
        if (e.nativeEvent.isComposing) return
        if (e.key === 'Escape') close()
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
          e.preventDefault()
          void save()
        }
      }} onCopy={e => e.stopPropagation()} onPaste={e => e.stopPropagation()}>
        <div className="modal-bar">
          <h2 data-tip={path}>{path}</h2>
          {saved && !dirty && <span className="save-status" role="status">Saved</span>}
          {dirty && (
            <button className="link project-save" disabled={saving} onClick={save}>
              {saving ? 'Saving…' : /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘S to save' : 'Ctrl+S to save'}
            </button>
          )}
          <div className="doc-views">
            {source && <WrapButton wrapped={wrapped} toggle={() => setWrapped(!wrapped)} />}
            <button className="icon-button" aria-label={label} onClick={() => {
              void openEditor(target).catch((e: Error) => setError(e.message))
            }}>
              <LinkExternalIcon size={16} /><span className="tip">{label}</span>
            </button>
          </div>
        </div>
        {error && <p className="project-warning" role="alert">{error}</p>}
        {source && <CodeEditor wrap={wrapped ? 'soft' : 'off'} tabId={id} file={source.file} ref={editor} className="doc-editor" aria-label="Project source"
          plain={plain}
          value={text} readOnly={saving} onChange={e => {
            setSaved(false)
            setText(e.target.value)
            updateTab(id, { dirty: e.target.value !== source.text })
          }} />}
      </section>

  )
}
