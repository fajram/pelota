// What the person has selected on the canvas, so an agent asked to tidy or stack ("these") works on
// just those cards: the canvas sends it as it changes (two or more cards on one board, else none),
// and the MCP server, another process, reads it here.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pelotaHome } from './home.ts'

const file = () => join(pelotaHome(), 'selection.json')

export function writeSelection(box: string | null, ids: string[]) {
  if (!box || ids.length < 2) return rmSync(file(), { force: true })
  mkdirSync(pelotaHome(), { recursive: true })
  writeFileSync(file(), JSON.stringify({ box, ids }))
}

/** The cards selected on this board, when there are two or more. */
export function selectionOn(boxId: string): Set<string> | undefined {
  try {
    const s = JSON.parse(readFileSync(file(), 'utf8')) as { box?: string; ids?: string[] }
    return s.box === boxId && Array.isArray(s.ids) && s.ids.length >= 2 ? new Set(s.ids) : undefined
  } catch {
    return undefined
  }
}
