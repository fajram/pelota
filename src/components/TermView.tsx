// One agent's terminal in the panel: xterm.js, fed by the server's stream (server/terminal.ts).
// Loaded only when a panel first opens, so the canvas stays light.
import '@fontsource-variable/geist-mono'
import '@xterm/xterm/css/xterm.css'
import { FitAddon } from '@xterm/addon-fit'
import { Terminal } from '@xterm/xterm'
import { useEffect, useRef } from 'react'
import { api } from '../sync'

const FONT = '"Geist Mono Variable", ui-monospace, Menlo, monospace'

/** The terminal's colours: dark in both modes, like a terminal app. */
const THEME = {
  background: '#18181b',
  foreground: '#e4e4e7',
  cursor: '#e4e4e7',
  cursorAccent: '#18181b',
  selectionBackground: '#3f3f46',
}

export default function TermView({ id, active, onExit }: { id: string; active: boolean; onExit: () => void }) {
  const host = useRef<HTMLDivElement>(null)
  const fitRef = useRef<(() => void) | null>(null)
  const termRef = useRef<Terminal | null>(null)
  const exitRef = useRef(onExit)
  useEffect(() => {
    exitRef.current = onExit
  })

  useEffect(() => {
    const term = new Terminal({ fontFamily: FONT, fontSize: 12.5, lineHeight: 1.2, theme: THEME, cursorBlink: true, allowProposedApi: false, scrollback: 5000, macOptionIsMeta: true })
    const fit = new FitAddon()
    term.loadAddon(fit)
    termRef.current = term
    let disposed = false
    // Keystrokes go to the server in order, a batch at a time.
    let pending = ''
    let sending: Promise<unknown> = Promise.resolve()
    const send = () => {
      if (!pending) return
      const data = pending
      pending = ''
      sending = sending.then(() => api('/term/input', { id, data }).catch(() => {}))
    }
    const input = term.onData((d) => {
      pending += d
      queueMicrotask(send)
    })
    let last = ''
    const resize = () => {
      if (disposed || !host.current?.offsetWidth) return
      fit.fit()
      const size = `${term.cols}x${term.rows}`
      if (size === last) return
      last = size
      void api('/term/resize', { id, cols: term.cols, rows: term.rows }).catch(() => {})
    }
    fitRef.current = resize
    const stream = new EventSource(`/api/term/stream?id=${encodeURIComponent(id)}`)
    stream.onmessage = (e) => {
      const ev = JSON.parse(e.data) as { data?: string; exited?: boolean }
      if (ev.data) term.write(ev.data)
      if (ev.exited) {
        term.write('\r\n\x1b[2m[The agent has finished. Close this tab, or drag it onto a board again.]\x1b[0m\r\n')
        stream.close()
        exitRef.current()
      }
    }
    const observer = new ResizeObserver(() => requestAnimationFrame(resize))
    void document.fonts.load(`12.5px ${FONT}`).finally(() => {
      if (disposed || !host.current) return
      term.open(host.current)
      resize()
      observer.observe(host.current)
      term.focus()
    })
    return () => {
      disposed = true
      observer.disconnect()
      stream.close()
      input.dispose()
      term.dispose()
    }
  }, [id])

  // Shown again: fit to the panel and take the keyboard.
  useEffect(() => {
    if (!active) return
    requestAnimationFrame(() => {
      fitRef.current?.()
      termRef.current?.focus()
    })
  }, [active])

  return <div ref={host} className="term-view nodrag nowheel" hidden={!active} />
}
