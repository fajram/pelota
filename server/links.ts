import { execFile } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { promisify } from 'node:util'
import { childrenOf, type PrimerState } from '../src/model.ts'
import { locsOf } from './folders.ts'
import { projectFile } from './lineLinks.ts'
import { findBox } from './ops.ts'

// Only enumerate the project when the person opens the link picker.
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

export async function noteLinks(state: PrimerState, boxId: string, files?: string[]) {
  const { box, board } = findBox(state, boxId)
  const root = realpathSync(box.data.folder)
  const cards = new Map<string, string>()
  for (const [id, loc] of locsOf(state)) {
    if (loc.box === box.id) cards.set(loc.rel, id)
  }
  if (files) {
    return files.flatMap(file => {
      if (!file || file.startsWith('/') || file.split('/').includes('..')) return []
      const target = projectFile(root, file)
      return target ? [{ file, card: cards.get(relative(root, target)) }] : []
    })
  }
  const choices = childrenOf(board, box.id).flatMap(n => {
    const file = locsOf(state).get(n.id)?.rel
    if (!file) return []
    const title = n.type === 'idea' ? n.data.text.split('\n')[0] : n.type === 'file' ? n.data.name : undefined
    return [{ file, card: n.id, label: title?.trim().slice(0, 80) || file.split('/').pop() }]
  })
  return [...choices, ...(await projectPaths(root)).filter(file => !cards.has(file)).map(file => ({ file }))]
}
