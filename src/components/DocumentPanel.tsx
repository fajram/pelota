import { useShallow } from 'zustand/react/shallow'
import { XIcon } from '@primer/octicons-react'
import { useEffect, useRef, useState } from 'react'
import { useStore } from '../store'
import { autosaves, closeTab, hasDraft, selectTab, useTabs } from '../tabs'
import type { FileNode } from '../types'
import { conversationTitle } from '../util'
import { LinkPicker } from './LinkPicker'
import { ProjectEditor } from './ProjectEditor'
import { PanelButton } from './PanelButton'
import { PanelResize } from './PanelResize'
import { Viewer } from './FileViewer'

export function FileViewer() {
  const file = useStore(s => s.openFileId && s.nodes.find((n): n is FileNode => n.id === s.openFileId && n.type === 'file'))
  const [picker, setPicker] = useState<string>()
  useEffect(() => {
    function searchProject(e: KeyboardEvent) {
      if (!(e.metaKey || e.ctrlKey) || !e.shiftKey || e.altKey || e.key.toLowerCase() !== 'f' || document.querySelector('dialog[open]')) return
      const store = useStore.getState()
      if (store.openFileId) return
      e.preventDefault()
      const { tabs, active, collapsed } = useTabs.getState()
      const tab = !collapsed && tabs.find(t => t.id === active)
      const current = tab && ('box' in tab ? tab.box : store.nodes.find(n => n.id === tab.file)?.parentId)
      const selected = store.nodes.find(n => n.selected)
      const boards = store.nodes.filter(n => n.type === 'primer')
      const box = current || (selected?.type === 'primer' ? selected.id : selected?.parentId) || (boards.length === 1 && boards[0]?.id)
      if (box) setPicker(box)
      else store.showToast('Select a board to search.')
    }
    window.addEventListener('keydown', searchProject, true)
    return () => window.removeEventListener('keydown', searchProject, true)
  }, [])
  return <>
    {picker && <LinkPicker box={picker} close={() => setPicker(undefined)} />}
    <DocumentPanel />
    {file && <Viewer key={file.id} id={file.id} data={file.data} image={file} />}
  </>
}

function DocumentPanel() {
  const { tabs, active, collapsed } = useTabs()
  // Moving cards changes positions, not the data the tabs display.
  const ids = new Set(tabs.flatMap(t => 'file' in t ? [t.file] : []))
  const files = useStore(useShallow(s => {
    const open = new Map<string, FileNode['data']>()
    if (!ids.size) return open
    for (const node of s.nodes) {
      if (node.type === 'file' && ids.has(node.id)) open.set(node.id, node.data)
    }
    return open
  }))
  const current = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    current.current?.parentElement?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [active, tabs.length, collapsed])
  useEffect(() => {
    for (const tab of tabs) {
      if ('file' in tab && !files.has(tab.file)) void closeTab(tab.id)
    }
  }, [files, tabs])
  useEffect(() => {
    const close = (e: Event) => {
      const id = useTabs.getState().active
      if (!id || useTabs.getState().collapsed || document.querySelector('.modal-backdrop')) return
      e.preventDefault()
      void closeTab(id)
    }
    const key = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'w') close(e)
    }
    const warn = (e: BeforeUnloadEvent) => { if (hasDraft()) e.preventDefault() }
    window.addEventListener('keydown', key, true)
    window.addEventListener('pelota-close-tab', close)
    window.addEventListener('beforeunload', warn)
    return () => {
      window.removeEventListener('keydown', key, true)
      window.removeEventListener('pelota-close-tab', close)
      window.removeEventListener('beforeunload', warn)
    }
  }, [])
  if (!active) return null
  return <>
    {collapsed && <PanelButton collapsed />}
    <aside className="doc-panel" inert={collapsed} aria-label="Files">
      <div className="doc-tab-bar">
        <div className="doc-tabs" role="tablist" aria-label="Open files" onKeyDown={e => {
          e.stopPropagation()
          if (e.key === 'Escape') void closeTab(active)
          if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
            e.preventDefault()
            const save = autosaves.get(active)
            if (save) void save()
            else document.querySelector<HTMLButtonElement>('.doc-content:not([hidden]) .project-save')?.click()
          }
          if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
          e.preventDefault()
          const index = tabs.findIndex(t => t.id === active)
          selectTab(tabs[(index + (e.key === 'ArrowLeft' ? -1 : 1) + tabs.length) % tabs.length]!.id)
          requestAnimationFrame(() => current.current?.focus())
        }}>
          {tabs.map(tab => {
            const data = 'file' in tab ? files.get(tab.file) : undefined
            const title = 'path' in tab ? tab.path : data?.kind === 'conversation' ? conversationTitle(data.at) : data?.name
            const selected = tab.id === active
            return <div key={tab.id} className={'doc-tab' + (selected ? ' is-current' : '')}>
              <button role="tab" ref={selected ? current : null} aria-selected={selected} tabIndex={selected ? 0 : -1}
                data-tip={title} onClick={() => selectTab(tab.id)}>
                {title?.split('/').pop()}{tab.dirty && 'path' in tab && ' *'}
              </button>
              <button aria-label={'Close ' + title} disabled={tab.saving} onClick={() => void closeTab(tab.id)}><XIcon size={10} /></button>
            </div>
          })}
        </div>
        <PanelButton />
      </div>
      {tabs.map(tab => {
        if (!tab.visited) return null
        const file = 'file' in tab && files.get(tab.file)
        return <div role="tabpanel" className="doc-content" key={tab.id} hidden={tab.id !== active}>
          {'path' in tab ? <ProjectEditor path={tab.path} box={tab.box} id={tab.id} /> :
            file && <Viewer id={tab.file} data={file} tab={tab} />}
        </div>
      })}
      <PanelResize />
    </aside>
  </>
}
