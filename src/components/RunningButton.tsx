import { useRef, useState } from 'react'
import { changedLine, useRunning, useRunningPoll, type Running } from '../running'
import { useStore } from '../store'
import { api } from '../sync'
import { useCanvasMenu } from './canvasMove'

export function RunningButton() {
  useRunningPoll()
  const running = useRunning()
  const multiple = running.length > 1
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const menu = useCanvasMenu(() => setOpen(false), { open, trigger })
  if (open && !multiple) setOpen(false)

  const label = !running.length ? 'No agents running' : multiple ? `${running.length} agents running` : '1 agent running'
  const where = running.map(r => {
    const changed = changedLine(r)
    return `${r.agent} on ${r.title} (Terminal)${changed ? ': ' + changed : ''}`
  }).join('\n')
  const show = async ({ box, agent, session }: Running) => {
    setOpen(false)
    try {
      await api('/running/show', { box, agent, session })
    } catch (e) {
      useStore.getState().showToast(e instanceof Error ? e.message : 'Couldn’t show the Terminal session.', { tone: 'error' })
    }
  }

  return (
    <div className="running-control" onBlur={e => {
      if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setOpen(false)
    }} onKeyDown={e => {
      if (open && e.key === 'Escape') {
        e.stopPropagation()
        setOpen(false)
        trigger.current?.focus()
      }
    }}>
      <button ref={trigger} className="running-agents" disabled={!running.length}
        aria-label={where ? `${label}: ${where.replaceAll('\n', ', ')}` : label}
        aria-expanded={multiple ? open : undefined}
        onClick={() => multiple ? setOpen(!open) : void show(running[0]!)}>
        {!open && <span className="tip" role="tooltip">{label}{where && '\n' + where}</span>}
      </button>
      {open && <div ref={menu} className="menu running-menu" role="group" aria-label={label}>
        {running.map((r, i) => {
          const same = (other: Running) => other.box === r.box && other.agent === r.agent
          const number = running.filter(same).length > 1 ? ' ' + running.slice(0, i + 1).filter(same).length : ''
          return <button key={r.session} onClick={() => void show(r)}>
            {r.agent}{number}<span>{r.title}</span>
          </button>
        })}
      </div>}
    </div>
  )
}
