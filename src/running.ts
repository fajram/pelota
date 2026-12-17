// Which agents are running on the boards (server/running.ts), asked for every few seconds while
// the page is visible: for the "2 agents running" button and each board's header.
import { useEffect } from 'react'
import { create } from 'zustand'
import { api } from './sync'

export type Running = { box: string; title: string; agent: string; changed?: string[] }

type Activity = { running: Running[]; editors: Pick<Running, 'box' | 'agent'>[] }
const useRunningStore = create<Activity>(() => ({ running: [], editors: [] }))
export const useActiveEditors = () => useRunningStore(s => s.editors)
let users = 0
let timer: ReturnType<typeof setInterval> | undefined

const loadRunning = () => {
  if (document.visibilityState === 'visible') void api<Activity>('/running').then((r) => useRunningStore.setState({ running: r.running, editors: r.editors ?? [] }), () => {})
}

/** The agents running now. Every user shares one poll. */
export function useRunning(): Running[] {
  useEffect(() => {
    if (users++ === 0) {
      loadRunning()
      timer = setInterval(loadRunning, 4000)
      window.addEventListener('focus', loadRunning)
    }
    return () => {
      if (--users === 0) {
        clearInterval(timer)
        window.removeEventListener('focus', loadRunning)
      }
    }
  }, [])
  return useRunningStore((s) => s.running)
}

/** What a running agent changed, for a tooltip: "changed a.ts, b.ts and 3 more". */
export const changedLine = (r: Running) => {
  const names = (r.changed ?? []).map((f) => f.split('/').pop()!)
  return names.length ? `changed ${names.slice(0, 4).join(', ')}${names.length > 4 ? ` and ${names.length - 4} more` : ''}` : ''
}
