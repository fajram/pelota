// Keeps the canvas in sync with Primer's data file (via the local API), both ways:
// - the person's edits are saved shortly after they happen (only the cards that changed);
// - agents' changes (made through the MCP server) appear on the canvas within a couple of seconds.
import { AGENTS_MD, nextBoardName, storedFields, type PrimerState, type StoredNode } from './model'
import { useStore } from './store'
import type { AppNode } from './types'

const SAVE_DELAY_MS = 300
const POLL_MS = 1500
const LAST_BOARD_KEY = 'primer-last-board'

/** What the server has for each card of the open board (stored fields as JSON). */
let synced = new Map<string, string>()
let version = 0
let saveTimer: ReturnType<typeof setTimeout> | null = null
let inflight: Promise<void> | null = null
let applyingRemote = false

const json = (n: StoredNode) => JSON.stringify(storedFields(n))

export async function api<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const data = (await res.json().catch(() => ({}))) as T & { error?: string }
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`)
  return data
}

/** Show a board from the server's state, keeping React Flow's measurements for unchanged cards. */
function applyBoard(state: PrimerState & { file?: string; root?: string }, boardId: string) {
  const board = state.boards.find((b) => b.id === boardId) ?? state.boards[0]!
  const s = useStore.getState()
  const local = new Map(s.nodes.map((n) => [n.id, n]))
  const editing = s.editingId ? local.get(s.editingId) : undefined
  const nodes = board.nodes.map((n) => {
    const mine = local.get(n.id)
    if (mine && n.id === editing?.id) return mine // don't yank a card out from under the cursor
    if (mine && json(mine as StoredNode) === json(n)) return mine
    // A box's AGENTS.md can't be deleted (an empty one is fine).
    const fixed = n.type === 'file' && n.data.name === AGENTS_MD ? { deletable: false } : {}
    return { ...n, ...fixed, measured: mine?.measured, selected: mine?.selected, zIndex: mine?.zIndex } as AppNode
  })
  if (editing && !nodes.some((n) => n.id === editing.id)) nodes.push(editing)
  applyingRemote = true
  useStore.setState({
    nodes,
    boards: state.boards.map((b) => ({ id: b.id, name: b.name })),
    boardId: board.id,
    dataFile: state.file ?? s.dataFile,
    root: state.root ?? s.root,
    loaded: true,
    offline: false,
  })
  applyingRemote = false
  synced = new Map(board.nodes.map((n) => [n.id, json(n)]))
  version = state.version
  localStorage.setItem(LAST_BOARD_KEY, board.id)
}

let refreshSeq = 0
/** The board the person asked for last; background refreshes show this one, never an older choice. */
let wantedBoard = ''
/** Reload from the server. Only the latest call applies, so a slow refresh can't undo a board switch. */
async function refresh(boardId?: string) {
  if (boardId) wantedBoard = boardId
  const seq = ++refreshSeq
  const state = await api<PrimerState & { file: string; root: string }>('/state')
  if (seq === refreshSeq) applyBoard(state, wantedBoard || useStore.getState().boardId)
}

/** Save the open board's changed cards. */
function flush(): Promise<void> {
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = null
  if (inflight) return inflight.then(flush)
  const { nodes, boardId, loaded } = useStore.getState()
  if (!loaded) return Promise.resolve()
  const upserts = nodes.map((n) => storedFields(n as StoredNode)).filter((n) => synced.get(n.id) !== JSON.stringify(n))
  const ids = new Set(nodes.map((n) => n.id))
  const removes = [...synced.keys()].filter((id) => !ids.has(id))
  if (!upserts.length && !removes.length) return Promise.resolve()

  inflight = api<{ version: number }>('/patch', { boardId, upserts, removes })
    .then(async (res) => {
      for (const n of upserts) synced.set(n.id, JSON.stringify(n))
      for (const id of removes) synced.delete(id)
      const missed = res.version > version + 1 // someone else (an agent) wrote in between
      version = res.version
      if (missed) await refresh()
    })
    .catch((e: unknown) => {
      useStore.setState({ offline: true })
      useStore.getState().showToast(`Couldn't save: ${e instanceof Error ? e.message : 'error'}`, { tone: 'error' })
    })
    .finally(() => {
      inflight = null
    })
  return inflight
}

/** Pick up agents' changes when the person isn't mid-edit. */
async function poll() {
  try {
    const { version: v } = await api<{ version: number }>('/version')
    if (useStore.getState().offline) useStore.setState({ offline: false })
    if (v > version && !saveTimer && !inflight) await refresh()
  } catch {
    useStore.setState({ offline: true })
  }
}

export async function startSync() {
  const state = await api<PrimerState & { file: string; root: string }>('/state')
  const last = localStorage.getItem(LAST_BOARD_KEY)
  wantedBoard = state.boards.some((b) => b.id === last) ? last! : state.boards[0]!.id
  applyBoard(state, wantedBoard)
  useStore.subscribe((s, prev) => {
    if (s.nodes === prev.nodes || applyingRemote || !s.loaded) return
    if (saveTimer) clearTimeout(saveTimer)
    saveTimer = setTimeout(() => void flush(), SAVE_DELAY_MS)
  })
  setInterval(() => void poll(), POLL_MS)
  window.addEventListener('beforeunload', () => void flush())
}

// ---------- Boards ----------

export async function switchBoard(id: string) {
  await flush()
  useStore.setState({ editingId: null, openFileId: null, tool: 'select', toast: null })
  await refresh(id)
}

export async function newBoard() {
  await flush()
  const id = crypto.randomUUID()
  await api('/boards', { op: 'create', id, name: nextBoardName(useStore.getState().boards) })
  useStore.setState({ freshBoardId: id })
  await switchBoard(id)
}

let renameTimer: ReturnType<typeof setTimeout> | null = null
export function renameBoard(name: string) {
  const { boardId, boards } = useStore.getState()
  useStore.setState({ boards: boards.map((b) => (b.id === boardId ? { ...b, name } : b)) })
  if (renameTimer) clearTimeout(renameTimer)
  renameTimer = setTimeout(() => void api('/boards', { op: 'rename', id: boardId, name }), SAVE_DELAY_MS)
}

export async function deleteBoard() {
  const { boardId, boards } = useStore.getState()
  if (boards.length < 2) return
  const next = boards[Math.max(0, boards.findIndex((b) => b.id === boardId) - 1)]!
  if (next.id === boardId) return
  await api('/boards', { op: 'delete', id: boardId })
  synced = new Map()
  useStore.setState({ nodes: [] })
  await refresh(next.id)
}

// ---------- Box operations that only the server changes (agents write these too) ----------

export async function unlinkFolder(box: string, folder: string) {
  await api('/box', { op: 'unlink-folder', box, folder })
  await refresh()
}

/** Open a local agent (Claude Code, Codex, Cursor) on a box; links a folder first if needed. */
export async function launchOnBox(agent: string, box: string) {
  await flush()
  const r = await api<{ folder: string; linked: boolean }>('/launch', { agent, box })
  if (r.linked) await refresh()
  return r
}

/** Pick a different folder for a box (native picker). False if the person cancelled. */
export async function chooseFolder(box: string) {
  await flush()
  const r = await api<{ folder: string | null }>('/box', { op: 'choose-folder', box })
  if (r.folder) await refresh()
  return !!r.folder
}

export const revealFolder = (box: string, folder: string) => api('/box', { op: 'reveal-folder', box, folder })

// ---------- Files ----------

/** Save pending edits, then pick up what the server just wrote (a new file appears). */
export async function reload() {
  await flush()
  await refresh()
}

export type NewFile = {
  box: string
  name: string
  kind: 'text' | 'image'
  text?: string
  base64?: string
  position?: { x: number; y: number }
  size?: { w: number; h: number }
}

export async function addFile(file: NewFile): Promise<string> {
  await flush()
  const { node } = await api<{ node: { id: string } }>('/files', file)
  await refresh()
  return node.id
}

export const readFileText = (id: string) => api<{ text: string }>(`/files/text?id=${encodeURIComponent(id)}`).then((r) => r.text)
export const saveFileText = (id: string, text: string) => api('/files/text', { id, text })
export async function renameFile(id: string, name: string) {
  await api('/files/rename', { id, name })
  await reload()
}
