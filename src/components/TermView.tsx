// One agent's terminal in the panel: xterm.js, fed by the server's stream (server/terminal.ts).
// Loaded only when a panel first opens, so the canvas stays light.
import '@fontsource-variable/jetbrains-mono'
import '@xterm/xterm/css/xterm.css'
import { FitAddon } from '@xterm/addon-fit'
import { WebglAddon } from '@xterm/addon-webgl'
import { Terminal } from '@xterm/xterm'
import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import { selectionAgent } from '../ask'
import { useStore } from '../store'
import { api } from '../sync'

// JetBrains Mono (open source, shipped with the app, so everyone sees the same), at Terminal's size.
const FONT = '"JetBrains Mono Variable", ui-monospace, Menlo, monospace'

/** The terminal's colours, light or dark with the app. Light needs its own palette: the usual
 * yellow and white are unreadable on white. */
const DARK = {
  background: '#18181b',
  foreground: '#e4e4e7',
  cursor: '#e4e4e7',
  cursorAccent: '#18181b',
  selectionBackground: '#3f3f46',
  scrollbarSliderBackground: 'rgba(255, 255, 255, 0.14)',
  scrollbarSliderHoverBackground: 'rgba(255, 255, 255, 0.24)',
  scrollbarSliderActiveBackground: 'rgba(255, 255, 255, 0.3)',
}
const LIGHT = {
  background: '#ffffff',
  foreground: '#27272a',
  cursor: '#27272a',
  cursorAccent: '#ffffff',
  selectionBackground: '#d4d4d8',
  scrollbarSliderBackground: 'rgba(0, 0, 0, 0.14)',
  scrollbarSliderHoverBackground: 'rgba(0, 0, 0, 0.24)',
  scrollbarSliderActiveBackground: 'rgba(0, 0, 0, 0.3)',
  black: '#24292f',
  red: '#cf222e',
  green: '#116329',
  yellow: '#7d4e00',
  blue: '#0969da',
  magenta: '#8250df',
  cyan: '#1b7c83',
  white: '#6e7781',
  brightBlack: '#57606a',
  brightRed: '#a40e26',
  brightGreen: '#1a7f37',
  brightYellow: '#633c01',
  brightBlue: '#218bff',
  brightMagenta: '#a475f9',
  brightCyan: '#3192aa',
  brightWhite: '#8c959f',
}
const darkScheme = window.matchMedia('(prefers-color-scheme: dark)')

/** A 256-colour palette entry as RGB (the cube and the greys; the first 16 follow the theme: kept). */
function rgb256(n: number): [number, number, number] | null {
  if (n >= 232) return [8 + 10 * (n - 232), 8 + 10 * (n - 232), 8 + 10 * (n - 232)]
  if (n < 16) return null
  const c = (v: number) => (v ? 55 + 40 * v : 0)
  return [c(Math.floor((n - 16) / 36)), c(Math.floor((n - 16) / 6) % 6), c((n - 16) % 6)]
}

/**
 * The agents shade some text with a faint grey (Codex's message box, a highlighted line): the panel
 * leaves it on the plain background. Not for Codex, whose grey input box is part of how it looks. Coloured backgrounds stay: diffs' red and green, Claude
 * Code's mascot.
 */
function plainBackgrounds(data: string, dark: boolean): string {
  if (!data.includes('48')) return data
  const bg = dark ? 0x18 : 0xff
  const faint = ([r, g, b]: number[]) => Math.max(r, g, b) - Math.min(r, g, b) < 12 && Math.abs((r + g + b) / 3 - bg) < 48
  // oxlint-disable-next-line no-control-regex -- terminal escape sequences
  return data.replace(/\x1b\[([\d;]*)m/g, (all, params: string) => {
    const p = params.split(';')
    let changed = false
    for (let i = 0; i < p.length; i++) {
      // A foreground or underline colour's numbers aren't codes of their own: skip them.
      if (p[i] === '38' || p[i] === '58') i += p[i + 1] === '2' ? 4 : p[i + 1] === '5' ? 2 : 0
      if (p[i] !== '48') continue
      const colour = p[i + 1] === '2' ? p.slice(i + 2, i + 5).map(Number) : p[i + 1] === '5' ? rgb256(Number(p[i + 2])) : null
      const len = p[i + 1] === '2' ? 5 : 3
      if (colour && colour.length === 3 && faint(colour)) {
        p.splice(i, len, '49')
        changed = true
      }
    }
    return changed ? `\x1b[${p.join(';')}m` : all
  })
}
const theme = () => (darkScheme.matches ? DARK : LIGHT)

/**
 * Block characters drawn in one colour over another (Claude Code's mascot: orange blocks on black)
 * can come out a pixel short of their cell, and the background shows as a thin line. Where the
 * agent set a background, each is drawn instead as its complement in swapped colours (inverse): the
 * same picture, with the cell's background, which always fills it, doing most of the work. Follows
 * the colours set so far, across pieces of output.
 */
const COMPLEMENT: Record<string, string> = { '█': ' ', '▀': '▄', '▄': '▀', '▌': '▐', '▐': '▌', '▘': '▟', '▝': '▙', '▖': '▜', '▗': '▛', '▛': '▗', '▜': '▖', '▙': '▝', '▟': '▘', '▚': '▞', '▞': '▚' }
function solidBlocks() {
  let bg = false
  let inverse = false
  // oxlint-disable-next-line no-control-regex -- terminal escape sequences
  const TOKENS = /\x1b\[([\d;:]*)m|[█▀▄▌▐▘▝▖▗▛▜▙▟▚▞]/g
  return (data: string) =>
    data.replace(TOKENS, (all, params: string | undefined) => {
      if (params === undefined) return bg && !inverse ? `\x1b[7m${COMPLEMENT[all]}\x1b[27m` : all
      const p = params.split(/[;:]/)
      for (let i = 0; i < p.length; i++) {
        const n = Number(p[i] || 0)
        if (n === 0) bg = inverse = false
        else if (n === 7) inverse = true
        else if (n === 27) inverse = false
        else if (n === 49) bg = false
        else if ((n >= 40 && n <= 47) || (n >= 100 && n <= 107)) bg = true
        else if (n === 48) {
          bg = true
          i += p[i + 1] === '2' ? 4 : 2
        } else if (n === 38 || n === 58) i += p[i + 1] === '2' ? 4 : 2
      }
      return all
    })
}

export default function TermView({ id, active, claude, onExit }: { id: string; active: boolean; claude: boolean; onExit: () => void }) {
  const host = useRef<HTMLDivElement>(null)
  const fitRef = useRef<(() => void) | null>(null)
  const termRef = useRef<Terminal | null>(null)
  const exitRef = useRef(onExit)
  const ask = useStore((s) => s.ask?.id === id ? s.ask : null)
  const fromCanvas = useRef(false)
  const takeInput = useCallback(() => {
    const term = termRef.current
    const s = useStore.getState()
    if (!term?.textarea || s.activeTerm !== id || !s.panelOpen) return
    if (s.ask?.id === id) {
      useStore.setState({ ask: null })
      if (selectionAgent(s)?.id !== id) return
      term.focus()
      fromCanvas.current = !s.ask.text.includes('\r')
      if (s.ask.text) term.input(s.ask.text)
    } else term.focus()
  }, [id])

  useEffect(() => {
    exitRef.current = onExit
  })

  useEffect(() => {
    const term = new Terminal({ fontFamily: FONT, fontSize: 11, lineHeight: 1, theme: theme(), cursorBlink: true, allowProposedApi: false, scrollback: 20000, macOptionIsMeta: true })
    const fit = new FitAddon()
    term.loadAddon(fit)
    termRef.current = term
    let disposed = false
    // Send immediately when idle. While a request is in flight, accumulate the
    // next batch so a slow response doesn't add a round trip per keystroke.
    let pending = ''
    let sending = false
    const send = async () => {
      if (sending) return
      sending = true
      while (pending) {
        // Match /term/input's limit without splitting a UTF-16 surrogate pair.
        let end = Math.min(pending.length, 1_000_000)
        if (end < pending.length && pending.codePointAt(end - 1)! > 0xffff) end--
        const data = pending.slice(0, end)
        pending = pending.slice(end)
        await api('/term/input', { id, data }).catch(() => {})
      }
      sending = false
    }
    const input = term.onData((d) => {
      // The server already answered the agent's colour questions; xterm.js's answer would come late,
      // and on a reload, again for every question in the replayed output.
      // oxlint-disable-next-line no-control-regex -- terminal escape sequences
      d = d.replace(/\x1b\]1[01];rgb:[\da-f/]+(\x07|\x1b\\)/gi, '')
      if (!d) return
      pending += d
      void send()
    })
    let last = ''
    const resize = () => {
      if (disposed || !host.current?.offsetWidth) return
      fit.fit()
      const size = `${term.cols}x${term.rows}`
      if (size === last) return
      last = size
      void api('/term/resize', { id, cols: term.cols, rows: term.rows, dark: darkScheme.matches }).catch(() => {})
    }
    fitRef.current = resize
    const recolour = () => {
      term.options.theme = theme()
      void api('/term/resize', { id, cols: term.cols, rows: term.rows, dark: darkScheme.matches }).catch(() => {})
    }
    darkScheme.addEventListener('change', recolour)
    const blocks = solidBlocks()
    const stream = new EventSource(`/api/term/stream?id=${encodeURIComponent(id)}`)
    stream.onmessage = (e) => {
      const ev = JSON.parse(e.data) as { data?: string; exited?: boolean }
      // Codex is shown as it draws itself, its grey input box included.
      if (ev.data) term.write(claude ? blocks(plainBackgrounds(ev.data, darkScheme.matches)) : ev.data)
      if (ev.exited) {
        term.write('\r\n\x1b[2m[The agent has finished. Close this tab, or reopen it from the board’s Agents menu.]\x1b[0m\r\n')
        stream.close()
        exitRef.current()
      }
    }
    const observer = new ResizeObserver(() => requestAnimationFrame(resize))
    void document.fonts.load(`11px ${FONT}`).finally(() => {
      if (disposed || !host.current) return
      term.open(host.current)
      term.textarea?.addEventListener('blur', () => { fromCanvas.current = false })
      term.attachCustomKeyEventHandler((e) => {
        if (e.type !== 'keydown' || !fromCanvas.current) return true
        if (e.key === 'Enter') fromCanvas.current = false
        if (e.key !== 'Escape') return true
        e.preventDefault()
        e.stopPropagation()
        document.querySelector<HTMLElement>('.board')?.focus({ preventScroll: true })
        return false
      })
      // Scrolling the history (Claude Code draws on the normal screen): a line per line's height of
      // movement, as in Terminal; xterm.js's own wheel handling moves a few lines per big swipe and
      // nothing for a trackpad's small ones. Agents that take the mouse or have their own screen
      // (Codex) get the wheel themselves.
      let wheel = 0
      host.current.addEventListener(
        'wheel',
        (e) => {
          if (term.buffer.active.type !== 'normal' || term.modes.mouseTrackingMode !== 'none' || e.ctrlKey) return
          e.preventDefault()
          e.stopPropagation()
          const rowH = (host.current?.clientHeight || 1) / term.rows
          wheel += e.deltaMode === 1 ? e.deltaY * rowH : e.deltaMode === 2 ? e.deltaY * term.rows * rowH : e.deltaY
          const lines = Math.trunc(wheel / rowH)
          if (lines) {
            wheel -= lines * rowH
            term.scrollLines(lines)
          }
        },
        { capture: true, passive: false },
      )
      // Drawn with WebGL, which draws block and box characters to fill their cells, as Terminal does
      // (Claude Code's mascot is made of them). Without WebGL, xterm.js's own renderer.
      try {
        const webgl = new WebglAddon()
        webgl.onContextLoss(() => webgl.dispose())
        term.loadAddon(webgl)
      } catch {
        // no WebGL here: the default renderer draws them from the font
      }
      resize()
      observer.observe(host.current)
      takeInput()
    })
    return () => {
      disposed = true
      observer.disconnect()
      darkScheme.removeEventListener('change', recolour)
      stream.close()
      input.dispose()
      termRef.current = null
      term.dispose()
    }
  }, [id, claude, takeInput])

  // Shown again: fit to the panel and take the keyboard.
  useLayoutEffect(() => {
    if (!active) return
    fitRef.current?.()
    takeInput()
  }, [active, takeInput])

  useLayoutEffect(() => {
    if (active && ask) takeInput()
  }, [active, ask, takeInput])

  return <div ref={host} className="term-view nodrag nowheel" hidden={!active} />
}
