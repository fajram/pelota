import { PlusIcon } from '@primer/octicons-react'
import { useEffect, useRef, useState } from 'react'
import { primerOf, useStore } from '../store'
import { api, launchOnBox } from '../sync'
import { folderName } from '../util'
import { AgentIcon } from './AgentIcon'

type DockAgent = { id: 'claude-code' | 'codex'; name: string; installed: boolean }

const INSTALL: Record<DockAgent['id'], string> = {
  'claude-code': 'curl -fsSL https://claude.ai/install.sh | bash',
  codex: 'npm install -g @openai/codex',
}

/** The box under a screen point, from the DOM (React Flow puts data-id on each node). */
function boxAtPoint(x: number, y: number): string | null {
  for (const el of document.elementsFromPoint(x, y)) {
    const node = (el as HTMLElement).closest?.('.react-flow__node-primer')
    if (node) return node.getAttribute('data-id')
  }
  return null
}

/**
 * Claude Code and Codex. Drag one onto a box to open it in Terminal in the box's folder, with
 * the box loaded. Clicking an agent opens it on the selected box.
 */
export function AgentDock() {
  const [agents, setAgents] = useState<DockAgent[]>([])
  const [drag, setDrag] = useState<{ agent: DockAgent; x: number; y: number } | null>(null)
  const moved = useRef(false)
  const { setDropTarget, showToast, setConnectOpen } = useStore.getState()

  // Reload when Connect closes: an agent may have been installed meanwhile.
  const connectOpen = useStore((s) => s.connectOpen)
  useEffect(() => {
    if (connectOpen) return
    api<{ agents: DockAgent[] }>('/dock').then((r) => setAgents(r.agents), () => setAgents([]))
  }, [connectOpen])

  const open = async (agent: DockAgent, boxId: string) => {
    if (!agent.installed) {
      showToast(`${agent.name} isn't installed. In Terminal: ${INSTALL[agent.id]}`, { tone: 'error' })
      return
    }
    const box = primerOf(useStore.getState().nodes, boxId)
    if (!box) return
    try {
      const r = await launchOnBox(agent.id, boxId)
      // First-run hints: after one agent, suggest the other; after both, done.
      const { coach, setCoach } = useStore.getState()
      if (coach?.step === 'first') setCoach({ step: 'second', first: agent.name })
      else if (coach?.step === 'second' && agent.name !== coach.first) setCoach(null)
      showToast(
        r.connected
          ? `Connected ${agent.name} to Primer. Opening it on “${box.data.title || 'Untitled'}”`
          : r.linked
          ? `Opening ${agent.name} in a new folder, ~/Primer/${folderName(r.folder)}`
          : `Opening ${agent.name} on “${box.data.title || 'Untitled'}”`,
      )
    } catch (e) {
      showToast(e instanceof Error ? e.message : `Couldn't open ${agent.name}`, { tone: 'error' })
    }
  }

  const onPointerDown = (agent: DockAgent) => (e: React.PointerEvent) => {
    e.preventDefault()
    moved.current = false
    const start = { x: e.clientX, y: e.clientY }
    const onMove = (ev: PointerEvent) => {
      if (!moved.current && Math.hypot(ev.clientX - start.x, ev.clientY - start.y) < 4) return
      moved.current = true
      setDrag({ agent, x: ev.clientX, y: ev.clientY })
      setDropTarget(boxAtPoint(ev.clientX, ev.clientY))
    }
    const onUp = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      setDrag(null)
      setDropTarget(null)
      if (moved.current) {
        const box = boxAtPoint(ev.clientX, ev.clientY)
        if (box) void open(agent, box)
        return
      }
      // A click: use the selected box, if there is one.
      const selected = useStore.getState().nodes.find((n) => n.selected && n.type === 'primer')
      if (selected) void open(agent, selected.id)
      else if (!agent.installed) void open(agent, '')
      else showToast(`Drag ${agent.name} onto a board`)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  return (
    <>
      <div className="dock" role="toolbar" aria-label="Agents">
        {agents.map((a) => (
          <button
            key={a.id}
            className={`dock-agent${drag?.agent.id === a.id ? ' is-dragging' : ''}${a.installed ? '' : ' is-missing'}`}
            onPointerDown={onPointerDown(a)}
            aria-label={a.name}
          >
            <AgentIcon name={a.name} />
            <span className="dock-name">{a.name}</span>
            <span className="tip" role="tooltip">
              {a.installed ? `Drag onto a board to open ${a.name} there` : `${a.name} isn't installed`}
            </span>
          </button>
        ))}
        <span className="dock-divider" aria-hidden />
        <button className="dock-agent dock-connect" onClick={() => setConnectOpen(true)} aria-label="Connect agents">
          <span className="avatar dock-plus"><PlusIcon size={16} /></span>
          <span className="dock-name">Connect</span>
          <span className="tip" role="tooltip">Connect agents</span>
        </button>
      </div>
      {drag && (
        <div className="agent-ghost" style={{ left: drag.x, top: drag.y }} aria-hidden>
          <AgentIcon name={drag.agent.name} />
          <span className="ghost-label">Open {drag.agent.name} here</span>
        </div>
      )}
    </>
  )
}
