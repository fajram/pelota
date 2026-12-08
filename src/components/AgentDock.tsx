import { useEffect, useRef, useState } from 'react'
import { primerOf, useStore } from '../store'
import { api, launchOnBox } from '../sync'
import { agentColor, folderName, initials } from '../util'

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
      showToast(
        r.linked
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
            title={a.installed ? `Drag ${a.name} onto a board to open it there` : `${a.name} isn't installed`}
            aria-label={a.name}
          >
            <span className="avatar" style={{ background: agentColor(a.name) }}>
              {initials(a.name)}
            </span>
            <span className="dock-name">{a.name}</span>
          </button>
        ))}
        <span className="dock-divider" aria-hidden />
        <button className="dock-agent dock-connect" onClick={() => setConnectOpen(true)} title="Connect agents">
          <span className="avatar dock-plus">+</span>
          <span className="dock-name">Connect</span>
        </button>
      </div>
      {drag && (
        <div className="agent-ghost" style={{ left: drag.x, top: drag.y }} aria-hidden>
          <span className="avatar" style={{ background: agentColor(drag.agent.name) }}>
            {initials(drag.agent.name)}
          </span>
          <span className="ghost-label">Open {drag.agent.name} here</span>
        </div>
      )}
    </>
  )
}
