// The agents panel's width (remembered), and the terminal size a new agent starts with.

export const WIDTH_KEY = 'pelota.panelWidth'
const MIN_W = 380

export const width0 = () => Number(localStorage.getItem(WIDTH_KEY)) || MIN_W
/** At least MIN_W, and always leaving some canvas. */
export const clampW = (w: number) => Math.round(Math.max(MIN_W, Math.min(w, window.innerWidth - 360)))

/** About how many columns and rows a new agent gets before its terminal is measured. */
export function panelSize(): { cols: number; rows: number; dark: boolean } {
  const w = clampW(width0())
  const dark = window.matchMedia('(prefers-color-scheme: dark)').matches // the panel's colours, which agents ask for
  return { cols: Math.max(40, Math.floor((w - 24) / 7.6)), rows: Math.max(10, Math.floor((window.innerHeight - 60) / 15)), dark }
}

const WHERE_KEY = 'pelota.agentsIn'
/** Where a dropped agent opens unless ⌥ is held: the panel (the default) or a Terminal window. */
export type AgentsIn = 'panel' | 'terminal'
export const loadAgentsIn = (): AgentsIn => (localStorage.getItem(WHERE_KEY) === 'terminal' ? 'terminal' : 'panel')
export const saveAgentsIn = (where: AgentsIn) => localStorage.setItem(WHERE_KEY, where)
