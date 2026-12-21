// Project edits recheck the picker entry and file version before saving.
import { createHash, randomUUID } from 'node:crypto'
import { accessSync, chmodSync, constants, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { projectFile } from './links.ts'
import { PrimerError } from './ops.ts'

const LIMIT = 1024 * 1024
type Reference = { file: string }
const conflict = () => new PrimerError('The file changed on disk. Copy your edits before reopening it.')

function snapshot(folder: string, file: string) {
  const root = realpathSync(folder)
  const path = projectFile(root, file)
  if (!path) throw new PrimerError('This file is no longer available inside the project.')
  const parts = relative(root, path).split(sep)
  const stat = statSync(path)
  if (parts.some(p => p.toLowerCase() === '.git') || parts[0]?.toLowerCase() === 'pelota' ||
      stat.nlink !== 1 || stat.size > LIMIT) return
  const bytes = readFileSync(path)
  if (bytes.includes(0) || !Buffer.from(bytes.toString('utf8')).equals(bytes)) return
  const raw = bytes.toString('utf8')
  const bom = raw.startsWith('\uFEFF') ? '\uFEFF' : ''
  const eol = raw.includes('\r\n') ? '\r\n' : raw.includes('\r') ? '\r' : '\n'
  // A textarea normalizes newlines. Don't silently rewrite mixed line endings.
  if (/[\r\n]/.test(raw.replaceAll(eol, ''))) return
  const version = createHash('sha256').update(JSON.stringify([path, stat.dev, stat.ino, stat.mode])).update(bytes).digest('hex')
  return { path, version, mode: stat.mode, bom, eol, text: raw.slice(bom.length).replaceAll(eol, '\n') }
}

export function projectSource(folder: string, ref: Reference, edit?: { version: string; text: string }) {
  const source = snapshot(folder, ref.file)
  if (!edit) {
    if (!source) return { external: true }
    return { file: ref.file, text: source.text, version: source.version }
  }
  if (!source || source.version !== edit.version) throw conflict()
  const raw = source.bom + edit.text.replaceAll('\n', source.eol)
  if (Buffer.byteLength(raw) > LIMIT || /[\0\r]/.test(edit.text) || Buffer.from(raw).toString('utf8') !== raw) throw new PrimerError('Save a UTF-8 text file up to 1 MB.')
  accessSync(source.path, constants.W_OK)
  const temp = join(dirname(source.path), '.pelota-' + randomUUID())
  writeFileSync(temp, raw, { flag: 'wx', mode: 0o600 })
  try {
    chmodSync(temp, source.mode & 0o777)
    if (snapshot(folder, ref.file)?.version !== edit.version) throw conflict()
    renameSync(temp, source.path)
  } finally {
    try { unlinkSync(temp) } catch { /* renamed */ }
  }
  const saved = snapshot(folder, ref.file)
  if (!saved || saved.path !== source.path || saved.text !== edit.text) throw conflict()
  return { version: saved.version }
}
