import { editorAgent } from '../src/editorAgent.ts'
import { createHash } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join, resolve, sep } from 'node:path'
import type { BoxRef } from '../src/model.ts'
import type { Index } from './folders.ts'
import { pelotaHome } from './home.ts'

type Editor = 'VS Code' | 'Cursor'
type Access = 'verified' | 'denied' | 'documents'
type Project = { id: string; folder: string }

function projects() {
  const index: Index = JSON.parse(readFileSync(join(pelotaHome(), 'pelota.json'), 'utf8'))
  return index.canvases.flatMap(canvas => canvas.boxes)
}

// No project names, paths or card content in the local markers. Relinking resets the check.
function marker(editor: Editor, project: Project) {
  const key = createHash('sha256').update(JSON.stringify([editor, project.id, project.folder])).digest('hex')
  return join(pelotaHome(), 'editor-access', key)
}

function record(editor: Editor, project: Project, status: Access) {
  mkdirSync(join(pelotaHome(), 'editor-access'), { recursive: true })
  writeFileSync(marker(editor, project), status, { mode: 0o600 })
}

export function boardRead(client: string, { box }: BoxRef) {
  const editor = editorAgent(client)
  if (!editor || box.data.missing || !box.data.folder) return
  try {
    record(editor, { id: box.id, folder: box.data.folder }, 'verified')
  } catch { /* Status must never break an MCP call. */ }
}

export function boardDenied(client: string, error: unknown) {
  const editor = editorAgent(client)
  if (!editor || !(error instanceof Error)) return
  const { code, path } = error as NodeJS.ErrnoException
  if (!path || (code !== 'EPERM' && code !== 'EACCES')) return
  try {
    // readState assembles every board. Attribute a failure only to the folder that failed.
    const project = projects().filter(p => path.startsWith(resolve(p.folder) + sep))
      .sort((a, b) => b.folder.length - a.folder.length)[0]
    if (project) record(editor, project, path.startsWith(join(homedir(), 'Documents') + sep) ? 'documents' : 'denied')
  } catch { /* The index itself can be inaccessible. Preserve the original error. */ }
}

export function editorAccess(editor: Editor, id: string) {
  if (!id) return
  try {
    const project = projects().find(p => p.id === id)
    if (!project) return
    const file = marker(editor, project)
    if (Date.now() - statSync(file).mtimeMs > 24 * 60 * 60 * 1000) return
    const status = readFileSync(file, 'utf8')
    if (status === 'verified' || status === 'denied' || status === 'documents') return { id, status }
  } catch { /* No recent evidence. */ }
}

// Editors stay open between tasks. Only recent successful board calls count as activity.
export function activeEditors() {
  const active: { box: string; agent: Editor }[] = []
  try {
    const files = new Set(readdirSync(join(pelotaHome(), 'editor-access')))
    const cutoff = Date.now() - 30_000
    for (const project of projects()) {
      for (const agent of ['Cursor', 'VS Code'] as const) {
        const file = marker(agent, project)
        if (files.has(basename(file)) && statSync(file).mtimeMs >= cutoff && readFileSync(file, 'utf8') === 'verified') {
          active.push({ box: project.id, agent })
        }
      }
    }
  } catch { /* Optional local activity signals. */ }
  return active
}
