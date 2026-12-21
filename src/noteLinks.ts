import { useEffect } from 'react'
import { create } from 'zustand'
import { useShallow } from 'zustand/react/shallow'
import { postItRefs } from './noteRefs'
import { api } from './sync'
import { useStore } from './store'

export type Target = { file: string; card?: string; label?: string }
const resolved = create<Record<string, Map<string, Target>>>(() => ({}))

// One batch per board, never one request per link or per keystroke.
export function useBoardLinks(box: string, folder?: string) {
  const notes = useStore(useShallow(s => s.nodes.flatMap(n =>
    n.parentId !== box ? [] : n.type === 'idea' && s.editingId !== n.id ? [n.data.text] : [])))
  useEffect(() => () => { resolved.setState({ [box]: undefined }) }, [box, folder])
  useEffect(() => {
    const files = [...new Set(notes.flatMap(text => postItRefs(text).flatMap(r => r.file ? [r.file] : [])))]
    if (!folder || !files.length) return
    let active = true
    const timer = setTimeout(async () => {
      const targets = await api<Target[]>('/links', { box, files }).catch(() => [])
      if (active) resolved.setState({ [box]: new Map(targets.map(t => [t.file, t])) })
    }, 100)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [box, folder, notes])
}

export function useNoteTargets(box?: string) {
  return resolved(s => box ? s[box] : undefined)
}
