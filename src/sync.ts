import { hasDraft, restoreTabs, saveDocuments } from './tabs'
// Keeps the canvas in sync with Pelota's data file (via the local API), both ways:
// - the person's edits are saved shortly after they happen (only the cards that changed);
// - changes from agents, Finder and editors are pushed by the server (/api/events) and appear at
//   once; polling is only the fallback while that stream is down.
import { nextBoardName, storedFields, type PrimerState, type StoredNode } from './model'
import { confirmDrafts, recoverDrafts, trackDraft } from './drafts'
import { LAYER_BAND, useStore } from './store'
import type { AppNode } from './types'

const SAVE_DELAY_MS = 300
const MAX_SAVE_WAIT_MS = 1000
let pendingSince = 0
const POLL_MS = 1500
/** While the event stream is connected, every this many polls still runs (about 6 s). */
const LIVE_POLL_EVERY = 4
/** The newest version the server announced; applied as soon as nothing is pending. */
let announced = 0
const LAST_BOARD_KEY = 'primer-last-board'

/** What the server has for each card of the open board (stored fields as JSON). */
let synced = new Map<string, string>()
let version = 0
let saveTimer: ReturnType<typeof setTimeout> | null = null
let inflight: Promise<void> | null = null
let applyingRemote = false
let saveFailed = false
/** A board shown for the first time starts with everything seen. */
function seeNewBoards() {
  const s = useStore.getState()
  for (const n of s.nodes) if (n.type === 'primer' && !s.seen[n.id]) s.markSeen(n.id)
}

/** A file the person changed here is seen, once its new version has loaded. */
function seeFile(id: string) {
  const box = useStore.getState().nodes.find((n) => n.id === id)?.parentId
  if (box) useStore.getState().markSeen(box, [id])
}

/** The person's own canvas edits are seen: cards changed, removed or moved to another board. */
function seeOwnEdits(nodes: AppNode[], prev: AppNode[]) {
  // Moving, measuring and selecting cards leave their contents untouched.
  if (nodes.length === prev.length && nodes.every((n, i) => {
    const old = prev[i]!
    return n === old || (n.id === old.id && n.data === old.data && n.parentId === old.parentId)
  })) return
  const before = new Map(prev.map((n) => [n.id, n]))
  const byBox = new Map<string, string[]>()
  const add = (box: string | undefined, id: string) => box && byBox.set(box, [...(byBox.get(box) ?? []), id])
  for (const n of nodes) {
    const was = before.get(n.id)
    if (was && was.data === n.data && was.parentId === n.parentId) continue
    add(n.parentId, n.id)
    if (was && was.parentId !== n.parentId) add(was.parentId, n.id)
  }
  const ids = new Set(nodes.map((n) => n.id))
  for (const n of prev) if (!ids.has(n.id)) add(n.parentId, n.id)
  for (const [box, list] of byBox) useStore.getState().markSeen(box, list)
}

/** The person's changes so far, so a refresh fetched before one doesn't overwrite it. */
let localEdits = 0

const json = (n: StoredNode) => JSON.stringify(storedFields(n))
/** Match the file writer's whitespace trimming and ignore the file timestamp. */
const sameSavedNote = (a: string, b: string) => {
  const bare = (s: string) => {
    const n = JSON.parse(s) as { data: { text: string; edited?: string } }
    return JSON.stringify({ ...n, data: { ...n.data, text: n.data.text.trim(), edited: undefined } })
  }
  return bare(a) === bare(b)
}

/** Said whenever the canvas can't reach Pelota's server (it stopped, or the Mac restarted). */
export const NOT_RUNNING = "Pelota isn't running. Start it again with npx pelota, and your changes will save."

const canvasRoutes = new Set([
  '/search', '/links', '/editor', '/project-source', '/files', '/files/text', '/files/rename',
  '/git', '/open', '/reveal', '/box', '/archive', '/launch',
])

export async function api<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const payload = body === undefined ? undefined : JSON.stringify(body)
  let res: Response
  try {
    const canvas = useStore.getState().boardId
    if (canvas && canvasRoutes.has(path.split('?')[0]!)) {
      path += (path.includes('?') ? '&' : '?') + 'canvas=' + encodeURIComponent(canvas)
    }
    res = await fetch(`/api${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: payload,
      signal,
      // Let a final small patch finish across a browser reload. Leave room
      // in the browser's 64 KiB keepalive budget for the selection beacon.
      keepalive: path === '/patch' && !!payload && payload.length < 16000,
    })
  } catch {
    throw new Error(NOT_RUNNING) // a network error: nothing is listening
  }
  const data = (await res.json().catch(() => ({}))) as T & { error?: string }
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`)
  return data
}

/**
 * Cards an agent added or moved would keep stale layers (or none, under everything; see
 * bringToFront). Put them above their board's other cards, in the
 * server's order: so after piling, the newest post-it is on top.
 */
function restack(nodes: AppNode[], local: Map<string, AppNode>) {
  const moved = (n: AppNode) => {
    const mine = local.get(n.id)
    return !mine || mine.position.x !== n.position.x || mine.position.y !== n.position.y
  }
  if (!nodes.some((n) => n.parentId && moved(n))) return
  // No layers yet (nothing clicked since loading): give each board its band, in the current order.
  if (nodes.some((n) => !n.parentId && n.zIndex === undefined))
    nodes
      .map((n, i) => ({ n, i }))
      .filter(({ n }) => !n.parentId)
      .sort((a, b) => (a.n.zIndex ?? 0) - (b.n.zIndex ?? 0) || a.i - b.i)
      .forEach(({ n, i }, k) => (nodes[i] = { ...n, zIndex: (k + 1) * LAYER_BAND }))
  for (const box of nodes) {
    if (box.parentId) continue
    const kids = nodes.map((n, i) => ({ n, i })).filter(({ n }) => n.parentId === box.id)
    if (!kids.some(({ n }) => moved(n))) continue
    const order = [...kids.filter(({ n }) => !moved(n)).sort((a, b) => (a.n.zIndex ?? 0) - (b.n.zIndex ?? 0) || a.i - b.i), ...kids.filter(({ n }) => moved(n))]
      .map((k, rank) => ({ ...k, rank }))
      .sort((a, b) => (a.n.type === 'drawing' ? 0 : 1) - (b.n.type === 'drawing' ? 0 : 1) || a.rank - b.rank) // sketches behind cards
    order.forEach(({ n, i }, rank) => {
      const z = box.zIndex! + 1 + rank
      if (n.zIndex !== z) nodes[i] = { ...n, zIndex: z }
    })
  }
}

/** Show a board from the server's state, keeping React Flow's measurements for unchanged cards. */
function applyBoard(state: PrimerState & { file?: string; root?: string }, boardId: string) {
  const board = state.boards.find(b => b.id === boardId && !b.archived) ?? state.boards.find(b => !b.archived)!
  wantedBoard = board.id
  const s = useStore.getState()
  const local = new Map(s.nodes.map((n) => [n.id, n]))
  const editing = board.id === s.boardId && s.editingId ? local.get(s.editingId) : undefined
  const nodes = board.nodes.map((n) => {
    const mine = local.get(n.id)
    if (mine && n.id === editing?.id) return mine // don't yank a card out from under the cursor
    if (mine && json(mine as StoredNode) === json(n)) return mine
    // A box's AGENTS.md can't be deleted (an empty one is fine), nor moved to another box.
    const fixed = n.type === 'file' && n.data.guide ? { deletable: false } : {}
    return { ...n, ...fixed, measured: mine?.measured, selected: mine?.selected, zIndex: mine?.zIndex } as AppNode
  })
  if (editing && !nodes.some((n) => n.id === editing.id)) nodes.push(editing)
  restack(nodes, local)
  // What changed on the server since it was last seen (an agent, git, Finder) goes into the undo
  // history, so ⌘Z only undoes the person's own steps. Another canvas starts a fresh history.
  if (board.id !== s.boardId) {
    if (hasDraft()) return
    s.clearHistory()
    restoreTabs(board.id, nodes)
  } else {
    // A board that went without the person deleting it here: its folder was deleted (Finder)
    const ids = new Set(board.nodes.map((n) => n.id))
    const gone = s.nodes.filter((n) => n.type === 'primer' && !ids.has(n.id) && synced.has(n.id))
    if (gone.length === 1 && gone[0]!.type === 'primer') s.showToast(`“${gone[0]!.data.title || 'Untitled'}” is gone: its folder was deleted`)
    else if (gone.length > 1) s.showToast(`${gone.length} boards are gone: their folders were deleted`)
    const now = new Map(nodes.map((n) => [n.id, n]))
    const changed = new Map<string, AppNode | null>()
    for (const n of board.nodes) {
      const saved = synced.get(n.id)
      if (saved === json(n)) continue
      // A freshly written note acquires its file's mtime on refresh. Treating that
      // as an agent addition puts it into every undo step, even before the paste.
      // The same for one the person changed here (a pin): the file writer may also have trimmed its text.
      if (n.type === 'idea' && saved && sameSavedNote(json(n), saved)) continue
      changed.set(n.id, now.get(n.id) ?? null)
    }
    for (const id of synced.keys()) if (!now.has(id)) changed.set(id, null)
    s.rebaseHistory(changed)
  }
  applyingRemote = true
  useStore.setState({
    nodes,
    boards: state.boards.map((b) => ({ id: b.id, name: b.name, archived: b.archived })),
    boardId: board.id,
    dataFile: state.file ?? s.dataFile,
    root: state.root ?? s.root,
    loaded: true,
    offline: false,
  })
  applyingRemote = false
  seeNewBoards()
  // An incoming edit was deliberately hidden under the cursor. Keep comparing
  // against what the person actually saw until they save or leave the field.
  const base = editing?.type === 'idea' ? synced.get(editing.id) : undefined
  synced = new Map(board.nodes.map((n) => [n.id, json(n)]))
  if (editing && base && synced.get(editing.id) !== base) {
    synced.set(editing.id, base)
    refreshAfterSave = true
  }
  version = state.version
  localStorage.setItem(LAST_BOARD_KEY, board.id)
}

let refreshSeq = 0
let refreshAfterSave = false
/** The board the person asked for last; background refreshes show this one, never an older choice. */
let wantedBoard = ''
/** Reload from the server. Only the latest call applies, so a slow refresh can't undo a board switch. */
async function refresh(boardId?: string) {
  if (saveFailed) return
  if (boardId) wantedBoard = boardId
  const seq = ++refreshSeq
  const edits = localEdits
  const requested = wantedBoard || useStore.getState().boardId
  const state = await api<PrimerState & { file: string; root: string }>('/state?canvas=' + encodeURIComponent(requested))
  if (seq !== refreshSeq || saveFailed) return
  // The person changed something meanwhile (an Undo, a move): their pending save refreshes again.
  if (edits !== localEdits && !boardId) return
  refreshAfterSave = false
  applyBoard(state, requested)
}

/** Save the open board's changed cards. */
export function flush(): Promise<void> {
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = null
  if (inflight) return inflight.then(flush)
  const { nodes, boardId, loaded } = useStore.getState()
  if (!loaded) return Promise.resolve()
  const upserts = nodes.map((n) => storedFields(n as StoredNode)).filter((n) => synced.get(n.id) !== JSON.stringify(n))
  const ids = new Set(nodes.map((n) => n.id))
  const removes = [...synced.keys()].filter((id) => !ids.has(id))
  if (!upserts.length && !removes.length) {
    saveFailed = false
    if (refreshAfterSave || announced > version) return refresh()
    return Promise.resolve()
  }

  const editsAtSave = localEdits
  const branchEdits: string[] = []
  const bases: Record<string, string> = Object.create(null)
  for (const n of upserts) {
    const prior = synced.get(n.id)
    if (n.type === 'idea' && prior) {
      const saved = JSON.parse(prior).data
      bases[n.id] = saved.text
      if (JSON.stringify(saved.branchFrom) !== JSON.stringify(n.data.branchFrom)) branchEdits.push(n.id)
    }
  }
  inflight = api<{ version: number; copies?: StoredNode[]; diverged?: boolean }>('/patch', { boardId, upserts, removes, bases, branchEdits })
    .then(async (res) => {
      const editedMeanwhile = editsAtSave !== localEdits
      const confirmed = new Set(res.copies?.map((n) => n.id))
      if (upserts.some((n) => n.type === 'file' && n.data.copyFrom && !confirmed.has(n.id))) {
        throw new Error('Pelota did not confirm the file copies. Restart the server and try again.')
      }
      if (saveFailed) useStore.setState({ offline: false })
      saveFailed = false
      confirmDrafts(upserts)
      for (const n of upserts) synced.set(n.id, JSON.stringify(n))
      // Keep the server-assigned filenames in existing undo steps, without adding
      // a duplicate to steps before the paste or reviving one already undone.
      if (res.copies?.length) {
        const files = new Map(res.copies.map((n) => [n.id, n]))
        for (const file of res.copies) synced.set(file.id, json(file))
        const resolve = (list: AppNode[]) => list.map((n) => {
          const file = files.get(n.id)
          return n.type === 'file' && file?.type === 'file' ? { ...n, data: file.data } : n
        })
        useStore.setState((s) => ({ nodes: resolve(s.nodes), history: s.history.map(resolve), future: s.future.map(resolve) }))
      }
      for (const id of removes) synced.delete(id)
      const missed = res.version > version + 1 // someone else (an agent) wrote in between
      version = res.version
      // A board's own save can change it on the server too (a new board's folder, a workspace
      // renamed with its title): show that.
      // An Undo or another paste may already be queued, even when its timer has
      // fired and is waiting for this request. Don't reload over those changes.
      if (missed || res.diverged || upserts.some((n) => n.type === 'primer')) refreshAfterSave = true
      if (refreshAfterSave && !editedMeanwhile) await refresh()
    })
    .catch((e: unknown) => {
      saveFailed = true
      useStore.setState({ offline: true })
      const message = e instanceof Error ? e.message : 'error'
      useStore.getState().showToast(message === NOT_RUNNING ? message : `Couldn't save: ${message}`, { tone: 'error' })
    })
    .finally(() => {
      inflight = null
      if (announced > version && !saveTimer && editsAtSave === localEdits) void refresh()
    })
  return inflight
}

/** Pick up agents' changes when the person isn't mid-edit. */
async function poll() {
  try {
    const wasLive = live
    const { version: v } = await api<{ version: number }>('/version')
    // With the stream up, its own reconnecting says the server is back; this look is only for versions
    if (saveFailed && !saveTimer && !inflight) return flush()
    if (!wasLive && useStore.getState().offline) useStore.setState({ offline: false })
    announced = Math.max(announced, v) // a save that's pending picks it up when it finishes
    if (v > version && !saveTimer && !inflight) await refresh()
  } catch {
    useStore.setState({ offline: true })
  }
}

/** Whether the server's event stream is connected (then polling stays quiet). */
let live = false
function listen() {
  if (typeof EventSource === 'undefined') return
  const events = new EventSource('/api/events')
  events.onopen = () => {
    live = true
    if (!saveFailed && useStore.getState().offline) useStore.setState({ offline: false })
  }
  events.onmessage = (e) => {
    const v = (JSON.parse(e.data as string) as { version: number }).version
    announced = Math.max(announced, v)
    if (v > version && !saveTimer && !inflight) void refresh()
  }
  events.onerror = () => {
    live = false // EventSource reconnects by itself; polling covers the gap
  }
}

export async function startSync() {
  const last = localStorage.getItem(LAST_BOARD_KEY) ?? ''
  const load = () => api<PrimerState & { file: string; root: string }>('/state?canvas=' + encodeURIComponent(last))
  let state = await load()
  if (await recoverDrafts(state, patch => api('/patch', patch), () => api<PrimerState>('/state'))) state = await load()
  applyBoard(state, last)
  // One card is enough to point an agent at. Mixed boards have no single target.
  // Serialize changes so a slow request can't overwrite a newer selection.
  let sentSelection: string | undefined
  let sending = Promise.resolve()
  const publishSelection = () => {
    const cards = useStore.getState().nodes.filter((n) => n.selected)
    const parent = cards[0]?.parentId
    const box = parent && cards.every((n) => n.parentId === parent) ? parent : null
    const ids = box ? cards.map((n) => n.id).sort() : []
    const key = JSON.stringify([box, ids])
    if (key === sentSelection) return
    sentSelection = key
    sending = sending.then(async () => {
      if (key !== sentSelection) return
      try {
        await api('/selection', { box, ids })
      } catch {
        if (key === sentSelection) sentSelection = undefined
      }
    })
  }
  publishSelection()
  useStore.subscribe((s, prev) => {
    if (s.nodes !== prev.nodes) publishSelection()
  })
  addEventListener('pagehide', () => {
    sentSelection = undefined
    navigator.sendBeacon('/api/selection', new Blob([JSON.stringify({ box: null, ids: [] })], { type: 'application/json' }))
  })
  addEventListener('pageshow', publishSelection)
  useStore.subscribe((s, prev) => {
    if (prev.editingId && !s.editingId && refreshAfterSave && !applyingRemote) void flush()
    if (s.nodes === prev.nodes || applyingRemote || !s.loaded) return
    trackDraft(s.nodes, s.editingId, synced)
    localEdits++
    seeOwnEdits(s.nodes, prev.nodes)
    seeNewBoards()
    // Wait for a pause, but never more than a second: a canvas that keeps changing still saves.
    if (saveTimer && Date.now() - pendingSince > MAX_SAVE_WAIT_MS) return
    if (!saveTimer) pendingSince = Date.now()
    else clearTimeout(saveTimer)
    saveTimer = setTimeout(() => void flush(), SAVE_DELAY_MS)
  })
  listen()
  // WebKit can suspend the event stream while the Mac sleeps or the window is hidden.
  window.addEventListener('pelota-resume', () => void poll())
  // With the stream up, still look now and then: a version it never announced would otherwise wait for a reload
  let ticks = 0
  setInterval(() => {
    if (!live || ++ticks % LIVE_POLL_EVERY === 0) void poll()
  }, POLL_MS)
  // The desktop host keeps the local server alive until edits are confirmed.
  Object.assign(window, {
    async saveCanvasBeforeQuit() {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
      await flush()
      const { nodes, loaded } = useStore.getState()
      if (!await saveDocuments() || hasDraft()) return false
      return !loaded || (nodes.length === synced.size && nodes.every(n => synced.get(n.id) === json(n as StoredNode)))
    },
  })
  window.addEventListener('beforeunload', () => void flush())
}

// ---------- Boards ----------

export async function switchBoard(id: string) {
  if (!await saveDocuments()) return
  await flush()
  if (saveFailed) return
  if (hasDraft()) return useStore.getState().showToast('Save or close the project file first.')
  useStore.setState({ editingId: null, openFileId: null, tool: 'select', toast: null })
  await refresh(id)
}

/** A local editor can only navigate to an existing board. Never import an arbitrary folder. */
export async function openProject(folder: string) {
  const state = await api<PrimerState>('/state')
  for (const canvas of state.boards) {
    const box = canvas.nodes.find(n => n.type === 'primer' && !n.data.missing && n.data.folder === folder)
    if (!box) continue
    const current = useStore.getState()
    if (hasDraft() || current.openFileId || current.editingId || current.tool === 'pencil') {
      throw new Error('Finish editing, then open this project again.')
    }
    if (canvas.id !== current.boardId) {
      await flush()
      if (useStore.getState().offline) throw new Error('Couldn’t save the current canvas. Try again.')
      if (canvas.archived) await api('/boards', { op: 'archive', id: canvas.id, archived: false })
      await switchBoard(canvas.id)
    }
    return box.id
  }
  throw new Error('Drop this project folder onto the canvas to link its board.')
}

export async function newBoard() {
  if (hasDraft()) return useStore.getState().showToast('Save or close the project file first.')
  await flush()
  if (saveFailed) return
  const id = crypto.randomUUID()
  await api('/boards', { op: 'create', id, name: nextBoardName(useStore.getState().boards) })
  useStore.setState({ freshBoardId: id })
  await switchBoard(id)
}

let renameTimer: ReturnType<typeof setTimeout> | null = null
let renaming: { id: string; name: string } | null = null
export function renameBoard(name: string) {
  const { boardId, boards } = useStore.getState()
  useStore.setState({ boards: boards.map((b) => (b.id === boardId ? { ...b, name } : b)) })
  renaming = { id: boardId, name }
  if (renameTimer) clearTimeout(renameTimer)
  renameTimer = setTimeout(saveBoardName, SAVE_DELAY_MS)
}
/** Save a canvas name still waiting to be sent, now: when its field is left, so a reload right after can't lose it. */
export function saveBoardName() {
  if (renameTimer) clearTimeout(renameTimer)
  renameTimer = null
  const r = renaming
  renaming = null
  if (r) void api('/boards', { op: 'rename', id: r.id, name: r.name })
}

export async function setCanvasArchived(id: string, archived: boolean) {
  const store = useStore.getState()
  if (hasDraft()) return store.showToast('Save or close the project file first.')
  try {
    await flush()
    if (saveFailed) return
    const next = archived ? (store.boardId === id ? store.boards.find(b => !b.archived && b.id !== id)?.id : store.boardId) : id
    if (!next) return
    await api('/boards', { op: 'archive', id, archived })
    if (next === store.boardId) await refresh(next)
    else await switchBoard(next)
    if (archived) store.showToast('Canvas archived', { action: { label: 'Restore', run: () => void setCanvasArchived(id, false) } })
  } catch (e) {
    store.showToast(e instanceof Error ? e.message : 'Couldn’t update this canvas.', { tone: 'error' })
  }
}

/** Delete a canvas (the open one by default). Its boards' folders stay where they are. */
export async function deleteBoard(id = useStore.getState().boardId) {
  const { boardId, boards: all, showToast } = useStore.getState()
  if (hasDraft() && id === boardId) return showToast('Save or close the project file first.')
  const boards = all.filter(b => !b.archived)
  if (boards.length < 2 || !boards.some((b) => b.id === id)) return
  if (id !== boardId) {
    await api('/boards', { op: 'delete', id })
    return refresh(boardId)
  }
  const at = boards.findIndex((b) => b.id === id)
  const next = boards[at > 0 ? at - 1 : 1]!
  await api('/boards', { op: 'delete', id })
  synced = new Map()
  useStore.setState({ nodes: [] })
  await refresh(next.id)
}

// ---------- Box operations that only the server changes (agents write these too) ----------

/** Open a local agent (Claude Code, Codex, OpenCode) on a box; links a folder first if needed. */
export async function launchOnBox(agent: string, box: string) {
  await flush()
  const r = await api<{ folder: string; linked: boolean; connected?: boolean }>('/launch', { agent, box })
  if (r.linked) await refresh()
  return r
}

/** Pick a different folder for a box (native picker). False if the person cancelled. */
export async function chooseFolder(box: string) {
  await flush()
  const r = await api<{ folder: string | null; how: 'shown' | 'moved' | null }>('/box', { op: 'choose-folder', box })
  if (r.folder) await refresh()
  return r.folder ? { folder: r.folder, how: r.how! } : null
}

/** A folder dropped on the canvas: becomes a board there. Null if it couldn't be found and the person cancelled. */
export async function dropFolder(name: string, entries: string[], at: { x: number; y: number }) {
  await flush()
  const { dropped } = await api<{ dropped: { box: string; folder: string; existed: boolean; canvas?: string; archived?: boolean } | null }>('/drop-folder', { name, entries, canvas: useStore.getState().boardId, ...at })
  if (dropped?.canvas && dropped.canvas !== useStore.getState().boardId) {
    if (saveFailed || hasDraft()) throw new Error('Save your changes before switching canvases.')
    if (dropped.archived) await api('/boards', { op: 'archive', id: dropped.canvas, archived: false })
    await switchBoard(dropped.canvas)
  } else if (dropped) await refresh()
  return dropped
}

/** Try a sample board: a tiny project with a task left on its board (server/sample.ts), centred on `at`. */
export async function trySample(at: { x: number; y: number }) {
  await flush()
  const r = await api<{ box: string; existed: boolean }>('/sample', { canvas: useStore.getState().boardId, ...at })
  await refresh()
  return r
}

export async function openEditor(target: { box: string; pick?: string; editor?: 'VS Code' | 'Cursor' }) {
  await flush()
  await api('/editor', target)
}

export const revealFolder = (box: string) => api('/box', { op: 'reveal-folder', box })

/** Whether a board is in git: not a repository, committed, kept out by the switch or by a .gitignore, or not committed yet. */
export type GitState = 'none' | 'error' | 'tracked' | 'excluded' | 'ignored' | 'untracked'
export const boardGit = (box: string) => api<{ state: GitState }>(`/git?box=${encodeURIComponent(box)}`).then((r) => r.state)
/** Keep the board out of git on this Mac, or let it in again. Pelota never commits it. */
export const keepOutOfGit = (box: string, keepOut: boolean) => api<{ state: GitState }>('/git', { box, keepOut }).then((r) => r.state)
/** Show a card's file in Finder, selected. */
export const revealFile = (id: string) => api('/reveal', { id })
/** Open a file card in its own app. */
export const openFile = (id: string) => api('/open', { id })

// ---------- Files ----------

/** Save pending edits, then pick up what the server just wrote (a new file appears). */
// ---------- The archive ----------

export type Archived = { file: string; kind: string; name: string; text?: string; by?: string; at?: string; archived: string }

/** A board's archived cards (pelota/archive/), the latest first. */
export const archiveList = (box: string) => api<{ notes: Archived[] }>(`/archive?box=${encodeURIComponent(box)}`).then((r) => r.notes)

/** Bring an archived card back onto its board. Your own doing, so it isn't marked as a change. */
export async function bringBack(box: string, file: string) {
  const { id } = await api<{ id: string | null }>('/archive', { op: 'restore', box, file })
  await reload()
  if (id) useStore.getState().markSeen(box, [id])
}

/**
 * Archive cards: they leave the board and are kept in its pelota/archive/ folder. The toast's
 * Undo brings them back.
 */
export async function archiveCards(ids: string[]) {
  const store = useStore.getState()
  const boxOf = new Map(store.nodes.filter((n) => ids.includes(n.id) && n.parentId).map((n) => [n.id, n.parentId!]))
  try {
    await flush()
    const { archived } = await api<{ archived: { box: string; file: string }[] }>('/archive', { op: 'archive', ids })
    await refresh()
    for (const [id, box] of boxOf) useStore.getState().markSeen(box, [id])
    store.showToast(ids.length === 1 ? 'Archived' : `Archived ${ids.length} cards`, {
      action: {
        label: 'Undo',
        run: () =>
          void (async () => {
            for (const d of archived) await bringBack(d.box, d.file)
          })().catch((e: Error) => useStore.getState().showToast(e.message, { tone: 'error' })),
      },
    })
  } catch (e) {
    store.showToast(e instanceof Error ? e.message : "Couldn't archive that", { tone: 'error' })
  }
}

export async function reload() {
  await flush()
  await refresh()
}

export type NewFile = {
  box: string
  name: string
  kind: 'text' | 'image' | 'other'
  text?: string
  base64?: string
  position?: { x: number; y: number }
  size?: { w: number; h: number }
}

export async function addFile(file: NewFile): Promise<string> {
  await flush()
  const { node } = await api<{ node: { id: string } }>('/files', file)
  await refresh()
  seeFile(node.id)
  return node.id
}

export const readFileText = (id: string) => api<{ text: string }>(`/files/text?id=${encodeURIComponent(id)}`).then((r) => r.text)
export async function saveFileText(id: string, text: string) {
  await api('/files/text', { id, text })
  await refresh()
  seeFile(id)
}
export async function renameFile(id: string, name: string) {
  await api('/files/rename', { id, name })
  await reload()
  seeFile(id)
}

// For the end-to-end tests, like primerStore: what the canvas knows of the server's versions
if (import.meta.env.DEV) (window as unknown as { primerSync: () => object }).primerSync = () => ({ version, announced, saving: !!saveTimer, inflight: !!inflight, localEdits, refreshSeq, refreshAfterSave, live })
