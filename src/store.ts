import type { NodeChangeset, XYPosition } from '@xyflow/react'
import { create } from 'zustand'
import type { AppNode, DrawingNode, IdeaNode, PrimerData, PrimerNode, SourceData, SourceNode } from './types'
import { newId } from './util'
import { loadSeen, saveSeen, snapshot, type Seen } from './seen'
import { BOARD_GAP, TIDY_GAP, tidy } from './tidy'
import { loadAgentsIn, saveAgentsIn, type AgentsIn } from './panel'


/** An agent running in the panel (server/terminal.ts). */
export type TermInfo = { id: string; box: string; agent: string; title: string; exited: boolean }

export type Toast = { id: string; message: string; undo?: AppNode[]; tone?: 'error' }
export type BoardMeta = { id: string; name: string }

/**
 * UI state. The data itself lives on disk (~/.pelota/pelota.json), shared with the MCP
 * server; src/sync.ts loads it, saves the open board's edits, and picks up agents' changes.
 */
type Store = {
  /** The open board's cards. */
  nodes: AppNode[]
  boards: BoardMeta[]
  boardId: string
  /** Where the data lives on disk (shown in Connect). */
  dataFile: string
  /** Pelota's folder (for setup commands). */
  root: string
  loaded: boolean
  offline: boolean

  editingId: string | null
  dropTargetId: string | null
  /** The file open in the viewer. */
  openFileId: string | null
  /** The pencil draws on the canvas instead of selecting. */
  tool: 'select' | 'pencil'
  /** A board just created here: opens with its name ready to type. */
  freshBoardId: string | null
  toast: Toast | null
  /** Agents running in the panel beside the canvas, the one shown, and whether the panel is open. */
  terms: TermInfo[]
  activeTerm: string | null
  panelOpen: boolean
  /** Where dropped agents open unless ⌥ is held (remembered). */
  agentsIn: AgentsIn
  setAgentsIn: (where: AgentsIn) => void
  /** What each board's cards said when you last looked (seen.ts). */
  seen: Seen

  onNodesChange: (changes: NodeChangeset<AppNode>) => void
  setNodes: (nodes: AppNode[]) => void
  setEditing: (id: string | null) => void
  setDropTarget: (id: string | null) => void
  setOpenFile: (id: string | null) => void
  setTool: (tool: 'select' | 'pencil') => void
  showToast: (message: string, opts?: { undo?: AppNode[]; tone?: 'error' }) => void
  dismissToast: () => void
  undoToast: () => void
  /** Take a board's cards (or only `ids`) as seen as they are now; a board not seen before takes all. */
  markSeen: (boxId: string, ids?: string[]) => void

  addIdea: (position: XYPosition, parentId?: string) => string
  updateIdea: (id: string, text: string) => void
  addSource: (position: XYPosition, parentId?: string, data?: SourceData) => string
  updateSource: (id: string, data: SourceData) => void
  addDrawing: (position: XYPosition, parentId: string | undefined, paths: string[], size: { w: number; h: number }) => string
  addPrimer: (position: XYPosition) => string
  updatePrimer: (id: string, patch: Partial<PrimerData>) => void
  removeNode: (id: string) => void
  /** The last card or box clicked or dragged draws above the rest. */
  bringToFront: (id: string) => void
  /** Tidy the selected cards (two or more, on one board) or boards; Undo puts them back. */
  tidySelection: () => boolean
}

/** Layers per box: its own, then one per card inside (selection lifts by 1000). */
export const LAYER_BAND = 10_000

const clean = (nodes: AppNode[]) => nodes.map((n) => ({ ...n, selected: false }))

/** What Tidy can arrange: two or more selected cards on one board, or two or more boards (not both). */
export function tidyable(nodes: AppNode[]): AppNode[] | null {
  const sel = nodes.filter((n) => n.selected)
  if (sel.length < 2) return null
  // Boards (with any of their own cards, which a selection box around them also catches)
  const boards = sel.filter((n) => n.type === 'primer')
  const ids = new Set(boards.map((n) => n.id))
  if (boards.length) return boards.length >= 2 && sel.every((n) => n.type === 'primer' || ids.has(n.parentId ?? '')) ? boards : null
  if (sel.some((n) => n.type === 'primer' || !n.parentId || n.parentId !== sel[0]!.parentId)) return null
  return sel
}

export const primerOf = (nodes: AppNode[], id: string) =>
  nodes.find((n): n is PrimerNode => n.id === id && n.type === 'primer')

// ---------- Box sizing ----------

const PAD = 20
export const CARD_PAD = PAD
export const BOX_HEADER = 52
/** Post-its are squares, like FigJam's (server/ops.ts NOTE matches). */
export const NOTE_SIZE = 160
export const DEFAULT_SIZE = {
  idea: { w: NOTE_SIZE, h: NOTE_SIZE },
  source: { w: 200, h: 58 },
  file: { w: 200, h: 132 },
  drawing: { w: 120, h: 80 },
} as const

/**
 * Grow boxes so their cards fit inside (never shrinks). Pass ids to limit which boxes.
 * The card being edited is skipped: its edit form is larger than the finished card.
 */
export function fitBoxes(nodes: AppNode[], ids?: Iterable<string>, skip?: string | null): AppNode[] {
  const only = ids ? new Set(ids) : null
  const need = new Map<string, { w: number; h: number }>()
  for (const n of nodes) {
    if (!n.parentId || n.type === 'primer' || n.id === skip || (only && !only.has(n.parentId))) continue
    const d = DEFAULT_SIZE[n.type]
    const w = n.position.x + (n.measured?.width ?? n.width ?? d.w) + PAD
    const h = n.position.y + (n.measured?.height ?? n.height ?? d.h) + PAD
    const cur = need.get(n.parentId) ?? { w: 0, h: 0 }
    need.set(n.parentId, { w: Math.max(cur.w, w), h: Math.max(cur.h, h) })
  }
  let changed = false
  const next = nodes.map((n) => {
    const fit = need.get(n.id)
    if (!fit || n.type !== 'primer') return n
    const width = Math.max(n.width ?? 0, Math.ceil(fit.w))
    const height = Math.max(n.height ?? 0, Math.ceil(fit.h))
    if (width === n.width && height === n.height) return n
    changed = true
    return { ...n, width, height }
  })
  return changed ? next : nodes
}

export const useStore = create<Store>()((set, get) => ({
  nodes: [],
  boards: [],
  boardId: '',
  dataFile: '',
  root: '',
  loaded: false,
  offline: false,
  editingId: null,
  dropTargetId: null,
  openFileId: null,
  tool: 'select',
  freshBoardId: null,
  toast: null,
  terms: [],
  activeTerm: null,
  panelOpen: false,
  agentsIn: loadAgentsIn(),
  setAgentsIn: (agentsIn) => {
    saveAgentsIn(agentsIn)
    set({ agentsIn })
  },
  seen: loadSeen(),

  onNodesChange: (changes) => {
    const before = get().nodes
    let nodes = changes.applyTo(before)
    // A card inside a box got its size (new or edited): make sure the box still fits it.
    const resized = changes.getByType('dimensions').map((c) => nodes.find((n) => n.id === c.id)?.parentId)
    if (resized.some(Boolean)) nodes = fitBoxes(nodes, resized.filter((id): id is string => !!id), get().editingId)
    const removed = changes.getByType('remove').length
    // A deleted board takes all its cards, AGENTS.md too: React Flow skips undeletable ones,
    // which would leave it behind with no board. (Its file stays in the folder.)
    if (removed) {
      const ids = new Set(nodes.map((n) => n.id))
      nodes = nodes.filter((n) => !n.parentId || ids.has(n.parentId))
    }
    set({ nodes })
    if (removed) {
      get().showToast(removed === 1 ? 'Deleted' : `Deleted ${removed} items`, { undo: before })
      const { openFileId } = get()
      if (openFileId && !nodes.some((n) => n.id === openFileId)) set({ openFileId: null })
    }
  },
  setNodes: (nodes) => set({ nodes }),
  setEditing: (editingId) => set({ editingId }),
  setDropTarget: (id) => get().dropTargetId !== id && set({ dropTargetId: id }),
  setOpenFile: (openFileId) => set({ openFileId }),
  setTool: (tool) => set({ tool }),
  showToast: (message, opts) => set({ toast: { id: newId(), message, ...opts } }),
  dismissToast: () => set({ toast: null }),
  undoToast: () => {
    const undo = get().toast?.undo
    if (undo) set({ nodes: clean(undo), toast: null, editingId: null })
  },
  tidySelection: () => {
    const before = get().nodes
    const cards = tidyable(before)
    if (!cards) return false
    const boards = cards[0]!.type === 'primer'
    const at = tidy(
      cards.map((n) => {
        const d = n.type === 'primer' ? { w: 420, h: 260 } : DEFAULT_SIZE[n.type]
        return { id: n.id, x: n.position.x, y: n.position.y, w: n.measured?.width ?? n.width ?? d.w, h: n.measured?.height ?? n.height ?? d.h }
      }),
      boards ? BOARD_GAP : TIDY_GAP,
    )
    let moved = 0
    let nodes = before.map((n) => {
      const p = at.get(n.id)
      if (!p || (p.x === n.position.x && p.y === n.position.y)) return n
      moved++
      return { ...n, position: p }
    })
    if (!moved) return true
    if (!boards) nodes = fitBoxes(nodes, [cards[0]!.parentId!])
    set({ nodes })
    get().showToast(`Tidied ${cards.length} ${boards ? 'boards' : 'cards'}`, { undo: before })
    return true
  },
  markSeen: (boxId, ids) => {
    const { seen, nodes } = get()
    const now = snapshot(nodes, boxId)
    let box = now
    if (ids && seen[boxId]) {
      box = { ...seen[boxId] }
      for (const id of ids) {
        if (id in now) box[id] = now[id]!
        else delete box[id]
      }
    }
    const next = { ...seen, [boxId]: box }
    saveSeen(next)
    set({ seen: next })
  },

  addIdea: (position, parentId) => {
    const id = newId()
    const node: IdeaNode = { id, type: 'idea', position, parentId, data: { text: '' } }
    set({ nodes: [...clean(get().nodes), node], editingId: id })
    get().bringToFront(id)
    return id
  },
  // Editing a post-it makes it yours.
  updateIdea: (id, text) =>
    set({ nodes: get().nodes.map((n) => (n.id === id && n.type === 'idea' ? { ...n, data: { text } } : n)) }),
  addSource: (position, parentId, data) => {
    const id = newId()
    const node: SourceNode = { id, type: 'source', position, parentId, data: data ?? { kind: 'mcp', name: '', url: '' } }
    set({ nodes: [...clean(get().nodes), node], editingId: data ? null : id })
    get().bringToFront(id)
    return id
  },
  updateSource: (id, data) =>
    set({ nodes: get().nodes.map((n) => (n.id === id && n.type === 'source' ? { ...n, data } : n)) }),
  addDrawing: (position, parentId, paths, size) => {
    const id = newId()
    const node: DrawingNode = { id, type: 'drawing', position, parentId, width: size.w, height: size.h, data: { paths } }
    const nodes = [...clean(get().nodes), node]
    set({ nodes: parentId ? fitBoxes(nodes, [parentId]) : nodes })
    get().bringToFront(id)
    return id
  },
  addPrimer: (position) => {
    const id = newId()
    const node: PrimerNode = {
      id,
      type: 'primer',
      position,
      width: 480,
      height: 300,
      data: { title: '', folder: '' }, // the server gives it a folder (~/Pelota/<title>) and its AGENTS.md
    }
    // Boxes go first so they render beneath loose cards.
    set({ nodes: [node, ...clean(get().nodes)], editingId: id })
    get().bringToFront(id)
    return id
  },
  updatePrimer: (id, patch) =>
    set({
      nodes: get().nodes.map((n) => (n.id === id && n.type === 'primer' ? { ...n, data: { ...n.data, ...patch } } : n)),
    }),
  removeNode: (id) => set({ nodes: get().nodes.filter((n) => n.id !== id && n.parentId !== id) }),
  // Pressing a card in a box brings the whole box (with everything in it) to the front, and the
  // card above its neighbours. Each box (or loose card) gets its own band of layers, so its
  // cards never show above a box in front of it.
  bringToFront: (id) => {
    const nodes = get().nodes
    const node = nodes.find((n) => n.id === id)
    if (!node) return
    const outer = node.parentId ?? node.id
    const byZ = (list: AppNode[], last: string) =>
      list
        .map((n, i) => ({ n, i }))
        .sort((a, b) => (a.n.id === last ? 1 : b.n.id === last ? -1 : (a.n.zIndex ?? 0) - (b.n.zIndex ?? 0) || a.i - b.i))
        .map((x) => x.n.id)
    const z = new Map<string, number>()
    byZ(nodes.filter((n) => !n.parentId), outer).forEach((nid, k) => {
      const base = (k + 1) * LAYER_BAND
      z.set(nid, base)
      byZ(nodes.filter((c) => c.parentId === nid), node.parentId === nid ? node.id : '').forEach((cid, r) => z.set(cid, base + 1 + r))
    })
    if (nodes.every((n) => (n.zIndex ?? 0) === (z.get(n.id) ?? n.zIndex ?? 0))) return
    set({ nodes: nodes.map((n) => (z.has(n.id) && n.zIndex !== z.get(n.id) ? { ...n, zIndex: z.get(n.id) } : n)) })
  },

}))

// Dev only: lets tests read the canvas state.
if (import.meta.env.DEV) (window as unknown as { primerStore: typeof useStore }).primerStore = useStore
