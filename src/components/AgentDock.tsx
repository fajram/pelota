import { CheckIcon } from '@primer/octicons-react'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { primerOf, useStore } from '../store'
import { api, launchOnBox } from '../sync'
import { folderName } from '../util'
import { AgentIcon } from './AgentIcon'
import { panelSize } from '../panel'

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
 * Claude Code and Codex, to the right of the toolbar. Drag one onto a box to open it in the panel
 * beside the canvas (⌥: in a Terminal window), in the box's folder, with the box loaded. Clicking an agent opens it on the selected box; with
 * none selected, it shows the same tooltip as hovering.
 */
export function AgentDock() {
  const offline = useStore((s) => s.offline)
  const [agents, setAgents] = useState<DockAgent[]>([])
  const [drag, setDrag] = useState<{ agent: DockAgent; x: number; y: number; alt: boolean } | null>(null)
  const agentsIn = useStore((s) => s.agentsIn)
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

  /** Open an agent on a board: in the panel beside the canvas, or (⌥ held) in a Terminal window. */
  const open = async (agent: DockAgent, boxId: string, alt = false) => {
    const inTerminal = (useStore.getState().agentsIn === 'terminal') !== alt
    if (!agent.installed) {
      showToast(`${agent.name} isn't installed. In Terminal: ${INSTALL[agent.id]}`, { tone: 'error' })
      return
    }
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
      setDrag({ agent, x: ev.clientX, y: ev.clientY, alt: ev.altKey })
      setDropTarget(boxAtPoint(ev.clientX, ev.clientY))
    }
    // ⌥ pressed or let go without moving: the label says where it will open.
    const onKey = (ev: KeyboardEvent) => ev.key === 'Alt' && setDrag((d) => d && { ...d, alt: ev.type === 'keydown' })
    window.addEventListener('keydown', onKey)
    window.addEventListener('keyup', onKey)
    const onUp = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('keyup', onKey)
      setDrag(null)
      setDropTarget(null)
      if (moved.current) {
        const box = boxAtPoint(ev.clientX, ev.clientY)
        if (box) void open(agent, box, ev.altKey)
        return
      }
      // A click: use the selected box, if there is one.
      const selected = useStore.getState().nodes.find((n) => n.selected && n.type === 'primer')
      if (selected) void open(agent, selected.id, ev.altKey)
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
        <DockMenu />
      </div>
      {/* The topbar is translated, which would offset a fixed ghost inside it. */}
      {drag &&
        createPortal(
          <div className="agent-ghost" style={{ left: drag.x, top: drag.y }} aria-hidden>
            <AgentIcon name={drag.agent.name} />
            {(() => {
              const terminal = (agentsIn === 'terminal') !== drag.alt
              return (
                <span className="ghost-label">
                  {terminal ? `Open ${drag.agent.name} in Terminal` : `Open ${drag.agent.name} here`}
                  <small>{drag.alt ? `Let go of ⌥ to open it ${agentsIn === 'terminal' ? 'in Terminal' : 'here'}` : `⌥ to open it ${terminal ? 'here' : 'in Terminal'}`}</small>
                </span>
              )
            })()}
          </div>,
          document.body,
        )}
    </>
  )
}

/** ⋯ after the agents: where they open when dropped (the side panel or Terminal), remembered. */
function DockMenu() {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const agentsIn = useStore((s) => s.agentsIn)
  const setAgentsIn = useStore((s) => s.setAgentsIn)
  useEffect(() => {
    if (!open) return
    const close = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && setOpen(false)
    window.addEventListener('pointerdown', close)
    return () => window.removeEventListener('pointerdown', close)
  }, [open])
  const choose = (where: 'panel' | 'terminal') => {
    setAgentsIn(where)
    setOpen(false)
  }
  return (
    <div className="dock-more-wrap" ref={ref}>
      <button className="dock-more" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-label="Agent settings">
        {/* Octicons' kebab, with its dots a touch closer (4.75px apart, not 5) */}
        <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden>
          <circle cx="3.25" cy="8" r="1.5" />
          <circle cx="8" cy="8" r="1.5" />
          <circle cx="12.75" cy="8" r="1.5" />
        </svg>
        {!open && <span className="tip" role="tooltip">Agent settings</span>}
      </button>
      {open && (
        <div className="menu dock-menu" role="menu">
          <p className="menu-heading">Open agents in</p>
          {(
            [
              ['panel', 'Side panel'],
              ['terminal', 'Terminal'],
            ] as const
          ).map(([where, label]) => (
            <button key={where} role="menuitemradio" aria-checked={agentsIn === where} onClick={() => choose(where)}>
              {label}
              {agentsIn === where && <CheckIcon size={14} className="menu-check" />}
            </button>
          ))}
          <p className="menu-note">Hold ⌥ while dropping for the other.</p>
        </div>
      )}
    </div>
  )
}
