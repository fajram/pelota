import { ChevronRightIcon } from '@primer/octicons-react'
import { useEffect, useRef, useState } from 'react'
import { primerOf, useStore } from '../store'
import { api, launchOnBox, openEditor } from '../sync'
import { folderName } from '../util'
import { useActiveEditors, useRunning } from '../running'
import { refreshAgents, useEditors, type BoardAgent, type Editor } from '../installedAgents'

const install = {
  'claude-code': 'https://code.claude.com/docs/en/quickstart',
  codex: 'https://developers.openai.com/codex/cli/',
  opencode: 'https://opencode.ai/docs/',
}

export function BoardAgents({ boxId, agents, close }: { boxId: string; agents: BoardAgent[]; close: () => void }) {
  const [at, setAt] = useState<{ left: number; top: number } | null>(null)
  const editors = useEditors()
  const running = useRunning()
  const recent = useActiveEditors()
  const offline = useStore((s) => s.offline)
  const trigger = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const timer = useRef<number | undefined>(undefined)
  const cancelHide = () => window.clearTimeout(timer.current)
  useEffect(() => cancelHide, [])
  const { showToast } = useStore.getState()

  // Refresh setup errors on each open, including after a failed launch.
  useEffect(() => {
    if (!at) return
    let active = true
    void refreshAgents(boxId).catch(() => {
      if (!active) return
      setAt(null)
      showToast('Couldn’t check installed agents. Try again.', { tone: 'error' })
    })
    return () => { active = false }
  }, [at, boxId, showToast])

  const show = () => {
    cancelHide()
    if (at || offline) return
    const r = trigger.current!.closest('.folder-menu')!.getBoundingClientRect()
    const right = r.right + 4
    const left = right + 218 <= window.innerWidth - 8 ? right : r.left - 222
    setAt({
      left: Math.max(8, left),
      top: Math.max(8, Math.min(trigger.current!.getBoundingClientRect().top - 4, window.innerHeight - 120 - 36 * editors.length)),
    })
  }

  const connect = async ({ name: editor, label, status }: Editor) => {
    close()
    if (status === 'missing') {
      window.open(editor === 'Cursor' ? 'https://cursor.com/download' : 'https://code.visualstudio.com/download', '_blank', 'noopener,noreferrer')
      return
    }
    try {
      if (status === 'configured') {
        await openEditor({ box: boxId, editor })
        void refreshAgents(boxId).catch(() => {})
        return
      }
      await api('/editor/mcp', { editor })
      showToast(`Finish adding Pelota in ${label}.`)
    } catch (e) {
      showToast(e instanceof Error ? e.message : `Couldn't open ${label}`, { tone: 'error' })
    }
  }

  const open = async (agent: BoardAgent, resume: boolean) => {
    close()
    if (resume) {
      try {
        await api('/running/show', { box: boxId, agent: agent.name })
      } catch (e) {
        showToast(e instanceof Error ? e.message : 'Couldn’t show the Terminal session.', { tone: 'error' })
      }
      return
    }
    if (!agent.installed) {
      window.open(install[agent.id], '_blank', 'noopener,noreferrer')
      return
    }
    const box = primerOf(useStore.getState().nodes, boxId)
    if (!box) return
    try {
      const r = await launchOnBox(agent.id, boxId)
      void refreshAgents().catch(() => {})
      showToast(
        r.connected
          ? `Connected ${agent.name} to Pelota${agent.id === 'codex' ? '. It asks once to trust Pelota’s hooks, which load the board and keep it current' : ''}. Opening it on “${box.data.title || 'Untitled'}”`
          : r.linked
          ? `Opening ${agent.name} in a new folder, ~/Pelota/${folderName(r.folder)}`
          : `Opening ${agent.name} on “${box.data.title || 'Untitled'}”`,
      )
    } catch (e) {
      showToast(e instanceof Error ? e.message : `Couldn't open ${agent.name}`, { tone: 'error' })
    }
  }

  return (
    <div
      onPointerEnter={(e) => { if (e.pointerType === 'mouse') show() }}
      onPointerLeave={() => {
        // Allow a diagonal movement across the gap into the submenu.
        timer.current = window.setTimeout(() => setAt(null), 240)
      }}
      onKeyDown={(e) => {
        if (e.key === 'ArrowLeft' && at) {
          e.stopPropagation()
          setAt(null)
          trigger.current?.focus()
        }
      }}
    >
      <button className="board-agents" ref={trigger} role="menuitem" disabled={offline} aria-haspopup="menu" aria-expanded={!!at}
        onClick={show}
        onKeyDown={(e) => {
          if (e.key === 'ArrowRight' || e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            e.stopPropagation()
            show()
            requestAnimationFrame(() => menu.current?.querySelector('button')?.focus())
          }
        }}>
        Agents <ChevronRightIcon size={12} />
      </button>
      {at && !offline && (
        <div ref={menu} className="menu agent-menu" role="menu" aria-label="Agents" style={at}>
          {agents.map((agent) => {
            const active = running.some(r => r.box === boxId && r.agent === agent.name)
            const tip = active ? 'Show in Terminal · ⌥ Click for new session'
              : agent.problem || (agent.configured ? 'MCP configured · Open in Terminal' : undefined)
            return (
              <button key={agent.id} role="menuitem" data-tip={tip} onClick={e => void open(agent, active && !e.altKey)}>
                {agent.name}
                {active ? <small className="agent-active">Active</small>
                  : agent.problem ? <small className="agent-problem">Retry</small>
                  : <small>{agent.installed ? 'Open' : 'Install ↗'}</small>}
              </button>
            )
          })}
          {editors.map((editor) => {
            const configured = editor.status === 'configured'
            const access = configured && editor.access?.id === boxId ? editor.access.status : undefined
            const blocked = access === 'denied' || access === 'documents'
            const active = !blocked && recent.some(r => r.box === boxId && r.agent === editor.name)
            const tip = active ? 'Accessed this board via MCP in the last 30 seconds' : blocked
              ? access === 'documents'
                ? `Check Documents Folder access for ${editor.label} in System Settings → Privacy & Security → Files & Folders. Reopen the project and ask again.`
                : `Check ${editor.label}’s access to the project folder, then reopen it and ask again.`
              : access === 'verified' ? 'Accessed this board via MCP in the last 24 hours'
              : configured ? 'Open the project and ask the agent to read this board'
              : editor.status === 'available' ? 'Connect via MCP' : undefined
            return (
              <button key={editor.name} role="menuitem" className={editor.status === 'missing' ? 'is-missing' : undefined}
                data-tip={tip}
                onClick={() => void connect(editor)}>
                {editor.label}
                {active ? <small className="agent-active">Active</small>
                  : <small className={blocked ? 'agent-problem' : undefined}>{blocked ? 'Retry' : configured ? 'Open editor' : editor.status === 'missing' ? 'Install ↗' : 'Connect'}</small>}
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}
