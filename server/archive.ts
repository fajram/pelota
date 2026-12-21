// The archive: an archived card leaves the board and is kept in the board's folder,
// pelota/archive/, where search still finds it and the canvas can bring it back. Agents archive
// finished post-its (archive_note) so a board holds what's current, not everything that ever
// happened; the person can archive any card but the board's AGENTS.md.
import { allBoxes, type PrimerState, type StoredNode } from '../src/model.ts'
import { mutate, readState } from './db.ts'
import { archiveCard, archiveNote, archivedCards, locsOf, restoreArchived, type Archived } from './folders.ts'
import { findBox, PrimerError } from './ops.ts'

/** Told to an agent that tries to archive or remove a pinned post-it. */
export const PINNED = "The person pinned that post-it, so it stays on the board. If it's finished or wrong, tell them and let them unpin it."

const cardOn = (state: PrimerState, id: string) => {
  const node = state.boards.flatMap((b) => b.nodes).find((n) => n.id === id)
  const ref = node && allBoxes(state).find((r) => r.box.id === node.parentId)
  if (!node || !ref || node.type === 'primer' || node.type === 'heading') throw new PrimerError(`No card with id "${id}" to archive. Call get_board to see the board's post-its and their ids.`)
  return { node: node as Exclude<StoredNode, { type: 'primer' | 'heading' }>, ref }
}

/**
 * Archive cards: each one's file moves to pelota/archive/ and its card leaves the board. Returns
 * where each went. An agent archives post-its only, and not ones the person pinned.
 */
export function archiveCards(ids: string[], who: 'person' | 'agent' = 'person', scope?: string): { box: string; file: string }[] {
  return mutate((s) => {
    const out: { box: string; file: string }[] = []
    for (const id of ids) {
      const { node, ref } = cardOn(s, id)
      const loc = locsOf(s).get(id)
      if (who === 'agent' && node.type !== 'idea') throw new PrimerError('Only post-its can be archived with archive_note. The person archives other cards on the canvas.')
      if (who === 'agent' && node.data.pinned) throw new PrimerError(PINNED)
      if (node.type === 'file' && node.data.guide) throw new PrimerError(`${node.data.name} is the board's instructions and stays on it.`)
      if (ref.box.data.missing || ref.box.data.conflict) throw new PrimerError("This board's folder or layout can't be written right now.")
      // One with no file yet has nothing in it: it just goes.
      if (loc) out.push({ box: ref.box.id, file: node.type === 'idea' ? archiveNote(ref.box.data.folder, loc.rel, node.position) : archiveCard(ref.box.data.folder, loc.rel) })
      ref.board.nodes = ref.board.nodes.filter((n) => n !== node)
    }
    return out
  }, scope).result
}

/** Bring an archived card back onto its board, where it sat. Returns its card's id. */
export function bringBack(box: string, file: string, scope?: string): string | undefined {
  const ref = findBox(readState(scope), box)
  const back = restoreArchived(ref.box.data.folder, file)
  // Reading the board again gives the file its card; a post-it is then put where it was (other
  // cards come back with their layout entry).
  return mutate((s) => {
    const id = [...locsOf(s)].find(([, l]) => l.box === ref.box.id && l.rel === back.rel)?.[0]
    const node = id ? s.boards.flatMap((b) => b.nodes).find((n) => n.id === id) : undefined
    if (node && back.x !== undefined && back.y !== undefined) node.position = { x: back.x, y: back.y }
    return id
  }, scope).result
}

/** A board's archived cards, the latest first. */
export const archivedOn = (box: string, scope?: string): Archived[] => archivedCards(findBox(readState(scope), box).box.data.folder)
