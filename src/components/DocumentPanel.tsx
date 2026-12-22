import { useShallow } from 'zustand/react/shallow'
import { XIcon } from '@primer/octicons-react'
import { useEffect, useRef, useState } from 'react'
import { useStore } from '../store'
import { autosaves, closeTab, hasDraft, moveTab, selectTab, useTabs } from '../tabs'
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
  const [slide, setSlide] = useState<{ id: string; x: number; to: number; step: number }>()
  const drag = useRef<{ start: number; scroll: number; pointer: number } | null>(null)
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
  const from = slide ? tabs.findIndex(t => t.id === slide.id) : -1
  return <>
    {collapsed && <PanelButton collapsed />}
    <aside className="doc-panel" inert={collapsed} aria-label="Files">
      <div className="doc-tab-bar">
        <div className="doc-tabs" role="tablist" aria-label="Open files"
          onKeyDown={e => {
            e.stopPropagation()
            if (drag.current) {
              if (e.key === 'Escape') {
                drag.current = null
                setSlide(undefined)
              }
              return
            }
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
            const to = index + (e.key === 'ArrowLeft' ? -1 : 1)
            if (e.shiftKey) moveTab(active, to)
            else selectTab(tabs[(to + tabs.length) % tabs.length]!.id)
            requestAnimationFrame(() => current.current?.focus())
          }}>
          {tabs.map((tab, index) => {
            const data = 'file' in tab ? files.get(tab.file) : undefined
            const title = 'path' in tab ? tab.path : data?.kind === 'conversation' ? conversationTitle(data.at) : data?.name
            const selected = tab.id === active
            const sliding = slide?.id === tab.id
            const shift = !slide ? 0 : sliding ? slide.x :
              index >= slide.to && index < from ? slide.step :
              index <= slide.to && index > from ? -slide.step : 0
            return <div key={tab.id} className={'doc-tab' + (selected ? ' is-current' : '') + (sliding ? ' is-sliding' : '')}
              style={shift ? { transform: 'translateX(' + shift + 'px)' } : undefined}>
              <button role="tab" ref={selected ? current : null} aria-selected={selected} tabIndex={selected ? 0 : -1}
                aria-keyshortcuts="Shift+ArrowLeft Shift+ArrowRight"
                onPointerDown={e => {
                  if (e.button !== 0 || !e.isPrimary || drag.current) return
                  if (!selected) selectTab(tab.id)
                  const row = e.currentTarget.parentElement!.parentElement!
                  drag.current = { start: e.clientX, scroll: row.scrollLeft, pointer: e.pointerId }
                  e.currentTarget.setPointerCapture(e.pointerId)
                }}
                onPointerMove={e => {
                  const start = drag.current
                  if (!start || start.pointer !== e.pointerId || tabs.length < 2) return
                  if (!slide && Math.abs(e.clientX - start.start) < 4) return
                  const item = e.currentTarget.parentElement!
                  const row = item.parentElement!
                  const bounds = row.getBoundingClientRect()
                  if (e.clientX < bounds.left + 20) row.scrollLeft -= 16
                  else if (e.clientX > bounds.right - 20) row.scrollLeft += 16
                  // Layout offsets stay fixed while the tabs slide past each other.
                  const items = Array.from(row.children) as HTMLElement[]
                  const last = items[items.length - 1]!
                  const left = item.offsetLeft
                  const dx = e.clientX - start.start + row.scrollLeft - start.scroll
                  const x = Math.max(items[0]!.offsetLeft - left, Math.min(dx, last.offsetLeft + last.offsetWidth - left - item.offsetWidth))
                  const step = item.offsetWidth + parseFloat(getComputedStyle(row).columnGap)
                  const edge = left + x + (x > 0 ? item.offsetWidth : 0)
                  let to = index
                  for (const [i, other] of items.entries()) {
                    const mid = other.offsetLeft + other.offsetWidth / 2
                    if (i < index && edge < mid) to = Math.min(to, i)
                    if (i > index && edge > mid) to = i
                  }
                  setSlide({ id: tab.id, x, to, step })
                }}
                onPointerUp={e => {
                  if (drag.current?.pointer !== e.pointerId) return
                  drag.current = null
                  if (slide) moveTab(tab.id, slide.to)
                  setSlide(undefined)
                }}
                onLostPointerCapture={e => {
                  if (drag.current?.pointer !== e.pointerId) return
                  drag.current = null
                  setSlide(undefined)
                }}
                data-tip={title} onClick={() => selectTab(tab.id)}>
                {title?.split('/').pop()}{tab.dirty && <span className="tab-edited" aria-label="Unsaved changes">•</span>}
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
