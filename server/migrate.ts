// Pelota was called Primer. Moving Primer's data to Pelota's places, once.
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** Does this index hold any board? (An index Pelota made before moving Primer's data has none.) */
function hasBoxes(index: string): boolean {
  try {
    const data = JSON.parse(readFileSync(index, 'utf8')) as { canvases?: { boxes?: unknown[] }[] }
    return (data.canvases ?? []).some((c) => (c.boxes ?? []).length > 0)
  } catch {
    return existsSync(index) // unreadable: leave it alone
  }
}

/**
 * Move Primer's data along: ~/.primer becomes ~/.pelota (its primer.json, pelota.json), and
 * ~/Primer, where boards without a project folder live, becomes ~/Pelota, with the index pointing
 * there. Each board's primer/ folder is renamed when it's first read (`adoptPrimerFolder` in
 * folders.ts). Does nothing if ~/.pelota already has boards; an ~/.pelota with none (made before
 * this ran) is replaced. Returns whether it moved anything.
 */
export function homeFromPrimer(home = homedir()): boolean {
  const oldHome = join(home, '.primer')
  const newHome = join(home, '.pelota')
  const index = join(newHome, 'pelota.json')
  if (!existsSync(oldHome) || hasBoxes(index)) return false
  try {
    if (existsSync(newHome)) rmSync(newHome, { recursive: true })
    renameSync(oldHome, newHome)
  } catch {
    return false // another process got there first, or it can't be moved: use whatever is there
  }
  const oldIndex = join(newHome, 'primer.json')
  if (existsSync(oldIndex) && !existsSync(index)) renameSync(oldIndex, index)
  const oldWs = join(home, 'Primer')
  const newWs = join(home, 'Pelota')
  if (!process.env.PELOTA_WORKSPACES && existsSync(oldWs) && !existsSync(newWs)) {
    try {
      renameSync(oldWs, newWs)
      if (existsSync(index)) {
        const quoted = (p: string) => JSON.stringify(p + '/').slice(0, -1)
        writeFileSync(index, readFileSync(index, 'utf8').replaceAll(quoted(oldWs), quoted(newWs)))
      }
    } catch {
      // ~/Primer stays: its boards keep working where they are
    }
  }
  return true
}
