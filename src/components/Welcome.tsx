import { useState } from 'react'
import { useReactFlow } from '@xyflow/react'
import { useStore } from '../store'
import { startProject } from '../sync'
import { keepInHome } from '../util'
import { AgentList } from './ConnectPanel'

const WELCOMED_KEY = 'primer-welcomed'

/**
 * The first run, on an empty install: connect the agents, then pick the project to make the first
 * board from. Afterwards the coach hints take over (drag an agent onto the board).
 */
export function Welcome() {
  const empty = useStore((s) => s.nodes.length === 0 && s.boards.length === 1)
  const [seen, setSeen] = useState(() => localStorage.getItem(WELCOMED_KEY) === '1')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const { fitView } = useReactFlow()
  if (!empty || seen) return null

  const done = () => {
    localStorage.setItem(WELCOMED_KEY, '1')
    setSeen(true)
  }
  const start = async (pick: boolean) => {
    setBusy(true)
    setError('')
    try {
      const started = await startProject(pick)
      if (!started) return // cancelled the picker
      if (!pick) keepInHome(started.box) // they chose ~/Primer: don't ask again
      done()
      const { setCoach, showToast } = useStore.getState()
      setCoach({ step: 'first' })
      if (started.imported) showToast(`Your ${started.imported} is the board's instructions`)
      setTimeout(() => void fitView({ padding: 0.5, maxZoom: 1, duration: 300 }), 80)
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't make the board.")
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="welcome" role="dialog" aria-label="Welcome to Primer">
      <div className="welcome-card">
        <h1>Welcome to Primer</h1>
        <p className="welcome-lede">One place for your project's context, shared by Claude Code and Codex. Either one picks up where the other stopped.</p>

        <section>
          <h2>
            <span className="step">1</span>Connect your agents
          </h2>
          <AgentList lede={false} />
        </section>

        <section>
          <h2>
            <span className="step">2</span>Pick the project you're working on
          </h2>
          <p className="welcome-note">
            The board lives in that folder: its AGENTS.md (or CLAUDE.md) plus a <code>primer/</code> folder for post-its and files. Commit it with your project.
          </p>
          <div className="welcome-actions">
            <button className="button primary" disabled={busy} onClick={() => void start(true)}>
              {busy ? 'Choosing…' : 'Choose project folder…'}
            </button>
            <button className="link subtle" disabled={busy} onClick={() => void start(false)}>
              Make a folder for me
            </button>
          </div>
          {error && <p className="connect-error">{error}</p>}
        </section>

        <footer className="welcome-foot">Everything stays on this Mac. No account needed.</footer>
      </div>
    </div>
  )
}
