import { XIcon } from '@primer/octicons-react'
import { useEffect, useState } from 'react'
import { useStore } from '../store'
import { AgentIcon } from './AgentIcon'

const INSTALL: Record<string, string> = {
  'claude-code': 'curl -fsSL https://claude.ai/install.sh | bash',
  codex: 'npm install -g @openai/codex',
}

type Agent = { id: string; name: string; status: 'connected' | 'ready' | 'missing'; note: string }

async function api<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method: body ? 'POST' : 'GET',
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  })
  const data = (await res.json().catch(() => ({}))) as T & { error?: string }
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`)
  return data
}

/** Claude Code and Codex, each with Connect / Disconnect (or how to install it). */
export function AgentList({ lede = true }: { lede?: boolean }) {
  const [agents, setAgents] = useState<Agent[] | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    let live = true
    api<{ agents: Agent[] }>('/agents').then(
      (r) => live && setAgents(r.agents),
      (e: Error) => live && setError(e.message),
    )
    return () => {
      live = false
    }
  }, [])

  const connect = async (id: string, off = false) => {
    setBusy(id)
    setError('')
    try {
      setAgents((await api<{ agents: Agent[] }>('/agents/connect', { id, off })).agents)
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't connect.")
    } finally {
      setBusy(null)
    }
  }

  return (
    <>
      {lede && <p className="connect-lede">Connected agents load your boards and keep them up to date, so either one picks up where the other stopped.</p>}
      {!agents && !error && <p className="connect-lede">Looking for agents…</p>}
      <ul className="agents">
        {(agents ?? []).map((a) => (
          <li key={a.id} className={`agent-row is-${a.status}`}>
            <AgentIcon name={a.name} />
            <span className="agent-text">
              <strong>{a.name}</strong>
              <small>{a.status === 'missing' ? <>Not installed: <code>{INSTALL[a.id]}</code></> : a.note}</small>
            </span>
            {a.status === 'connected' && (
              <span className="connected-wrap">
                <span className="connected">Connected</span>
                <button className="link subtle" disabled={!!busy} onClick={() => connect(a.id, true)}>
                  {busy === a.id ? 'Removing…' : 'Disconnect'}
                </button>
              </span>
            )}
            {a.status === 'ready' && (
              <button className="button primary" disabled={!!busy} onClick={() => connect(a.id)}>
                {busy === a.id ? 'Connecting…' : 'Connect'}
              </button>
            )}
          </li>
        ))}
      </ul>
      {error && <p className="connect-error">{error}</p>}
    </>
  )
}

/** Connect Claude Code and Codex in one click (and disconnect). */
export function ConnectPanel() {
  const open = useStore((s) => s.connectOpen)
  const { setConnectOpen } = useStore.getState()

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setConnectOpen(false)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, setConnectOpen])

  if (!open) return null
  return (
    <div className="modal-backdrop" onPointerDown={(e) => e.target === e.currentTarget && setConnectOpen(false)}>
      <div className="modal connect" role="dialog" aria-label="Connect agents">
        <div className="modal-bar">
          <h2>Connect agents</h2>
          <button className="icon-button" onClick={() => setConnectOpen(false)} aria-label="Close">
            <XIcon size={16} />
          </button>
        </div>
        <div className="modal-body">
          <AgentList />
        </div>
      </div>
    </div>
  )
}
