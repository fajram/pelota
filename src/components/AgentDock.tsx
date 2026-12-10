import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { primerOf, useStore } from '../store'
import { api, launchOnBox } from '../sync'
import { folderName } from '../util'
import { AgentIcon } from './AgentIcon'

type DockAgent = { id: 'claude-code' | 'codex'; name: string; installed: boolean; problem?: string }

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
 * Claude Code and Codex, to the right of the toolbar. Drag one onto a box to open it in Terminal
 * in the box's folder, with the box loaded. Clicking an agent opens it on the selected box; with
 * none selected, it shows the same tooltip as hovering.
 */
export function AgentDock() {
  const offline = useStore((s) => s.offline)
  const [agents, setAgents] = useState<DockAgent[]>([])
  const [drag, setDrag] = useState<{ agent: DockAgent; x: number; y: number } | null>(null)
  const moved = useRef(false)
  const [tipFor, setTipFor] = useState<string | null>(null)
  const tipTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const showTip = (id: string) => {
    setTipFor(id)
    clearTimeout(tipTimer.current)
    tipTimer.current = setTimeout(() => setTipFor(null), 1800)
  }
  const { setDropTarget, showToast } = useStore.getState()

  // Load the agents, and again when the window comes back: one may have been installed meanwhile.
  useEffect(() => {
    const load = () => api<{ agents: DockAgent[] }>('/dock').then((r) => setAgents(r.agents), () => setAgents([]))
    void load()
    window.addEventListener('focus', load)
    return () => window.removeEventListener('focus', load)
  }, [])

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
        r.connected
          ? `Connected ${agent.name} to Pelota${agent.id === 'codex' ? '. It asks once to trust Pelota’s hooks, which load the board and keep it current' : ''}. Opening it on “${box.data.title || 'Untitled'}”`
          : r.linked
          ? `Opening ${agent.name} in a new folder, ~/Pelota/${folderName(r.folder)}`
          : `Opening ${agent.name} on “${box.data.title || 'Untitled'}”`,
      )
    } catch (e) {
      showToast(e instanceof Error ? e.message : `Couldn't open ${agent.name}`, { tone: 'error' })
    } finally {
      // A problem setting it up shows on its icon (and goes once a launch works).
      void api<{ agents: DockAgent[] }>('/dock').then((r) => setAgents(r.agents), () => {})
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
      else showTip(agent.id)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  return (
    <>
      <div className={`dock${offline ? ' is-offline' : ''}`} role="toolbar" aria-label="Agents" aria-disabled={offline || undefined}>
        {agents.map((a) => (
          <button
            key={a.id}
            className={`dock-agent${drag?.agent.id === a.id ? ' is-dragging' : ''}${a.installed ? '' : ' is-missing'}${a.problem ? ' has-problem' : ''}${tipFor === a.id ? ' show-tip' : ''}`}
            onPointerDown={onPointerDown(a)}
            aria-label={a.name}
          >
            <AgentIcon name={a.name} />
            <span className="tip" role="tooltip">
              {!a.installed ? `${a.name} isn't installed` : a.problem ?? `Drag onto a board to open ${a.name} there`}
            </span>
          </button>
        ))}
      </div>
      {/* The topbar is translated, which would offset a fixed ghost inside it. */}
      {drag &&
        createPortal(
          <div className="agent-ghost" style={{ left: drag.x, top: drag.y }} aria-hidden>
            <AgentIcon name={drag.agent.name} />
            <span className="ghost-label">Open {drag.agent.name} here</span>
          </div>,
          document.body,
        )}
    </>
  )
}
