import { openTab } from './tabs'
import { branchOrigins, branchTree, treeLayout } from './branchTree'
import type { NodeChangeset, XYPosition } from '@xyflow/react'
import { create } from 'zustand'
import type { AppNode, DrawingNode, HeadingNode, IdeaNode, PrimerData, PrimerNode, SourceData, SourceNode } from './types'
import { branchParents, branchValue, HEADING_H, headingOf } from './model'
import { newId } from './util'
import { loadSeen, saveSeen, snapshot, type Seen } from './seen'
import { BOARD_GAP, TIDY_GAP, mixedKinds, stack, tidy } from './tidy'



export type Toast = { id: string; message: string; undo?: AppNode[]; tone?: 'error'; action?: { label: string; run: () => void } }
export type BoardMeta = { id: string; name: string; archived?: boolean }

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
  /** The image open for annotation. */
  openFileId: string | null
  /** The pencil draws on the canvas instead of selecting. */
  tool: 'select' | 'pencil'
  /** A board just created here: opens with its name ready to type. */
  freshBoardId: string | null
  toast: Toast | null
  /** What each board's cards said when you last looked (seen.ts). */
  seen: Seen
  /** The canvas before each of the person's last steps, newest last, for ⌘Z (see checkpoint). */
  pendingBranch?: { id: string; moves: Map<string, XYPosition>; before: Map<string, XYPosition> }
  history: AppNode[][]
  future: AppNode[][]
  /** Remember the canvas as it is, before a step the person takes (a move, an edit, a new card). */
  checkpoint: () => void
  /** Put back the canvas as it was before the last step. Returns whether there was one. */
  undo: () => boolean
  redo: () => boolean
  /**
   * Changes that came from elsewhere (an agent, git, Finder) go into every remembered step too, so
   * ⌘Z puts back only what the person did. `changed`: id → the card now, or null if it's gone.
   */
  rebaseHistory: (changed: Map<string, AppNode | null>) => void
  clearHistory: () => void

  onNodesChange: (changes: NodeChangeset<AppNode>) => void
  setNodes: (nodes: AppNode[]) => void
  setEditing: (id: string | null) => void
  setDropTarget: (id: string | null) => void
  setOpenFile: (id: string | null, source?: boolean) => void
  setTool: (tool: 'select' | 'pencil') => void
  showToast: (message: string, opts?: { undo?: AppNode[]; tone?: 'error'; action?: { label: string; run: () => void } }) => void
  dismissToast: () => void
  undoToast: () => void
  /** Take a board's cards (or only `ids`) as seen as they are now; a board not seen before takes all. */
  markSeen: (boxId: string, ids?: string[]) => void

  addIdea: (position: XYPosition, parentId?: string, branchFrom?: string, moves?: Map<string, XYPosition>) => string
  disconnectBranch: (id: string, from?: string) => void
  updateIdea: (id: string, text: string) => void
  /** Pin cards, or unpin them when they all are: pinned ones don't fade, and Tidy, Stack and agents leave them where they are. */
  togglePin: (ids: string[]) => void
  addHeading: (position: XYPosition, parentId: string) => string
  updateHeading: (id: string, text: string) => void
  addSource: (position: XYPosition, parentId?: string, data?: SourceData) => string
  updateSource: (id: string, data: SourceData) => void
  addDrawing: (position: XYPosition, parentId: string | undefined, paths: string[], size: { w: number; h: number }) => string
  addPrimer: (position: XYPosition) => string
  updatePrimer: (id: string, patch: Partial<PrimerData>) => void
  removeNode: (id: string) => void
  /** The last card or box clicked or dragged draws above the rest. */
  bringToFront: (id: string) => void
  /** ] and [ : the selected cards (or boards) to the front or back of their board (sketches stay behind cards). */
  restackSelection: (to: 'front' | 'back') => boolean
  /** Tidy the selected cards (two or more, on one board) or boards; Undo puts them back. */
  tidyBranch: (id: string) => boolean
  tidySelection: () => boolean
  /** Stack the selected cards on one board by kind (not boards). False when there's nothing to stack. */
  stackSelection: () => boolean
}

/**
 * Give every board its band of layers and every card a layer in its board's band: sketches lowest
 * (a big drawing never hides the cards on it), then the rest; `front` ids on top of their group,
 * `back` ids at its bottom, everything else in its current order.
 */
function layer(front: Set<string>, back: Set<string>) {
  const nodes = useStore.getState().nodes
  const byZ = (list: AppNode[]) =>
    list
      .map((n, i) => ({ n, i, sketch: n.type === 'drawing' ? 0 : 1, place: front.has(n.id) ? 2 : back.has(n.id) ? 0 : 1 }))
      .sort((a, b) => a.sketch - b.sketch || a.place - b.place || (a.n.zIndex ?? 0) - (b.n.zIndex ?? 0) || a.i - b.i)
      .map((x) => x.n.id)
  const z = new Map<string, number>()
  byZ(nodes.filter((n) => !n.parentId)).forEach((nid, k) => {
    const base = (k + 1) * LAYER_BAND
    z.set(nid, base)
    byZ(nodes.filter((c) => c.parentId === nid)).forEach((cid, r) => z.set(cid, base + 1 + r))
  })
  if (nodes.every((n) => (n.zIndex ?? 0) === (z.get(n.id) ?? n.zIndex ?? 0))) return
  useStore.setState({ nodes: nodes.map((n) => (z.has(n.id) && n.zIndex !== z.get(n.id) ? { ...n, zIndex: z.get(n.id) } : n)) })
}

/** Layers per box: its own, then one per card inside. */
export const LAYER_BAND = 10_000

const clean = (nodes: AppNode[]) => nodes.map((n) => ({ ...n, selected: false }))

/** ⌘Z goes back this many steps at most. */
const UNDO_STEPS = 30
/** What a card is, for telling steps apart (not React Flow's UI state). */
const shape = (nodes: AppNode[]) =>
  JSON.stringify(nodes.map((n) => [n.id, n.parentId, Math.round(n.position.x), Math.round(n.position.y), n.width, n.height, n.data]))

/** What Tidy can arrange: two or more selected cards on one board, or two or more boards (not both). */
/** The person pinned this card. */
export const isPinned = (n: AppNode) => !!(n.data as { pinned?: boolean }).pinned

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
  heading: { w: 200, h: HEADING_H },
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

function travel(state: Store, set: (patch: Partial<Store>) => void, direction: 'history' | 'future') {
  const { nodes } = state
  const other = direction === 'history' ? 'future' : 'history'
  const steps = state[direction]
  // Skip no-op edits and steps that became identical after an external change.
  let index = steps.length - 1
  const current = shape(nodes)
  while (index >= 0 && shape(steps[index]!) === current) index--
  const target = steps[index]
  if (!target) {
    if (steps.length) set({ [direction]: [] })
    return false
  }
  const now = new Map(nodes.map((n) => [n.id, n]))
  set({
    [direction]: steps.slice(0, index),
    [other]: [...state[other], clean(nodes)].slice(-UNDO_STEPS),
    nodes: target.map((n) => ({ ...n, measured: now.get(n.id)?.measured ?? n.measured, selected: now.get(n.id)?.selected ?? false })),
    editingId: null,
    toast: null,
  })
  return true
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
  seen: loadSeen(),
  history: [],
  future: [],
  checkpoint: () => {
    const { nodes, history } = get()
    const last = history.at(-1)
    if (last && shape(last) === shape(nodes)) {
      if (get().future.length) set({ future: [] })
      return
    }
    set({ future: [], history: [...history, clean(nodes)].slice(-UNDO_STEPS) })
  },
  undo: () => travel(get(), set, 'history'),
  redo: () => travel(get(), set, 'future'),
  rebaseHistory: (changed) => {
    if (!changed.size) return
    const rebase = (step: AppNode[]) => {
      const out: AppNode[] = []
      const seen = new Set<string>()
      for (const n of step) {
        seen.add(n.id)
        if (!changed.has(n.id)) out.push(n)
        else if (changed.get(n.id)) out.push({ ...changed.get(n.id)!, selected: false })
      }
      // Cards that arrived since: after their board, as React Flow needs
      for (const [id, n] of changed) if (n && !seen.has(id)) out.push({ ...n, selected: false })
      return out
    }
    set({ history: get().history.map(rebase), future: get().future.map(rebase) })
  },
  clearHistory: () => set({ history: [], future: [] }),

  onNodesChange: (changes) => {
    const before = get().nodes
    let nodes = changes.applyTo(before)
    // A card inside a box got its size (new or edited): make sure the box still fits it.
    const dimensions = changes.getByType('dimensions')
    if (dimensions.length) {
      const resized = new Set(dimensions.map(c => c.id))
      const parents = new Set<string>()
      for (const n of nodes) if (n.parentId && resized.has(n.id)) parents.add(n.parentId)
      if (parents.size) nodes = fitBoxes(nodes, parents, get().editingId)
    }
    const removed = changes.getByType('remove').length
    // A deleted board takes all its cards, AGENTS.md too: React Flow skips undeletable ones,
    // which would leave it behind with no board. (Its file stays in the folder.)
    if (removed) {
      const ids = new Set(nodes.map((n) => n.id))
      nodes = nodes.filter((n) => !n.parentId || ids.has(n.parentId))
    }
    if (removed) set({ future: [], history: [...get().history, clean(before)].slice(-UNDO_STEPS) })
    set({ nodes })
    if (removed) {
      // A deleted board's files go to the Trash with it (server/folders.ts trashBoard): say so
      const boards = before.filter((n): n is PrimerNode => n.type === 'primer' && !nodes.some((m) => m.id === n.id))
      const one = boards.length === 1 ? boards[0]! : null
      const message = one
        ? `Deleted “${one.data.title || 'Untitled'}”: ${one.data.workspace ? 'its folder is' : 'its board files are'} in the Trash`
        : boards.length
          ? `Deleted ${boards.length} boards: their board files are in the Trash`
          : removed === 1
            ? 'Deleted'
            : `Deleted ${removed} items`
      get().showToast(message, { undo: before })
      const { openFileId } = get()
      if (openFileId && !nodes.some((n) => n.id === openFileId)) set({ openFileId: null })
    }
  },
  setNodes: (nodes) => set({ nodes }),
  setEditing: (editingId) => {
    if (editingId) get().checkpoint() // an edit is one step
    set({ editingId })
  },
  setDropTarget: (id) => get().dropTargetId !== id && set({ dropTargetId: id }),
  setOpenFile: (openFileId, source = false) => {
    const node = get().nodes.find(n => n.id === openFileId)
    if (node?.type === 'file' && node.data.kind !== 'image') return openTab({ file: node.id }, source)
    set({ openFileId })
  },
  setTool: (tool) => set({ tool }),
  showToast: (message, opts) => set({ toast: { id: newId(), message, ...opts } }),
  dismissToast: () => set({ toast: null }),
  undoToast: () => {
    if (get().toast?.undo) get().undo()
  },
  tidyBranch: (id) => {
    const before = get().nodes
    const tree = branchTree(before, id)
    if (!tree?.children.length) return false
    const members = branchOrigins(tree)
    const obstacles = before.flatMap(n => {
      if (n.parentId !== tree.note.parentId || members.has(n.id) || n.type === 'primer') return []
      return [{ position: n.position, width: n.measured?.width ?? n.width ?? DEFAULT_SIZE[n.type].w,
        height: n.measured?.height ?? n.height ?? DEFAULT_SIZE[n.type].h }]
    })
    const at = treeLayout(tree, obstacles)
    const nodes = before.map(n => {
      const position = at.get(n.id)
      return position && (position.x !== n.position.x || position.y !== n.position.y) ? { ...n, position } : n
    })
    if (nodes.every((n, i) => n === before[i])) return true
    get().checkpoint()
    set({ nodes: fitBoxes(nodes, [tree.note.parentId!]) })
    get().showToast('Tidied branch', { undo: before })
    return true
  },
  tidySelection: () => {
    const before = get().nodes
    const selected = before.filter(n => n.selected)
    if (selected.length === 1 && selected[0].type === 'idea') return get().tidyBranch(selected[0].id)
    // Pinned post-its stay where the person put them
    let cards = tidyable(before)?.filter((n) => !isPinned(n))
    if (!cards || cards.length < 2) return false
    const boards = cards[0]!.type === 'primer'
    const widthOf = (n: AppNode) => n.measured?.width ?? n.width ?? (n.type === 'primer' ? 420 : DEFAULT_SIZE[n.type].w)
    if (!boards) {
      // Different kinds of loose card are grouped by kind; headings and the cards under them stay as they are then
      const heads = before.filter((n) => n.type === 'heading' && n.parentId === cards![0]!.parentId).map((h) => ({ position: h.position, width: widthOf(h) }))
      const loose = cards.filter((n) => n.type !== 'heading' && !headingOf(heads, n, widthOf(n)))
      if (loose.length >= 2 && loose.length < cards.length && mixedKinds(loose as { type: string; data: { kind?: string; guide?: boolean } }[])) cards = loose
    }
    const at = tidy(
      cards.map((n) => {
        const d = n.type === 'primer' ? { w: 420, h: 260 } : DEFAULT_SIZE[n.type]
        return { id: n.id, type: n.type, data: n.data as { kind?: string; guide?: boolean }, x: n.position.x, y: n.position.y, w: n.measured?.width ?? n.width ?? d.w, h: n.measured?.height ?? n.height ?? d.h }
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
    get().checkpoint()
    set({ nodes })
    get().showToast(`Tidied ${cards.length} ${boards ? 'boards' : 'cards'}`, { undo: before })
    return true
  },
  stackSelection: () => {
    const before = get().nodes
    const cards = tidyable(before)?.filter((n) => n.type !== 'heading' && !isPinned(n))
    if (!cards || cards.length < 2 || cards[0]!.type === 'primer') return false
    const box = before.find((n) => n.id === cards[0]!.parentId)
    const rects = cards.map((n) => {
      const d = DEFAULT_SIZE[n.type as keyof typeof DEFAULT_SIZE] ?? { w: 200, h: 132 }
      return { id: n.id, type: n.type, data: n.data as { kind?: string; guide?: boolean }, x: n.position.x, y: n.position.y, w: n.measured?.width ?? n.width ?? d.w, h: n.measured?.height ?? n.height ?? d.h }
    })
    const left = Math.min(...rects.map((r) => r.x))
    const top = Math.min(...rects.map((r) => r.y))
    const { at, stacks } = stack(rects, left, top, Math.max((box?.measured?.width ?? box?.width ?? 420) - 24, left + 1))
    // Above the board's other cards, each stack's later cards on top (bringToFront renumbers them in its band)
    const order = new Map([...at.keys()].map((id, i) => [id, i]))
    let nodes = before.map((n) => (at.has(n.id) ? { ...n, position: at.get(n.id)!, zIndex: 1e9 + order.get(n.id)! } : n))
    nodes = fitBoxes(nodes, [cards[0]!.parentId!])
    get().checkpoint()
    set({ nodes })
    get().bringToFront(cards[0]!.parentId!)
    get().showToast(stacks.length === 1 ? `Stacked ${cards.length} ${stacks[0]!.kind}` : `Stacked ${cards.length} cards in ${stacks.length} stacks`, { undo: before })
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

  addIdea: (position, parentId, branchFrom, moves) => {
    get().checkpoint()
    const id = newId()
    const node: IdeaNode = { id, type: 'idea', position, parentId, selected: !!branchFrom, data: { text: '', ...(branchFrom ? { branchFrom } : {}) } }
    // The editor is skipped during measurement. Fit the square before it opens.
    const existing = clean(get().nodes)
    const nodes: AppNode[] = moves?.size ? existing.map(n => {
      const at = moves.get(n.id)
      return at ? { ...n, position: at } : n
    }) : existing
    nodes.push(node)
    const pendingBranch = moves?.size ? {
      id, moves, before: new Map(existing.filter(n => moves.has(n.id)).map(n => [n.id, n.position])),
    } : undefined
    set({ nodes: parentId ? fitBoxes(nodes, [parentId]) : nodes, editingId: id, pendingBranch })
    get().bringToFront(id)
    return id
  },
  addHeading: (position, parentId) => {
    get().checkpoint()
    const id = newId()
    const node: HeadingNode = { id, type: 'heading', position, parentId, width: DEFAULT_SIZE.heading.w, height: HEADING_H, data: { text: '' } }
    set({ nodes: [...clean(get().nodes), node], editingId: id })
    get().bringToFront(id)
    return id
  },
  updateHeading: (id, text) => set({ nodes: get().nodes.map((n) => (n.id === id && n.type === 'heading' ? { ...n, data: { ...n.data, text } } : n)) }),
  disconnectBranch: (id, from) => {
    get().checkpoint()
    set({ nodes: get().nodes.map(n => {
      if (n.type !== 'idea' || n.id !== id) return n
      const { branchFrom, ...data } = n.data
      const remaining = from && branchValue(branchParents(branchFrom).filter(id => id !== from))
      return { ...n, data: remaining ? { ...data, branchFrom: remaining } : data }
    }) })
  },
  // Editing a post-it makes it yours.
  updateIdea: (id, text) =>
    // An edit makes it yours (the agent's signature goes); a pin stays
    set({ pendingBranch: get().pendingBranch?.id === id && text.trim() ? undefined : get().pendingBranch,
      nodes: get().nodes.map((n) => (n.id === id && n.type === 'idea' ? { ...n, data: { text, ...(n.data.branchFrom ? { branchFrom: n.data.branchFrom } : {}), ...(n.data.pinned ? { pinned: true } : {}) } } : n)) }),
  togglePin: (ids) => {
    const pinnable = (n: AppNode) => ids.includes(n.id) && (n.type === 'idea' || n.type === 'file' || n.type === 'drawing' || n.type === 'source')
    const picked = get().nodes.filter(pinnable)
    if (!picked.length) return
    get().checkpoint()
    // Pin them all unless they all are already
    const pin = !picked.every(isPinned)
    set({
      nodes: get().nodes.map((n) => {
        if (!pinnable(n)) return n
        const { pinned: _was, ...rest } = n.data as { pinned?: boolean }
        return { ...n, data: pin ? { ...rest, pinned: true } : rest } as AppNode
      }),
    })
  },
  addSource: (position, parentId, data) => {
    get().checkpoint()
    const id = newId()
    const node: SourceNode = { id, type: 'source', position, parentId, data: data ?? { kind: 'mcp', name: '', url: '' } }
    set({ nodes: [...clean(get().nodes), node], editingId: data ? null : id })
    get().bringToFront(id)
    return id
  },
  updateSource: (id, data) =>
    set({ nodes: get().nodes.map((n) => (n.id === id && n.type === 'source' ? { ...n, data } : n)) }),
  addDrawing: (position, parentId, paths, size) => {
    get().checkpoint()
    const id = newId()
    const node: DrawingNode = { id, type: 'drawing', position, parentId, width: size.w, height: size.h, data: { paths } }
    const nodes = [...clean(get().nodes), node]
    set({ nodes: parentId ? fitBoxes(nodes, [parentId]) : nodes })
    get().bringToFront(id)
    return id
  },
  addPrimer: (position) => {
    get().checkpoint()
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
  removeNode: (id) => {
    const { nodes, pendingBranch } = get()
    const remaining = nodes.filter(n => n.id !== id && n.parentId !== id)
    if (pendingBranch?.id !== id) return set({ nodes: remaining })
    // Cancel an empty branch without leaving its siblings shifted.
    set({ pendingBranch: undefined, nodes: remaining.map(n => {
      const at = pendingBranch.moves.get(n.id)
      const before = pendingBranch.before.get(n.id)
      return before && at?.x === n.position.x && at.y === n.position.y ? { ...n, position: before } : n
    }) })
  },
  // Pressing a card in a box brings the whole box (with everything in it) to the front, and the
  // card above its neighbours. Each box (or loose card) gets its own band of layers, so its
  // cards never show above a box in front of it.
  bringToFront: (id) => {
    const node = get().nodes.find((n) => n.id === id)
    if (!node) return
    // The whole board comes forward with the card, and the card above its neighbours
    layer(new Set([id, node.parentId ?? id]), new Set())
  },
  restackSelection: (to) => {
    const sel = get().nodes.filter((n) => n.selected)
    if (!sel.length) return false
    const ids = new Set(sel.map((n) => n.id))
    // A board sent back goes behind the other boards; one brought forward, in front of them
    if (to === 'front') layer(ids, new Set())
    else layer(new Set(), ids)
    return true
  },

}))

// Dev only: lets tests read the canvas state.
if (import.meta.env.DEV) (window as unknown as { primerStore: typeof useStore }).primerStore = useStore
