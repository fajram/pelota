import { execFile } from 'node:child_process'
import { realpathSync, statSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { join, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import { isCodeFile } from '../src/noteRefs.ts'
import { childrenOf, type PrimerState } from '../src/model.ts'
import { locsOf } from './folders.ts'
import { findBox, PrimerError } from './ops.ts'

export function projectFile(root: string, name: string) {
  try {
    const target = realpathSync(resolve(root, name))
    const rel = relative(root, target)
    if (rel !== '..' && !rel.startsWith('..' + sep) && statSync(target).isFile()) return target
  } catch {
    // A missing or unreadable reference stays plain text.
  }
}

// Only Quick Open needs project paths.
async function projectPaths(root: string) {
  try {
    const { stdout } = await promisify(execFile)('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', '.'], { cwd: root, timeout: 2500, maxBuffer: 4_000_000 })
    return stdout.split('\0').filter(p => p && !p.startsWith('pelota/'))
  } catch {
    const paths: string[] = []
    const queue = ['']
    for (let i = 0; i < queue.length && i < 500 && paths.length < 10000; i++) {
      const dir = queue[i]!
      const entries = await readdir(join(root, dir), { withFileTypes: true }).catch(() => [])
      for (const e of entries) {
        if (e.name.startsWith('.') || ['node_modules', 'pelota', 'dist', 'build'].includes(e.name)) continue
        const path = join(dir, e.name)
        if (e.isDirectory()) queue.push(path)
        else if (e.isFile()) paths.push(path)
      }
    }
    return paths
  }
}

// Recheck the picker list on every open and save. Never follow a symlink to an unlisted file.
export async function pickedFile(folder: string, pick: string) {
  const root = realpathSync(folder)
  if ((await projectPaths(root)).includes(pick) && projectFile(root, pick) === join(root, pick)) return { file: pick }
  throw new PrimerError('This file is no longer available in the project.')
}

export async function noteLinks(state: PrimerState, boxId: string, files?: string[], quick = false) {
  const { box, board } = findBox(state, boxId)
  const cards = new Map<string, string>()
  for (const [id, loc] of locsOf(state)) {
    if (loc.box === box.id && (quick || !isCodeFile(loc.rel))) cards.set(loc.rel, id)
  }
  if (files) {
    return files.flatMap(file => {
      const card = cards.get(file)
      return card ? [{ file, card }] : []
    })
  }
  const choices = childrenOf(board, box.id).flatMap(n => {
    const file = locsOf(state).get(n.id)?.rel
    if (!file || (!quick && isCodeFile(file))) return []
    const title = n.type === 'idea' ? n.data.text.split('\n')[0] : n.type === 'file' ? n.data.name : undefined
    return [{ file, card: n.id, label: title?.trim().slice(0, 80) || file.split('/').pop() }]
  })
  if (!quick) return choices
  return [...choices, ...(await projectPaths(realpathSync(box.data.folder))).filter(file => !cards.has(file)).map(file => ({ file }))]
}
