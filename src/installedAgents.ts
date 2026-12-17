import { useEffect } from 'react'
import { create } from 'zustand'
import { api } from './sync'
import { useStore } from './store'

export type BoardAgent = { id: 'claude-code' | 'codex' | 'opencode'; installed: boolean; name: string; problem?: string }

export const useBoardAgents = create<BoardAgent[]>(() => [])

// All boards share the server's PATH. Recheck on return from installing a CLI in Terminal.
let latest = 0
export async function refreshAgents() {
  const request = ++latest
  const { agents } = await api<{ agents: BoardAgent[] }>('/dock')
  if (request === latest) useBoardAgents.setState(agents, true)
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
