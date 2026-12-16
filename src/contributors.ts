import { useEffect } from 'react'
import { create } from 'zustand'
import { creditRevision, type GitCredit } from './model'
import { shortAgent } from './util'
import { api } from './sync'
import { useStore } from './store'

const useCredits = create<Record<string, GitCredit>>(() => ({}))

export function contributorLabel(credit?: GitCredit, agent?: string) {
  if (!agent) return credit?.name ?? 'You'
  return (credit ? credit.name.split(' ')[0] + ' · ' : '') + shortAgent(agent)
}

// Keep Git metadata out of undo, sync, agent signatures and change markers.
export function useContributor(id: string, edited?: string) {
  return useCredits(s => edited && s[id]?.edited === edited ? s[id] : undefined)
}

export function useContributors(canvas: string) {
  const revision = useStore(s => s.nodes.map(n => {
    const edited = creditRevision(n)
    return edited ? n.id + edited : ''
  }).join(''))
  useEffect(() => {
    if (!canvas || !revision) return
    let current = 0
    const refresh = () => {
      const token = ++current
      void api<Record<string, GitCredit>>('/contributors?canvas=' + encodeURIComponent(canvas)).then(
        data => { if (token === current) useCredits.setState(data, true) },
        () => { if (token === current) useCredits.setState({}, true) },
      )
    }
    const timer = setTimeout(refresh, 200)
    window.addEventListener('focus', refresh)
    return () => {
      current++
      clearTimeout(timer)
      window.removeEventListener('focus', refresh)
    }
  }, [canvas, revision])
}
