// Which agents are running on the boards (server/running.ts), asked for every few seconds while
// the page is visible: for the "2 agents running" button and each board's header.
import { useEffect } from 'react'
import { create } from 'zustand'
import { api } from './sync'

export type Running = { session: string; box: string; title: string; agent: string; changed?: string[] }

type Activity = { running: Running[]; editors: Pick<Running, 'box' | 'agent'>[] }
const useRunningStore = create<Activity>(() => ({ running: [], editors: [] }))
export const useActiveEditors = () => useRunningStore(s => s.editors)
export const useRunning = () => useRunningStore(s => s.running)
export const useAnyRunning = () => useRunningStore(s => s.running.length > 0)

let checking = false
async function loadRunning() {
  if (checking || document.visibilityState !== 'visible') return
  checking = true
  try {
    const { running, editors = [] } = await api<Activity>('/running')
    useRunningStore.setState({ running, editors })
  } catch {
    // Keep the last status until the server responds again.
  } finally {
    checking = false
  }
}

/** The always-mounted running button owns the single poll for all boards. */
export function useRunningPoll() {
  useEffect(() => {
    void loadRunning()
    const timer = setInterval(loadRunning, 4000)
    window.addEventListener('focus', loadRunning)
    return () => {
      clearInterval(timer)
      window.removeEventListener('focus', loadRunning)
    }
  }, [])
}

/** What a running agent changed, for a tooltip: "changed a.ts, b.ts and 3 more". */
export const changedLine = (r: Running) => {
  const names = (r.changed ?? []).map((f) => f.split('/').pop()!)
  return names.length ? `changed ${names.slice(0, 4).join(', ')}${names.length > 4 ? ` and ${names.length - 4} more` : ''}` : ''
}
