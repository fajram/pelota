// The panel beside the canvas where agents dragged onto a board run: a tab per agent, each a real
// terminal (TermView). Hiding it keeps them running; closing a tab ends that agent.
import { ChevronRightIcon } from '@primer/octicons-react'
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useStore } from '../store'
import { clampW, width0, WIDTH_KEY } from '../panel'
import { changedLine, loadRunning, useRunning } from '../running'
import { api, closeTerm, loadTerms } from '../sync'

const TermView = lazy(() => import('./TermView'))

export function TerminalPanel() {
  const terms = useStore((s) => s.terms)
  const active = useStore((s) => s.activeTerm)
  // Each tab says its board's name as it is now (a board renamed since shows its new name); a
  // board on another canvas keeps the name it had when the agent opened.
  const titles = useStore(useShallow((s) => s.terms.map((t) => (s.nodes.find((n) => n.id === t.box && n.type === 'primer')?.data as { title?: string } | undefined)?.title || t.title)))
  const open = useStore((s) => s.panelOpen && s.terms.length > 0)
  const [width, setWidth] = useState(() => clampW(width0()))
  const dragging = useRef(false)

  useEffect(() => {
    void loadTerms().catch(() => {})
  }, [])

  useLayoutEffect(() => {
    const tab = terms.find((t) => t.id === active && !t.exited)
    const { lastTerm, ask } = useStore.getState()
    if (tab && lastTerm[tab.box] !== tab.id) useStore.setState({ lastTerm: { ...lastTerm, [tab.box]: tab.id } })
    if (ask && (!open || tab?.id !== ask.id)) useStore.setState({ ask: null })
  }, [active, terms, open])

  // The canvas makes room: the board, the top bar and the zoom move left of the panel.
  useEffect(() => {
    document.documentElement.style.setProperty('--panel-w', open ? `${width}px` : '0px')
  }, [open, width])

  const onResize = (e: React.PointerEvent) => {
    e.preventDefault()
    dragging.current = true
    const move = (ev: PointerEvent) => setWidth(clampW(window.innerWidth - ev.clientX))
    const up = () => {
      dragging.current = false
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      setWidth((w) => {
        localStorage.setItem(WIDTH_KEY, String(w))
        return w
      })
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  const exited = (id: string) => useStore.setState((s) => ({ terms: s.terms.map((t) => (t.id === id ? { ...t, exited: true } : t)) }))

  if (!open) return <RunningButton />
  return (
    <aside className="term-panel" style={{ width }} aria-label="Agents">
      <div className="term-resize" onPointerDown={onResize} aria-hidden />
      <header className="term-tabs" role="tablist">
        {terms.map((t, i) => (
          <div key={t.id} className={`term-tab${t.id === active ? ' is-active' : ''}${t.exited ? ' is-exited' : ''}`} role="tab" aria-selected={t.id === active} onClick={() => useStore.setState({ activeTerm: t.id })}>
            <span className="term-tab-name">{t.agent}</span>
            <span className="term-tab-board">{titles[i]}</span>
            <button className="term-tab-close" aria-label={`Close ${t.agent}`} title={t.exited ? 'Close' : `End ${t.agent} and close`} onClick={(e) => {
              e.stopPropagation()
              void closeTerm(t.id)
            }}>
              {/* a small ×, centred in its square */}
              <svg width="8" height="8" viewBox="0 0 8 8" aria-hidden>
                <path d="M1.5 1.5l5 5M6.5 1.5l-5 5" stroke="currentColor" strokeWidth="1" strokeLinecap="round" />
              </svg>
            </button>
          </div>
        ))}
        <button className="term-hide" aria-label="Hide the panel" title="Hide (agents keep running)" onClick={() => useStore.setState({ panelOpen: false })}>
          <ChevronRightIcon size={12} />
        </button>
      </header>
      <div className="term-body">
        <Suspense fallback={null}>
          {terms.map((t) => (
            <TermView key={t.id} id={t.id} active={t.id === active} codex={t.agent === 'Codex'} onExit={() => exited(t.id)} />
          ))}
        </Suspense>
      </div>
    </aside>
  )
}


/**
 * "2 agents running", top right, while the panel is hidden or agents open in Terminal: every Claude
 * Code and Codex working in a board's folder, wherever it runs. Pressing it shows them: the panel if
 * any run there, otherwise Terminal.
 */
function RunningButton() {
  const terms = useStore((s) => s.terms)
  const running = useRunning()
  // An agent opened or closed in the panel: ask again at once
  useEffect(() => loadRunning(), [terms])
  const inPanel = terms.some((t) => !t.exited)
  if (!running.length && !terms.length) return null
  const n = running.length
  const where = running.map((r) => `${r.agent} on ${r.title}${r.inPanel ? '' : ' (Terminal)'}${changedLine(r) ? `: ${changedLine(r)}` : ''}`).join('\n')
  return (
    <button
      className="panel-reopen"
      aria-label={where ? `${n} ${n === 1 ? 'agent' : 'agents'} running: ${where.replaceAll('\n', ', ')}` : undefined}
      onClick={() => (inPanel || !n ? useStore.setState({ panelOpen: true }) : void api('/running/show', {}).catch(() => {}))}
    >
      {n ? `${n} ${n === 1 ? 'agent' : 'agents'} running` : 'Agents'}
      {where && (
        <span className="tip" role="tooltip">
          {where}
        </span>
      )}
    </button>
  )
}
