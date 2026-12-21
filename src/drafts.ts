import type { PrimerState, StoredNode } from './model'
import type { AppNode } from './types'

type Draft = {
  id: string
  box: string
  position: { x: number; y: number }
  text: string
  branchFrom?: string | string[]
  base?: string
}

// A window owns its drafts until it exits, including when the renderer crashes.
// A second window must never replay text that's still being typed.
const prefix = 'pelota.draft.'
const owner = prefix + crypto.randomUUID()
const pending = new Map<string, Draft>()

function store(key: string, draft?: Draft) {
  try {
    if (draft) localStorage.setItem(key, JSON.stringify(draft))
    else localStorage.removeItem(key)
  } catch {
    // Storage may be disabled or full. The normal file save still runs.
  }
}

export function trackDraft(nodes: AppNode[], editing: string | null, synced: Map<string, string>) {
  if (!navigator.locks || (!editing && !pending.size)) return
  const removed = new Set(pending.keys())
  for (const n of nodes) {
    removed.delete(n.id)
    if (n.type !== 'idea' || !n.parentId || (n.id !== editing && !pending.has(n.id))) continue
    const text = n.data.text
    if (pending.get(n.id)?.text === text) continue
    const saved = synced.get(n.id)
    const base: string | undefined = saved ? JSON.parse(saved).data.text : undefined
    if (!text.trim() || text === base) {
      if (pending.delete(n.id)) store(owner + ':' + n.id)
      continue
    }
    const draft = { id: n.id, box: n.parentId, position: n.position, text, base, branchFrom: n.data.branchFrom }
    pending.set(n.id, draft)
    store(owner + ':' + n.id, draft)
  }
  for (const id of removed) {
    pending.delete(id)
    store(owner + ':' + id)
  }
}

// A response for an earlier keystroke must not discard the next one.
export function confirmDrafts(saved: StoredNode[]) {
  if (!pending.size) return
  for (const n of saved) {
    const draft = pending.get(n.id)
    if (!draft || n.type !== 'idea') continue
    if (draft.text === n.data.text) {
      pending.delete(n.id)
      store(owner + ':' + n.id)
    } else {
      draft.base = n.data.text
      store(owner + ':' + n.id, draft)
    }
  }
}

function parseDraft(raw: string): Draft | undefined {
  try {
    const d = JSON.parse(raw) as Draft
    if (typeof d?.id === 'string' && typeof d.box === 'string' &&
        typeof d.text === 'string' && d.text.trim() &&
        (d.branchFrom === undefined || typeof d.branchFrom === 'string' || (Array.isArray(d.branchFrom) && d.branchFrom.every(id => typeof id === 'string'))) &&
        (d.base === undefined || typeof d.base === 'string') &&
        Number.isFinite(d.position?.x) && Number.isFinite(d.position?.y)) return d
  } catch {
    // Ignore a damaged entry without blocking other drafts.
  }
}

export async function recoverDrafts(state: PrimerState, save: (patch: unknown) => Promise<unknown>, loadAll: () => Promise<PrimerState>) {
  if (!navigator.locks) return false
  let changed = false
  try {
    void navigator.locks.request(owner, () => new Promise<void>(() => {})).catch(() => {})
    for (const key of Object.keys(localStorage).filter(k => k.startsWith(prefix))) {
      await navigator.locks.request(key.split(':')[0]!, { ifAvailable: true }, async lock => {
        if (!lock) return
        const raw = localStorage.getItem(key)
        if (!raw) return
        const draft = parseDraft(raw)
        if (!draft) return store(key)
        const { id, box, position, text, base } = draft
        if (!state.boards.some(b => b.nodes.some(n => n.id === box))) state = await loadAll()
        const board = state.boards.find(b => b.nodes.some(n => n.id === box && n.type === 'primer' && !n.data.missing))
        if (!board) return
        const old = board.nodes.find(n => n.id === id)
        if (old && (old.type !== 'idea' || old.parentId !== box)) return
        // Never recreate a deleted note or move one back from another board.
        if ((!old && base !== undefined) || (old?.type === 'idea' && old.data.text.trim() === text.trim())) {
          store(key)
          return
        }
        const branchFrom = old?.type === 'idea' ? old.data.branchFrom : draft.branchFrom
        const note = { id, type: 'idea', parentId: box, position: old?.position ?? position,
          data: { text, ...(branchFrom ? { branchFrom } : {}), ...(old?.type === 'idea' && old.data.pinned ? { pinned: true } : {}) } }
        await save({ boardId: board.id, upserts: [note], removes: [], bases: { [id]: base ?? '' } })
        changed = true
        store(key)
      })
    }
  } catch {
    // Keep unconfirmed drafts for the next launch.
  }
  return changed
}
