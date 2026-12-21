import { LinkExternalIcon } from '@primer/octicons-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { closeTab, updateTab, useTabs } from '../tabs'
import { CodeEditor } from './CodeEditor'
import { useEditors } from '../installedAgents'
import { api, flush, openEditor } from '../sync'

type Source = { file: string; version: string; text: string }

export function ProjectEditor({ id, box, path }: { id: string; box: string; path: string }) {
  const target = useMemo(() => ({ box, pick: path }), [box, path])
  const editor = useRef<HTMLTextAreaElement>(null)
  const [source, setSource] = useState<Source>()
  const [text, setText] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [plain, setPlain] = useState(false)
  const editors = useEditors()
  const external = editors.find(e => e.preferred && e.status !== 'missing') ?? editors.find(e => e.status !== 'missing')
  const label = 'Open in ' + (external?.label ?? 'VS Code')
  const dirty = !!source && text !== source.text

  useEffect(() => {
    let active = true
    void flush().then(() => api<Source | { external: true }>('/project-source', target)).then(result => {
      if (!active) return
      if ('external' in result) {
        setError('This file needs an external editor.')
        return
      }
      setError('')
      setSource(result)
      setText(result.text)
    }).catch((e: Error) => { if (active) setError(e.message) })
    return () => { active = false }
  }, [target])

  useEffect(() => {
    const el = editor.current
    if (!el || !source || useTabs.getState().active !== id) return
    el.focus({ preventScroll: true })
  }, [source, id])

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
          {dirty && (
            <button className="link project-save" disabled={saving} onClick={save}>
              {saving ? 'Saving…' : /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘S to save' : 'Ctrl+S to save'}
            </button>
          )}
          <div className="doc-views">
            <button className="icon-button" aria-label={label} onClick={() => {
              void openEditor(target).catch((e: Error) => setError(e.message))
            }}>
              <LinkExternalIcon size={16} /><span className="tip">{label}</span>
            </button>
          </div>
        </div>
        {error && <p className="project-warning" role="alert">{error}</p>}
        {source && <CodeEditor tabId={id} file={source.file} ref={editor} className="doc-editor" aria-label="Project source"
          plain={plain}
          value={text} readOnly={saving} onChange={e => {
            setText(e.target.value)
            updateTab(id, { dirty: e.target.value !== source.text })
          }} />}
      </section>

  )
}
