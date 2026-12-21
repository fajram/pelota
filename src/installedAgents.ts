import { useEffect } from 'react'
import { create } from 'zustand'
import { api } from './sync'
import { useStore } from './store'

export type BoardAgent = { id: 'claude-code' | 'codex' | 'opencode'; installed: boolean; configured?: boolean; name: string; problem?: string }

export type Editor = { name: 'VS Code' | 'Cursor'; label: string; preferred?: boolean; access?: { id: string; status: 'verified' | 'denied' | 'documents' }; status: 'missing' | 'available' | 'configured' }
export const useEditors = create<Editor[]>(() => [])
export const useBoardAgents = create<BoardAgent[]>(() => [])

// All boards share the server's PATH. Recheck on return from installing a CLI in Terminal.
let latest = 0
export async function refreshAgents(box = useEditors.getState().find(e => e.access)?.access?.id ?? '') {
  const request = ++latest
  const { agents, editors = [] } = await api<{ agents: BoardAgent[]; editors?: Editor[] }>(box ? '/dock?box=' + encodeURIComponent(box) : '/dock')
  if (request !== latest) return
  useEditors.setState(editors, true)
  useBoardAgents.setState(agents, true)
}

export function useAgentDiscovery() {
  const offline = useStore((s) => s.offline)
  useEffect(() => {
    if (offline) return
    const refresh = () => void refreshAgents().catch(() => {})
    refresh()
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [offline])
}
