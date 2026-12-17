import { CheckIcon, ChevronRightIcon } from '@primer/octicons-react'
import { useEffect, useRef, useState } from 'react'
import { primerOf, useStore } from '../store'
import { launchOnBox } from '../sync'
import { folderName } from '../util'
import { AgentIcon } from './AgentIcon'
import { panelSize } from '../panel'
import { refreshAgents, type BoardAgent } from '../installedAgents'

const install = {
  'claude-code': 'https://code.claude.com/docs/en/quickstart',
  codex: 'https://developers.openai.com/codex/cli/',
  opencode: 'https://opencode.ai/docs/',
}

export function BoardAgents({ boxId, agents, close }: { boxId: string; agents: BoardAgent[]; close: () => void }) {
  const [at, setAt] = useState<{ left: number; top: number } | null>(null)
  const offline = useStore((s) => s.offline)
  const agentsIn = useStore((s) => s.agentsIn)
  const trigger = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const timer = useRef<number | undefined>(undefined)
  const cancelHide = () => window.clearTimeout(timer.current)
  useEffect(() => cancelHide, [])
  const { showToast, setAgentsIn } = useStore.getState()

  // Refresh setup errors on each open, including after a failed launch.
  useEffect(() => {
    if (!at) return
    let active = true
    void refreshAgents().catch(() => {
      if (!active) return
      setAt(null)
      showToast('Couldn’t check installed agents. Try again.', { tone: 'error' })
    })
    return () => { active = false }
  }, [at, showToast])

  const show = () => {
    cancelHide()
    if (at || offline) return
    const r = trigger.current!.closest('.folder-menu')!.getBoundingClientRect()
    const right = r.right + 4
    const left = right + 196 <= window.innerWidth - 8 ? right : r.left - 200
    setAt({
      left: Math.max(8, left),
      top: Math.max(8, Math.min(trigger.current!.getBoundingClientRect().top - 4, window.innerHeight - 254)),
    })
  }

  const open = async (agent: BoardAgent, alt: boolean) => {
    close()
    if (!agent.installed) {
      window.open(install[agent.id], '_blank', 'noopener,noreferrer')
      return
    }
    const inTerminal = (agentsIn === 'terminal') !== alt
    const box = primerOf(useStore.getState().nodes, boxId)
    if (!box) return
    try {
      const r = await launchOnBox(agent.id, boxId, inTerminal ? undefined : panelSize())
      // In the panel, the agent showing up says enough; say more only when something else happened.
      if (r.term && !r.connected && !r.linked) return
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
          {agents.map((agent) => (
            <button key={agent.id} role="menuitem" title={agent.problem} onClick={(e) => void open(agent, e.altKey)}>
              <span aria-hidden="true"><AgentIcon name={agent.name} tiny /></span>
              {agent.name}
              {!agent.installed && <small>Install ↗</small>}
              {agent.problem && <small className="agent-problem">Retry</small>}
            </button>
          ))}
          {agents.some((a) => a.installed) && <>
            <p className="menu-heading">Open in</p>
            {(['terminal', 'panel'] as const).map((where) => (
              <button key={where} role="menuitemradio" aria-checked={agentsIn === where} onClick={() => {
                setAgentsIn(where)
                close()
              }}>
                {where === 'terminal' ? 'Terminal' : 'Side panel'}
                {agentsIn === where && <CheckIcon size={14} className="menu-check" />}
              </button>
            ))}
            <p className="menu-note">⌥ Click for {agentsIn === 'terminal' ? 'Side panel' : 'Terminal'}.</p>
          </>}
        </div>
      )}
    </div>
  )
}
