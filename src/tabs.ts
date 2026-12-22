import { create } from 'zustand'
import type { AppNode } from './types'

type Target = { file: string } | { path: string; box: string }
export type Tab = Target & {
  id: string
  source?: boolean
  search?: string
  visited?: boolean
  dirty?: boolean
  saving?: boolean
}
type Panel = { canvas: string; tabs: Tab[]; active?: string; collapsed?: boolean }
export const useTabs = create<Panel>(() => ({ canvas: '', tabs: [] }))
const storageKey = (canvas: string) => 'pelota.tabs.' + canvas
const key = (t: Target) => 'file' in t ? 'file:' + t.file : JSON.stringify([t.box, t.path])
const target = (t: Target): Target => 'file' in t ? { file: t.file } :
  { path: t.path, box: t.box }

// Persist references only. Each restored editor reads its file when first selected.
useTabs.subscribe(({ canvas, tabs, active, collapsed }) => {
  if (!canvas) return
  try {
    localStorage.setItem(storageKey(canvas), JSON.stringify({
      active, collapsed, tabs: tabs.map(target),
    }))
  } catch { /* Storage is optional. */ }
})

export function restoreTabs(canvas: string, nodes: AppNode[]) {
  let tabs: Tab[] = []
  let active: string | undefined
  let collapsed = false
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey(canvas)) ?? '{}')
    const ids = new Set(nodes.map(n => n.id))
    tabs = (saved.tabs ?? []).filter((t: Target) => ids.has('file' in t ? t.file : t.box))
      .map((t: Tab) => ({ ...target(t), id: key(t) }))
    collapsed = tabs.length > 0 && saved.collapsed === true
    active = tabs.find(t => t.id === saved.active)?.id ?? tabs[0]?.id
  } catch { /* Ignore unreadable or unavailable storage. */ }
  useTabs.setState({ canvas, active, collapsed, tabs: tabs.map(t => ({ ...t, visited: !collapsed && t.id === active })) })
}

export function openTab(item: Target, source = false, search?: string) {
  const id = key(item)
  const { tabs } = useTabs.getState()
  const existing = tabs.find(t => t.id === id)
  const next = existing
    ? tabs.map(t => t === existing ? { ...t, visited: true, source, search } : t)
    : [...tabs, { ...item, id, source, search, visited: true }]
  useTabs.setState({ collapsed: false, active: id, tabs: next })
}

export function updateTab(id: string, change: Partial<Pick<Tab, 'dirty' | 'saving' | 'source' | 'search'>>) {
  const { tabs } = useTabs.getState()
  const tab = tabs.find(t => t.id === id)
  if (!tab || Object.entries(change).every(([k, v]) => tab[k as keyof typeof change] === v)) return
  useTabs.setState({ tabs: tabs.map(t => t === tab ? { ...t, ...change } : t) })
}

export function moveTab(id: string, to: number) {
  const { tabs } = useTabs.getState()
  const from = tabs.findIndex(t => t.id === id)
  if (from < 0 || from === to || to < 0 || to >= tabs.length) return
  const next = tabs.slice()
  next.splice(from, 1)
  next.splice(to, 0, tabs[from]!)
  useTabs.setState({ tabs: next })
}

export function selectTab(id: string) {
  useTabs.setState(s => ({ collapsed: false, active: id, tabs: s.tabs.map(t => t.id === id ? { ...t, visited: true } : t) }))
}

export const hasDraft = () => useTabs.getState().tabs.some(t => t.dirty || t.saving)
export const autosaves = new Map<string, () => Promise<boolean>>()
export async function saveDocuments() {
  return (await Promise.all([...autosaves.values()].map(save => save()))).every(Boolean)
}

export async function closeTab(id: string) {
  const tab = useTabs.getState().tabs.find(t => t.id === id)
  if (!tab || tab.saving) return
  if ('path' in tab && tab.dirty && !window.confirm('Discard unsaved changes to ' + tab.path + '?')) return
  const save = autosaves.get(id)
  if (save && !await save()) return
  const { tabs, active } = useTabs.getState()
  const index = tabs.findIndex(t => t.id === id)
  if (index < 0 || (save && autosaves.get(id) !== save)) return
  const remaining = tabs.filter(t => t.id !== id)
  const next = active === id ? (remaining[index] ?? remaining[index - 1])?.id : active
  useTabs.setState({ active: next, tabs: remaining.map(t => t.id === next ? { ...t, visited: true } : t),
    ...(!remaining.length && { collapsed: false }) })
}
