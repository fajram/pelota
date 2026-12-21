// A board is a folder, and every card is a file in it:
//
//   <folder>/AGENTS.md (or CLAUDE.md)   the board's instructions
//   <folder>/pelota/                    every other card
//     notes/*.md                        post-its (front matter `by`/`at` when an agent signed one)
//     sketches/*.svg                    pencil sketches (data-pelota-sketch on the root; data-primer-sketch read too)
//     links/*.webloc                    links (what Safari makes when a URL is dragged into Finder)
//     mcp/*.json                        MCP servers: { name, url, token: "$NAME" }
//     conversations/*.md                saved sessions (gitignored)
//     documents/, images/, files/       text, image and other file cards
//     .board.json                       the title and where each card sits
//     board.canvas                      the same layout as JSON Canvas (jsoncanvas.org), for Obsidian and other canvas apps
//
// assemble() reads every board into the PrimerState the app and agents use; persist() writes a
// changed state back. ~/.pelota keeps only the index (canvases, and which folder each board is)
// and a cache (inodes and hashes, so renamed files keep their place). Both run under db's lock.
import { keepOutByDefault } from './git.ts'
import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { accessSync, closeSync, constants, copyFileSync, cpSync, realpathSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, extname, join, resolve, sep } from 'node:path'
import { branchParents, branchValue, allBoxes, AGENTS_MD, childrenOf, HEADING_H, headingHeight, isTokenRef, sessionKey, type Board, type FileData, type PrimerState, type StoredNode } from '../src/model.ts'
import { PrimerError } from './errors.ts'
import { estimateSize, place } from './place.ts'
import { whereNow } from './refs.ts'

// ---------- Types ----------

export type BoxEntry = { id: string; folder: string; x: number; y: number; w: number; h: number; agents?: string[] }
export type Index = { format: 2; version: number; canvases: { id: string; name: string; archived?: boolean; boxes: BoxEntry[] }[] }
/** `pin`: the person pinned the card (a post-it's pin is in its own file). */
type Layout = { branchFrom?: string | string[]; id: string; x: number; y: number; w?: number; h?: number; by?: string; at?: string; session?: string; pin?: boolean }
/** A heading: no file, so its text is kept with its place. */
type HeadingLayout = { wrap?: boolean; h?: number; text: string; x: number; y: number; w?: number }
type Meta = { title: string; cards: Record<string, Layout>; headings: Record<string, HeadingLayout>; extra?: Record<string, unknown> }
/**
 * The layout file's format, as this Pelota writes it. Fields it doesn't know (a newer Pelota's) are
 * kept when it writes (`keepUnknown`), so an agent session still running older code can't erase
 * them. A change an older Pelota can't write around raises this number and sets `format` in the
 * file: older ones then leave the layout alone and say to update (`newer`).
 */
export const LAYOUT_FORMAT = 1
const CARD_KEYS = new Set(['branchFrom', 'id', 'x', 'y', 'w', 'h', 'by', 'at', 'session', 'pin'])
const HEADING_KEYS = new Set(['wrap', 'h', 'text', 'x', 'y', 'w'])
const META_KEYS = new Set(['title', 'cards', 'headings'])
const unknownIn = (o: unknown, known: Set<string>): Record<string, unknown> =>
  o && typeof o === 'object' && !Array.isArray(o) ? Object.fromEntries(Object.entries(o).filter(([k]) => !known.has(k))) : {}
type Stat = { ino: number; size: number; mtime: number; hash?: string }
type Orphan = Layout & { rel: string; ino?: number; hash?: string; gone: number }
type BoxCache = {
  workspaceIdentity?: string
  files: Record<string, Stat>
  orphans: Orphan[]
  trashed: Record<string, { rel: string; to: string; at: number }>
  /** Its pelota/ folder has been there: one that's gone now was deleted (or a git checkout). */
  seen?: boolean
}
/**
 * A deleted board's files in the Trash: the whole folder (one Pelota made), or its pelota/ folder.
 * `removed`: its ~/Pelota folder was removed in Finder, so it isn't made again, even by a late save.
 */
type TrashedBoard = { folder: string; to: string; whole: boolean; at: number; removed?: boolean }
export type Cache = { boxes: Record<string, BoxCache>; boards?: Record<string, TrashedBoard> }
/** Where a card's file is: its box, and its path relative to the box's folder. */
export type Loc = { box: string; rel: string }

type Node = StoredNode
type FileNode = Extract<Node, { type: 'file' }>
type Box = Extract<Node, { type: 'primer' }>

export const DIR = 'pelota'
const META = `${DIR}/.board.json`
const CANVAS = `${DIR}/board.canvas`
const GUIDES = [AGENTS_MD, 'CLAUDE.md']
const FILE_DIRS = { text: 'documents', image: 'images', other: 'files', conversation: 'conversations' } as const
const SUBS = ['notes', 'sketches', 'links', 'mcp', ...Object.values(FILE_DIRS)]
const ORPHAN_KEEP_MS = 7 * 24 * 60 * 60 * 1000
const TRASH_KEEP_MS = 7 * 24 * 60 * 60 * 1000
export const MAX_FILE_BYTES = 20_000_000
const PREVIEW = 400

const TEXT = new Set('md markdown mmd mermaid txt text json jsonc yaml yml toml csv tsv xml html htm css scss js jsx mjs cjs ts tsx py rb go rs java kt swift c h cc cpp m sh zsh bash fish sql log ini cfg conf env graphql proto lua php pl r tex rst org adoc'.split(' '))
const IMAGE = new Set('png jpg jpeg gif webp svg heic avif bmp'.split(' '))
export const IMAGE_MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', heic: 'image/heic', avif: 'image/avif', bmp: 'image/bmp' }

export const extOf = (name: string) => extname(name).slice(1).toLowerCase()
export const kindOf = (name: string): FileData['kind'] => (IMAGE.has(extOf(name)) ? 'image' : TEXT.has(extOf(name)) ? 'text' : 'other')

// Use the same extension rules as readCard, including for Finder drops and renames.
function fileRel(name: string, conversation = false) {
  return join(DIR, FILE_DIRS[conversation ? 'conversation' : kindOf(name)], name)
}

/** Where boards without a folder of their own live: ~/Pelota/<title>. */
export const workspaceRoot = () => process.env.PELOTA_WORKSPACES || join(homedir(), 'Pelota')
const inWorkspaces = (folder: string) => folder.startsWith(workspaceRoot() + sep)
/** The sample board's folder ("Try a sample board", server/sample.ts): ~/Pelota/Tip calculator, with its tip.js. */
export const isSample = (folder: string) => inWorkspaces(folder) && /^Tip calculator( \d+)?$/.test(basename(folder)) && existsSync(join(folder, 'tip.js'))
/** Deleted cards go here (the macOS Trash), so they can be put back. */
const trashDir = () => process.env.PELOTA_TRASH || join(homedir(), '.Trash')

// ---------- Small file helpers ----------

const list = (dir: string) => {
  try {
    return readdirSync(dir)
  } catch {
    return []
  }
}
const statOf = (abs: string) => {
  try {
    return statSync(abs)
  } catch {
    return null
  }
}
const isFile = (abs: string) => statOf(abs)?.isFile() ?? false
/** Dotfiles, Finder's and editors' leftovers. */
const ignored = (name: string) => name.startsWith('.') || name.startsWith('#') || name.endsWith('~') || name.endsWith('.swp') || name.endsWith('.tmp') || name === 'Icon\r'

function readHeadBytes(abs: string, bytes = 65536): Buffer {
  try {
    const fd = openSync(abs, 'r')
    try {
      const buf = Buffer.alloc(bytes)
      return buf.subarray(0, readSync(fd, buf, 0, bytes, 0))
    } finally {
      closeSync(fd)
    }
  } catch {
    return Buffer.alloc(0)
  }
}
const readHead = (abs: string, bytes: number) => readHeadBytes(abs, bytes).toString('utf8')
const readJson = <T>(abs: string): T | null => {
  try {
    return JSON.parse(readFileSync(abs, 'utf8')) as T
  } catch {
    return null
  }
}
/** Write a file, making its folder; skipped when the bytes are already there (no churn in git or the watcher). */
export function writeIfChanged(abs: string, bytes: string | Buffer) {
  try {
    if (readFileSync(abs).equals(Buffer.from(bytes))) return
  } catch {
    // new file
  }
  mkdirSync(dirname(abs), { recursive: true })
  // Publish only complete files. A killed writer can leave a hidden temporary
  // file, but never a truncated post-it or layout. Keep symlinks intact.
  const target = lstatSync(abs, { throwIfNoEntry: false })?.isSymbolicLink() ? realpathSync(abs) : abs
  const existing = statSync(target, { throwIfNoEntry: false })
  if (existing) accessSync(target, constants.W_OK)
  const tmp = join(dirname(target), `.pelota-${randomUUID()}.tmp`)
  try {
    writeFileSync(tmp, bytes, { flag: 'wx', mode: existing ? existing.mode & 0o777 : 0o666 })
    renameSync(tmp, target)
  } catch (error) {
    rmSync(tmp, { force: true })
    throw error
  }
}
/** Move a file or folder, across disks too. */
export function move(from: string, to: string) {
  mkdirSync(dirname(to), { recursive: true })
  try {
    renameSync(from, to)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e
    cpSync(from, to, { recursive: true })
    rmSync(from, { recursive: true, force: true })
  }
}
const hashOf = (abs: string) => {
  try {
    return createHash('sha1').update(readFileSync(abs)).digest('hex')
  } catch {
    return undefined
  }
}

/** A name for a new file: the first few words, lowercase, dashes. */
export function slug(text: string, fallback = 'note'): string {
  const s = text
    .toLowerCase()
    .replace(/https?:\/\//g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .split(/\s+/)
    .slice(0, 6)
    .join('-')
    .slice(0, 48)
    .replace(/-+$/, '')
  return s || fallback
}

/** A safe file name: no folders or control characters. */
export function safeName(name: string, fallback = 'Untitled.md'): string {
  const clean = name
    // oxlint-disable-next-line no-control-regex
    .replace(/[/\\:\u0000-\u001f]/g, '-')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, 120)
  return clean || fallback
}

/** `rel`, or `name 2.ext`, `name 3.ext`, … if that's taken on disk or in `claimed`. */
function freeRel(folder: string, rel: string, claimed: Set<string> = new Set(), dash = false): string {
  const dir = dirname(rel)
  const target = lstatSync(join(folder, dir), { throwIfNoEntry: false })
  if (target && !target.isDirectory()) throw new PrimerError(`Cannot save in ${dir}. Move the file or shortcut with that name and try again.`)
  const ext = extname(rel)
  const stem = basename(rel, ext)
  let out = rel
  for (let i = 2; lstatSync(join(folder, out), { throwIfNoEntry: false }) || claimed.has(out); i++) out = join(dir, `${stem}${dash ? '-' : ' '}${i}${ext}`)
  claimed.add(out)
  return out
}

// ---------- Card files ----------

const XML = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const unXML = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')

export function noteFile(d: { text: string; by?: string; at?: string; pinned?: boolean }): string {
  const lines = [d.by && `by: ${d.by.replace(/\n/g, ' ')}`, d.by && d.at && `at: ${d.at}`, d.pinned && 'pinned: true'].filter(Boolean)
  return `${lines.length ? `---\n${lines.join('\n')}\n---\n` : ''}${d.text.trim()}\n`
}
function parseNote(raw: string): { text: string; by?: string; at?: string; pinned?: boolean } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(raw)
  if (!m) return { text: raw.trim() }
  const field = (k: string) => new RegExp(`^${k}:\\s*(.+)$`, 'm').exec(m[1]!)?.[1]?.trim()
  const by = field('by')
  const at = field('at')
  return { text: raw.slice(m[0].length).trim(), ...(by ? { by } : {}), ...(by && at ? { at } : {}), ...(field('pinned') === 'true' ? { pinned: true } : {}) }
}

// ---------- The archive: cards taken off the board, kept ----------

/**
 * Where archived cards are kept: plain files beside the board's others, read by no card. Post-its
 * lie in it directly (when, and where each sat, in their front matter); other cards in a subfolder
 * named like the one they came from (archive/documents/…), with when and their layout entry in
 * .board.json's `archived`, since an image can't carry that itself.
 */
const ARCHIVE = `${DIR}/archive`
const ARCHIVE_SUBS = ['sketches', 'links', 'mcp', 'conversations', ...Object.values(FILE_DIRS)]
type ArchivedMeta = Record<string, Layout & { archived: string; from: string }>
/** `file`: its path inside pelota/archive/. `text`: a post-it's text; other cards have their `name`. */
export type Archived = { file: string; kind: 'note' | 'text' | 'image' | 'conversation' | 'other' | 'sketch' | 'link' | 'mcp'; name: string; text?: string; by?: string; at?: string; archived: string; x?: number; y?: number }

function parseArchived(file: string, abs: string): Archived {
  const raw = readFileSync(abs, 'utf8')
  const head = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(raw)?.[1] ?? ''
  const field = (k: string) => new RegExp(`^${k}:\\s*(.+)$`, 'm').exec(head)?.[1]?.trim()
  const num = (k: string) => (field(k) !== undefined && Number.isFinite(Number(field(k))) ? Number(field(k)) : undefined)
  const n = parseNote(raw)
  return { file, kind: 'note', name: file, text: n.text, by: n.by, at: n.at, archived: field('archived') ?? new Date(statSync(abs).mtimeMs).toISOString(), x: num('x'), y: num('y') }
}
const rawMeta = (folder: string) => readJson<Record<string, unknown> & { cards?: Record<string, Layout>; archived?: ArchivedMeta }>(join(folder, META))
const archivedFiles = (folder: string) => {
  const dir = join(folder, ARCHIVE)
  const notes = list(dir).filter((f) => !ignored(f) && /\.(md|txt)$/i.test(f) && isFile(join(dir, f)))
  const cards = ARCHIVE_SUBS.flatMap((sub) => list(join(dir, sub)).filter((f) => !ignored(f) && isFile(join(dir, sub, f))).map((f) => `${sub}/${f}`))
  return { notes, cards }
}

/** A board's archived cards, the latest first. */
export function archivedCards(folder: string): Archived[] {
  const { notes, cards } = archivedFiles(folder)
  const meta = rawMeta(folder)?.archived ?? {}
  const kindIn: Record<string, Archived['kind']> = { sketches: 'sketch', links: 'link', mcp: 'mcp', conversations: 'conversation' }
  return [
    ...notes.map((f) => parseArchived(f, join(folder, ARCHIVE, f))),
    ...cards.map((file): Archived => {
      const m = meta[file]
      const sub = file.split('/')[0]!
      const kind = kindIn[sub] ?? (kindOf(file) as Archived['kind'])
      return { file, kind, name: basename(file), by: m?.by, at: m?.at, archived: m?.archived ?? new Date(statSync(join(folder, ARCHIVE, file)).mtimeMs).toISOString() }
    }),
  ].sort((a, b) => b.archived.localeCompare(a.archived))
}
const archivedCount = (folder: string) => {
  const f = archivedFiles(folder)
  return f.notes.length + f.cards.length
}
/** A saved conversation of this session lies in the archive: it isn't saved onto the board again. */
export const archivedSession = (folder: string, session: string) => Object.values(rawMeta(folder)?.archived ?? {}).some((m) => !!m.session && sessionKey(m.session) === sessionKey(session))

/** Move a post-it's file to pelota/archive/, noting when and where it sat. Returns its file name there. */
export function archiveNote(folder: string, rel: string, at: { x: number; y: number }, now = new Date()): string {
  const from = join(folder, rel)
  const n = parseNote(readFileSync(from, 'utf8'))
  mkdirSync(join(folder, ARCHIVE), { recursive: true })
  const to = freeRel(folder, `${ARCHIVE}/${basename(rel)}`)
  const head = [n.by && `by: ${n.by}`, n.by && n.at && `at: ${n.at}`, `archived: ${now.toISOString()}`, `x: ${Math.round(at.x)}`, `y: ${Math.round(at.y)}`].filter(Boolean).join('\n')
  writeFileSync(join(folder, to), `---\n${head}\n---\n${n.text}\n`)
  rmSync(from, { force: true })
  return basename(to)
}

/**
 * Move any other card's file to pelota/archive/<its subfolder>/, keeping its layout entry (id,
 * place, size, who signed it) in .board.json's `archived`. Returns its path inside the archive.
 */
/**
 * A line in pelota/.gitignore, added if it isn't there. Conversations can hold secrets, so the line
 * that keeps them out of git is checked whenever one is saved, not only when the folder is made
 * (the file may have been deleted, or the folder may have come from somewhere without it).
 */
export function ignoreInBoard(folder: string, line: string) {
  const ignore = join(folder, DIR, '.gitignore')
  const was = existsSync(ignore) ? readFileSync(ignore, 'utf8') : ''
  if (was.split('\n').includes(line)) return
  mkdirSync(join(folder, DIR), { recursive: true })
  writeFileSync(ignore, `${was}${was && !was.endsWith('\n') ? '\n' : ''}${line}\n`)
}

export function archiveCard(folder: string, rel: string, now = new Date()): string {
  if (unreadable(folder) || newer(folder)) throw new PrimerError("This board's layout can't be written right now, so its cards can't be archived.")
  const sub = rel.split('/').length === 3 ? rel.split('/')[1]! : 'files'
  if (!ARCHIVE_SUBS.includes(sub)) throw new PrimerError("That card can't be archived.")
  mkdirSync(join(folder, ARCHIVE, sub), { recursive: true })
  // Transcripts can hold secrets: they stay out of git in the archive too.
  if (sub === 'conversations') ignoreInBoard(folder, 'archive/conversations/')
  const to = freeRel(folder, `${ARCHIVE}/${sub}/${basename(rel)}`)
  const file = to.slice(ARCHIVE.length + 1)
  const meta = rawMeta(folder) ?? {}
  const layout = meta.cards?.[rel]
  move(join(folder, rel), join(folder, to))
  const cards = { ...meta.cards }
  delete cards[rel]
  writeIfChanged(join(folder, META), `${JSON.stringify({ ...meta, cards, archived: { ...meta.archived, [file]: { ...(layout ?? { id: '', x: 0, y: 0 }), archived: now.toISOString(), from: rel } } }, null, 1)}\n`)
  return file
}

/** Bring an archived card back as a file of the board. Returns its new place in the folder and, for a post-it, where it sat. */
export function restoreArchived(folder: string, file: string): { rel: string; x?: number; y?: number } {
  const parts = file.split('/').filter((p) => p && p !== '..' && p !== '.')
  const abs = join(folder, ARCHIVE, ...parts)
  if (parts.length > 2 || (parts.length === 2 && !ARCHIVE_SUBS.includes(parts[0]!)) || !isFile(abs)) throw new PrimerError("That card isn't in the board's archive anymore.")
  if (parts.length === 1) {
    const n = parseArchived(parts[0]!, abs)
    mkdirSync(join(folder, DIR, 'notes'), { recursive: true })
    const rel = freeRel(folder, `${DIR}/notes/${parts[0]}`)
    writeFileSync(join(folder, rel), noteFile({ text: n.text ?? '', by: n.by, at: n.at }))
    rmSync(abs, { force: true })
    return { rel, x: n.x, y: n.y }
  }
  if (unreadable(folder) || newer(folder)) throw new PrimerError("This board's layout can't be written right now, so its cards can't be brought back.")
  const key = parts.join('/')
  const meta = rawMeta(folder) ?? {}
  const { archived: _when, from, ...layout } = meta.archived?.[key] ?? { archived: '', from: '', id: '', x: 0, y: 0 }
  mkdirSync(join(folder, DIR, parts[0]!), { recursive: true })
  const rel = freeRel(folder, from && dirname(from) === `${DIR}/${parts[0]}` ? from : `${DIR}/${parts[0]}/${parts[1]}`)
  move(abs, join(folder, rel))
  const archived = { ...meta.archived }
  delete archived[key]
  // Its layout entry goes back, so the card is the same one: its id, place, size and signature
  const next: Record<string, unknown> = { ...meta, cards: { ...meta.cards, ...(layout.id ? { [rel]: layout } : {}) }, archived }
  if (!Object.keys(archived).length) delete next.archived
  writeIfChanged(join(folder, META), `${JSON.stringify(next, null, 1)}\n`)
  return { rel }
}

const weblocFile = (url: string) =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n<dict>\n\t<key>URL</key>\n\t<string>${XML(url)}</string>\n</dict>\n</plist>\n`
/** The URL in a .webloc (XML or binary plist) or a .url file. */
function parseLink(bytes: Buffer): string | null {
  const s = bytes.toString('latin1')
  const xml = /<key>URL<\/key>\s*<string>([^<]*)<\/string>/.exec(s)
  if (xml) return unXML(xml[1]!.trim())
  const ini = /^URL=(\S+)/m.exec(s)
  if (ini) return ini[1]!
  // oxlint-disable-next-line no-control-regex
  return /https?:\/\/[^\s\x00-\x1f"<>]+/.exec(s)?.[0] ?? null
}

export function sketchFile(paths: string[], w: number, h: number): string {
  const W = Math.max(1, Math.round(w))
  const H = Math.max(1, Math.round(h))
  const body = paths.map((d) => `  <path d="${d.replace(/[^\d\s.,MLQCZmlqcz-]/g, '')}"/>`).join('\n')
  return `<svg xmlns="http://www.w3.org/2000/svg" data-pelota-sketch="1" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">\n<g fill="none" stroke="#1d1d1f" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">\n${body}\n</g>\n</svg>\n`
}
function parseSketch(svg: string): { paths: string[]; w?: number; h?: number } {
  const num = (k: string) => Number(new RegExp(`<svg[^>]*\\s${k}="([\\d.]+)`).exec(svg)?.[1]) || undefined
  return { paths: [...svg.matchAll(/<path[^>]*\sd="([^"]*)"/g)].map((m) => m[1]!), w: num('width'), h: num('height') }
}

/** The file for a post-it, link, MCP server or sketch (files keep their own bytes). */
function cardBytes(n: Node): string | null {
  if (n.type === 'idea') return noteFile(n.data)
  if (n.type === 'drawing') return sketchFile(n.data.paths, n.width ?? 100, n.height ?? 100)
  if (n.type === 'source') {
    if (n.data.kind === 'link') return weblocFile(n.data.url)
    return `${JSON.stringify({ name: n.data.name, url: n.data.url, ...(isTokenRef(n.data.token) ? { token: n.data.token } : {}) }, null, 2)}\n`
  }
  return null
}

/** Where a new card's file goes, or null while it's still empty (written once it has content). */
function newRel(folder: string, n: Node, claimed: Set<string>): string | null {
  if (n.type === 'idea') return n.data.text.trim() ? freeRel(folder, `${DIR}/notes/${slug(n.data.text)}.md`, claimed, true) : null
  if (n.type === 'drawing') return n.data.paths.length ? freeRel(folder, `${DIR}/sketches/sketch.svg`, claimed, true) : null
  if (n.type === 'source') {
    if (!n.data.url) return null
    if (n.data.kind === 'link') return freeRel(folder, `${DIR}/links/${slug(n.data.url, 'link')}.webloc`, claimed, true)
    return n.data.name ? freeRel(folder, `${DIR}/mcp/${slug(n.data.name, 'mcp')}.json`, claimed, true) : null
  }
  if (n.type === 'file') return freeRel(folder, fileRel(safeName(n.data.name), n.data.kind === 'conversation'), claimed)
  return null
}

const SIZES: Record<string, { w: number; h: number }> = { text: { w: 200, h: 132 }, conversation: { w: 200, h: 132 }, other: { w: 200, h: 96 }, image: { w: 240, h: 180 } }

/** An image's own width and height, from its header (PNG, JPEG, GIF, WebP) or its SVG attributes. */
function imageDims(b: Buffer, ext: string): { w: number; h: number } | null {
  if (ext === 'svg') {
    const tag = /<svg\b[^>]*>/i.exec(b.toString('utf8', 0, Math.min(b.length, 8192)))?.[0] ?? ''
    const attr = (k: string) => new RegExp(`\\s${k}\\s*=\\s*["']\\s*([\\d.]+)(px)?\\s*["']`).exec(tag)
    const w = attr('width'), h = attr('height')
    if (w && h) return { w: Number(w[1]), h: Number(h[1]) }
    const vb = /\sviewBox\s*=\s*["']\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(tag)
    return vb ? { w: Number(vb[1]), h: Number(vb[2]) } : null
  }
  if (b.length > 24 && b.readUInt32BE(0) === 0x89504e47) return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) }
  if (b.length > 10 && b.toString('latin1', 0, 3) === 'GIF') return { w: b.readUInt16LE(6), h: b.readUInt16LE(8) }
  if (b.length > 30 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') {
    const t = b.toString('latin1', 12, 16)
    if (t === 'VP8X') return { w: 1 + b.readUIntLE(24, 3), h: 1 + b.readUIntLE(27, 3) }
    if (t === 'VP8 ') return { w: b.readUInt16LE(26) & 0x3fff, h: b.readUInt16LE(28) & 0x3fff }
    if (t === 'VP8L') return { w: 1 + (b.readUInt16LE(21) & 0x3fff), h: 1 + ((b.readUInt32LE(21) >> 14) & 0x3fff) }
  }
  if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8) {
    for (let i = 2; i + 9 < b.length; ) {
      if (b[i] !== 0xff) return null
      const m = b[i + 1]!
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { w: b.readUInt16BE(i + 7), h: b.readUInt16BE(i + 5) }
      i += 2 + b.readUInt16BE(i + 2)
    }
  }
  return null
}

/** A card the shape of its image: longest side at most 320 (SVGs, being vectors, also grow to it). */
export function imageCardSize(bytes: Buffer, name: string): { w: number; h: number } {
  const ext = extOf(name)
  const d = imageDims(bytes, ext)
  if (!d || !(d.w > 0) || !(d.h > 0)) return SIZES.image!
  const scale = Math.min(320 / Math.max(d.w, d.h), ext === 'svg' ? Infinity : 1)
  return { w: Math.max(40, Math.round(d.w * scale)), h: Math.max(40, Math.round(d.h * scale)) }
}

// ---------- Paths of cards (kept beside the state, never sent to the app) ----------

const LOCS = new WeakMap<PrimerState, Map<string, Loc>>()
export function locsOf(state: PrimerState): Map<string, Loc> {
  let m = LOCS.get(state)
  if (!m) LOCS.set(state, (m = new Map()))
  return m
}
const boxOf = (state: PrimerState, id: string) => allBoxes(state).find((b) => b.box.id === id)?.box
/** Absolute path of a card's file (null for a card not written yet). */
export function pathOfCard(state: PrimerState, id: string): string | null {
  const loc = locsOf(state).get(id)
  const box = loc && boxOf(state, loc.box)
  return loc && box ? join(box.data.folder, loc.rel) : null
}
/** Give a new file card its path (and claim it), in its box's folder. */
export function claimPath(state: PrimerState, boxId: string, node: FileNode): string {
  const box = boxOf(state, boxId)!
  const claimed = new Set([...locsOf(state).values()].filter((l) => l.box === boxId).map((l) => l.rel))
  const rel = newRel(box.data.folder, node, claimed)!
  locsOf(state).set(node.id, { box: boxId, rel })
  return join(box.data.folder, rel)
}
/** After a file card is renamed on disk. */
export function relocate(state: PrimerState, id: string, rel: string) {
  const loc = locsOf(state).get(id)
  if (loc) locsOf(state).set(id, { ...loc, rel })
}

// ---------- Reading boards from their folders ----------

/** Every file of a board, relative to its folder: the guide first, then pelota/ and its subfolders. */
function scan(folder: string): string[] {
  const rels: string[] = []
  const guide = GUIDES.find((g) => isFile(join(folder, g)))
  if (guide) rels.push(guide)
  for (const name of list(join(folder, DIR)).sort()) {
    if (ignored(name) || `${DIR}/${name}` === CANVAS) continue
    const abs = join(folder, DIR, name)
    const st = statOf(abs)
    if (st?.isFile()) rels.push(`${DIR}/${name}`)
    else if (st?.isDirectory() && SUBS.includes(name) && lstatSync(abs, { throwIfNoEntry: false })?.isDirectory()) {
      for (const f of list(abs).sort()) if (!ignored(f) && isFile(join(abs, f))) rels.push(`${DIR}/${name}/${f}`)
    }
  }
  return rels
}

const stableId = (boxId: string, rel: string) => `c-${createHash('sha1').update(`${boxId}\0${rel}`).digest('hex').slice(0, 16)}`

// Keep the old location through assembly so layout, identity and any edits are
// read from the original file. Only migrate under the normal write lock.
function fileDestination(folder: string, rel: string) {
  const dir = dirname(rel)
  if (dir !== DIR && !['documents', 'images', 'files'].includes(basename(dir))) return rel
  const dest = fileRel(basename(rel))
  if (dest === rel) return rel
  const target = lstatSync(join(folder, dirname(dest)), { throwIfNoEntry: false })
  if (target && !target.isDirectory()) return rel
  return lstatSync(join(folder, rel), { throwIfNoEntry: false })?.isFile() ? dest : rel
}

/** A card from its file. */
function readCard(folder: string, rel: string, id: string, layout: Layout | undefined, st: { size: number; mtimeMs: number }, guide: boolean): Node {
  const abs = join(folder, rel)
  const sub = rel.split('/').length === 3 ? rel.split('/')[1] : null
  const ext = extOf(rel)
  const pos = { x: layout?.x ?? 0, y: layout?.y ?? 0 }
  const small = st.size <= 1_000_000
  try {
    if (sub === 'notes' && (ext === 'md' || ext === 'txt') && small) {
      return { id, type: 'idea', position: pos, data: { ...parseNote(readFileSync(abs, 'utf8')), ...(layout?.branchFrom ? { branchFrom: branchValue(branchParents(layout.branchFrom)) } : {}), edited: new Date(st.mtimeMs).toISOString() } }
    }
    if (sub === 'links' && (ext === 'webloc' || ext === 'url') && small) {
      const url = parseLink(readFileSync(abs))
      if (url) return { id, type: 'source', position: pos, data: { kind: 'link', url } }
    }
    if (sub === 'mcp' && ext === 'json' && small) {
      const j = readJson<{ name?: unknown; url?: unknown; token?: unknown }>(abs)
      if (j && typeof j.url === 'string' && typeof j.name === 'string') {
        return { id, type: 'source', position: pos, data: { kind: 'mcp', name: j.name, url: j.url, ...(isTokenRef(j.token) ? { token: j.token } : {}) } }
      }
    }
    if (sub === 'sketches' && ext === 'svg' && small) {
      const svg = readFileSync(abs, 'utf8')
      if (svg.includes('data-pelota-sketch') || svg.includes('data-primer-sketch')) {
        const sk = parseSketch(svg)
        return { id, type: 'drawing', position: pos, width: layout?.w ?? sk.w, height: layout?.h ?? sk.h, data: { paths: sk.paths, edited: new Date(st.mtimeMs).toISOString() } }
      }
    }
  } catch {
    // unreadable: show it as a plain file card
  }
  const kind: FileData['kind'] = guide ? 'text' : sub === 'conversations' && ext === 'md' ? 'conversation' : kindOf(rel)
  const preview = kind === 'text' || kind === 'conversation' ? safeHead(abs) : undefined
  const diagram = kind === 'text' ? diagramOf(abs, ext, st.size) : undefined
  const data: FileData = {
    name: basename(rel),
    kind,
    ...(preview !== undefined ? { preview } : {}),
    ...(diagram ? { diagram } : {}),
    size: st.size,
    at: layout?.at ?? new Date(st.mtimeMs).toISOString(),
    ...(layout?.by ? { by: layout.by } : {}),
    ...(layout?.session ? { session: sessionKey(layout.session) } : {}),
    ...(guide ? { guide: true } : {}),
  }
  const dims = kind === 'image' && !layout?.w ? imageCardSize(readHeadBytes(abs), rel) : diagram ? DIAGRAM_SIZE : SIZES[kind]!
  return { id, type: 'file', position: pos, width: layout?.w ?? dims.w, height: layout?.h ?? dims.h, data }
}
/** A diagram card's size until it's resized. */
export const DIAGRAM_SIZE = { w: 360, h: 260 }
/** Longest diagram source shown on a card. */
const DIAGRAM_MAX = 20_000
/** The diagram a text file holds: all of a .mmd/.mermaid file, or a Markdown file's first ```mermaid block. */
export function diagramIn(text: string, ext: string): string | undefined {
  const code = ext === 'mmd' || ext === 'mermaid' ? text : ext === 'md' || ext === 'markdown' ? /^```mermaid[^\S\n]*\n([\s\S]*?)^```/m.exec(text)?.[1] : undefined
  return code?.trim() && code.length <= DIAGRAM_MAX ? code.trim() : undefined
}
/** A file's diagram, drawn on its card. */
function diagramOf(abs: string, ext: string, size: number): string | undefined {
  if (size > 512_000 || !['mmd', 'mermaid', 'md', 'markdown'].includes(ext)) return undefined
  try {
    return diagramIn(readFileSync(abs, 'utf8'), ext)
  } catch {
    return undefined
  }
}
const safeHead = (abs: string) => {
  try {
    return readHead(abs, PREVIEW * 4).slice(0, PREVIEW)
  } catch {
    return ''
  }
}

/**
 * Both sides of a file git left in conflict (`<<<<<<<`, `=======`, `>>>>>>>`), or null without markers.
 * What git merged cleanly is in both; the base section of a diff3 conflict is dropped.
 */
export function conflictSides(text: string): { ours: string; theirs: string } | null {
  if (!/^<{7}( |$)/m.test(text) || !/^>{7}( |$)/m.test(text)) return null
  const ours: string[] = []
  const theirs: string[] = []
  let at: 'both' | 'ours' | 'base' | 'theirs' = 'both'
  for (const line of text.split('\n')) {
    if (/^<{7}( |$)/.test(line)) at = 'ours'
    else if (/^\|{7}( |$)/.test(line) && at === 'ours') at = 'base'
    else if (/^={7}$/.test(line) && (at === 'ours' || at === 'base')) at = 'theirs'
    else if (/^>{7}( |$)/.test(line) && at === 'theirs') at = 'both'
    else {
      if (at === 'both' || at === 'ours') ours.push(line)
      if (at === 'both' || at === 'theirs') theirs.push(line)
    }
  }
  return { ours: ours.join('\n'), theirs: theirs.join('\n') }
}
const parsed = <T>(text: string): T | null => {
  try {
    const v = JSON.parse(text) as T
    return v && typeof v === 'object' ? v : null
  } catch {
    return null
  }
}
/**
 * A layout file git left in conflict (two people changed the board) is merged here, so a merge
 * never needs the person: every card and heading from both sides, and for one both changed, the
 * incoming side's. The file is written without markers; `git add` is still theirs to run.
 */
function healMerge(folder: string) {
  const sides = <T>(rel: string) => {
    const abs = join(folder, rel)
    if (!isFile(abs)) return null
    const s = conflictSides(readFileSync(abs, 'utf8'))
    const ours = s && parsed<T>(s.ours)
    const theirs = s && parsed<T>(s.theirs)
    return ours && theirs ? { abs, ours, theirs } : null
  }
  const meta = sides<Partial<Meta>>(META)
  if (meta) {
    const { ours, theirs } = meta
    writeIfChanged(meta.abs, metaJson({ title: (typeof ours.title === 'string' && ours.title) || (typeof theirs.title === 'string' ? theirs.title : ''), cards: { ...ours.cards, ...theirs.cards }, headings: { ...ours.headings, ...theirs.headings }, extra: { ...unknownIn(ours, META_KEYS), ...unknownIn(theirs, META_KEYS) } }))
  }
  const canvas = sides<Canvas>(CANVAS)
  if (canvas) {
    const { ours, theirs } = canvas
    const nodes = (Array.isArray(ours.nodes) ? ours.nodes : []).filter(isCanvasNode)
    for (const n of (Array.isArray(theirs.nodes) ? theirs.nodes : []).filter(isCanvasNode)) {
      const i = nodes.findIndex((o) => o.id === n.id)
      if (i < 0) nodes.push(n)
      // The board's own node keeps its place and is big enough for both sides' cards.
      else if (n.type === 'group') nodes[i] = { ...n, ...nodes[i]!, width: Math.max(nodes[i]!.width, n.width), height: Math.max(nodes[i]!.height, n.height) }
      else nodes[i] = n
    }
    const edges = [...(Array.isArray(ours.edges) ? ours.edges : [])]
    for (const e of Array.isArray(theirs.edges) ? theirs.edges : []) if (e && !edges.some((o) => o?.id === e.id)) edges.push(e)
    writeIfChanged(canvas.abs, `${JSON.stringify({ ...theirs, ...ours, nodes, edges }, null, '\t')}\n`)
  }
}
/** A layout file that's there but can't be read (a conflict Pelota couldn't merge, a half-written edit): it's never written over. */
const unreadable = (folder: string) =>
  [META, CANVAS].some((rel) => {
    try {
      const text = readFileSync(join(folder, rel), 'utf8')
      return text.trim() !== '' && !parsed(text)
    } catch {
      return false
    }
  })

/** A layout saved by a newer Pelota in a format this one can't write: it's never written over. */
const newer = (folder: string) => {
  const format = readJson<{ format?: unknown }>(join(folder, META))?.format
  return typeof format === 'number' && format > LAYOUT_FORMAT
}

/** What's being written, with the fields of the file as it is that this Pelota doesn't know: the file's own, each card's (by id, so a rename keeps them) and each heading's. */
function keepUnknown(folder: string, m: Meta): Meta {
  const raw = readJson<{ cards?: unknown; headings?: unknown }>(join(folder, META))
  if (!raw || typeof raw !== 'object') return m
  const byId = new Map<string, Record<string, unknown>>()
  for (const c of Object.values(unknownIn(raw.cards, new Set()))) {
    const more = unknownIn(c, CARD_KEYS)
    if (Object.keys(more).length && typeof (c as { id?: unknown }).id === 'string') byId.set((c as { id: string }).id, more)
  }
  const wasHeadings = unknownIn(raw.headings, new Set())
  return {
    title: m.title,
    cards: Object.fromEntries(Object.entries(m.cards).map(([rel, l]) => [rel, { ...byId.get(l.id), ...l }])),
    headings: Object.fromEntries(Object.entries(m.headings).map(([id, h]) => [id, { ...unknownIn(wasHeadings[id], HEADING_KEYS), ...h }])),
    extra: unknownIn(raw, META_KEYS),
  }
}

/** The board's own file: title and where each card sits. */
function readMeta(folder: string): Meta {
  const m = readJson<Partial<Meta>>(join(folder, META))
  const headings: Record<string, HeadingLayout> = {}
  for (const [id, h] of Object.entries(m?.headings && typeof m.headings === 'object' ? m.headings : {})) {
    if (h && typeof h.text === 'string' && Number.isFinite(h.x) && Number.isFinite(h.y)) headings[id] = { ...(h.wrap === true ? { wrap: true } : {}), ...(Number.isFinite(h.h) ? { h: h.h } : {}), text: h.text, x: h.x, y: h.y, ...(Number.isFinite(h.w) ? { w: h.w } : {}) }
  }
  return { title: typeof m?.title === 'string' ? m.title : '', cards: m?.cards && typeof m.cards === 'object' ? m.cards : {}, headings }
}
/** A folder's board title, if it already has one (a cloned repo, or a board made before). */
export const existingTitle = (folder: string) => readMeta(folder).title

/** A JSON Canvas node (jsoncanvas.org/spec/1.0). Apps may add fields; they're kept as they are. */
type CanvasNode = { id: string; type: string; x: number; y: number; width: number; height: number; file?: string; url?: string; label?: string; color?: string; [k: string]: unknown }
type Canvas = { nodes?: CanvasNode[]; edges?: { id: string; fromNode: string; toNode: string; [k: string]: unknown }[]; [k: string]: unknown }
const isCanvasNode = (n: unknown): n is CanvasNode =>
  !!n && typeof n === 'object' && typeof (n as CanvasNode).id === 'string' && typeof (n as CanvasNode).type === 'string' && Number.isFinite((n as CanvasNode).x) && Number.isFinite((n as CanvasNode).y)
function readCanvas(folder: string): Canvas | null {
  const c = readJson<Canvas>(join(folder, CANVAS))
  return c && typeof c === 'object' && !Array.isArray(c) ? c : null
}
// Local board IDs differ across clones. Pelota writes its group first with the board title.
// Keep its shared ID (and any edges pointing to it) when this Mac has a different local ID.
function canvasGroup(nodes: CanvasNode[], boxId: string, title: string) {
  const first = nodes[0]
  return nodes.find((n) => n.type === 'group' && n.pelotaBoard === true) ??
    nodes.find((n) => n.id === boxId && n.type === 'group') ??
    (first?.type === 'group' && title && first.label === title ? first : undefined)
}

// Old canvases used the project root. Layout keys still do.
function projectPath(file: string) {
  return file.startsWith(`${DIR}/`) || GUIDES.includes(file) ? file : `${DIR}/${file}`
}

// A former writer left the board's old frame behind (last, until another app saved: Obsidian puts groups first).
// Leave uncertain groups alone.
function oldFrame(n: CanvasNode, group: CanvasNode | undefined, prev: Canvas) {
  if (!group || n.type !== 'group' || n.id === group.id) return false
  if (n.pelotaBoard === true) return true
  return n.x === group.x && n.y === group.y &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(n.id) &&
    !!n.label && (group.label === n.label || group.label?.startsWith(n.label + ' ')) &&
    Object.keys(n).every((key) => ['id', 'type', 'x', 'y', 'width', 'height', 'label'].includes(key)) &&
    !prev.edges?.some((e) => e?.fromNode === n.id || e?.toNode === n.id)
}

// A section embed is a distinct view, not a request to move the whole file.
function wholeFile(n: CanvasNode) {
  return n.type === 'file' && typeof n.file === 'string' && !n.subpath ? projectPath(n.file) : undefined
}

// Relative Markdown links move down one directory from board.canvas to notes/.
function importedText(text: string) {
  return text.replace(/^```[^\n]*\n[\s\S]*?^```[ \t]*$|`[^`\n]*`|(\]\(<?)(?![a-z][\w+.-]*:|[/#?>])([^\s)>]+)/gim,
    (match, prefix, target) => prefix ? prefix + '../' + target.replace(/^\.\//, '') : match)
}

/** Where board.canvas puts each card, relative to the board (its group node, if it was moved): by card id, and by file. */
function canvasPlaces(folder: string, boxId: string, title: string) {
  const canvas = readCanvas(folder)
  const nodes = (canvas?.nodes ?? []).filter(isCanvasNode)
  const group = canvasGroup(nodes, boxId, title)
  const ox = group ? Math.round(group.x) : 0
  const oy = group ? Math.round(group.y) : 0
  type Place = { id: string; x: number; y: number; w?: number; h?: number; text?: string; pelotaHeading?: string }
  const at = (n: CanvasNode): Place => ({
    id: n.id,
    ...(n.type === 'text' && typeof n.text === 'string' ? { text: n.text } : {}),
    ...(typeof n.pelotaHeading === 'string' ? { pelotaHeading: n.pelotaHeading } : {}),
    x: Math.round(n.x) - ox,
    y: Math.round(n.y) - oy,
    ...(Number.isFinite(n.width) ? { w: Math.round(n.width) } : {}),
    ...(Number.isFinite(n.height) ? { h: Math.round(n.height) } : {}),
  })
  const byId = new Map<string, Place>()
  const byFile = new Map<string, Place>()
  const placements = new Map<string, Place[]>()
  for (const n of nodes) {
    if (n === group) continue
    const view = at(n)
    byId.set(n.id, view)
    const rel = wholeFile(n)
    if (!rel) continue
    const views = placements.get(rel) ?? []
    views.push(view)
    placements.set(rel, views)
    byFile.set(rel, view)
  }
  return { byId, byFile, placements, group, edges: canvas?.edges }
}
type CanvasPlace = { x: number; y: number; w?: number; h?: number }

// Import geometry only after the file is classified. A Markdown diagram has
// resize handles, for example, while an ordinary Markdown document doesn't.
function importGeometry(box: Box, node: Node, at: CanvasPlace, repeatedDrop = false) {
  const { w, h } = estimateSize(node)
  const fits = (width: number, height: number) => at.x >= 0 && at.y >= 0 &&
    at.x + width <= (box.width ?? 420) && at.y + height <= (box.height ?? 260)
  if (node.type === 'file' && at.w && at.h && fits(at.w, at.h)) {
    const image = node.data.kind === 'image' && at.w >= 60 && at.h >= 40 &&
      Math.abs(at.w * h - at.h * w) <= Math.max(w, h)
    const diagram = node.data.diagram && at.w >= 160 && at.h >= 120
    if (image || diagram) {
      node.width = at.w
      node.height = at.h
    }
  }
  const size = estimateSize(node)
  if (!fits(size.w, size.h)) {
    // Re-adding a file requests a new placement even outside the frame.
    // Ordinary out-of-bounds drags still keep the previous position.
    const width = box.width ?? 420
    const height = box.height ?? 260
    if (!repeatedDrop || size.w > width || size.h > height) return false
    node.position = { x: Math.max(0, Math.min(at.x, width - size.w)), y: Math.max(0, Math.min(at.y, height - size.h)) }
    return true
  }
  node.position = { x: at.x, y: at.y }
  return true
}

// Finder can rename a workspace before its macOS file reference resolves.
// Match the directory itself, never the name or the content of a copied board.
function workspaceIdentity(folder: string) {
  try {
    const st = lstatSync(folder)
    if (st.isDirectory()) return `${st.dev}:${st.ino}:${st.birthtimeMs}`
  } catch { /* moved again */ }
}

function renamedWorkspace(folder: string, identity?: string) {
  if (!identity || dirname(folder) !== workspaceRoot()) return
  for (const name of list(workspaceRoot())) {
    const candidate = join(workspaceRoot(), name)
    if (candidate !== folder && workspaceIdentity(candidate) === identity) return candidate
  }
}

const boxCache = (cache: Cache, id: string): BoxCache => (cache.boxes[id] ??= { files: {}, orphans: [], trashed: {} })

/**
 * One board from its folder. Cards keep their place across renames: a file is matched to a card
 * that lost its file by name, then inode (Finder, mv), then content (git, another disk).
 * Returns the nodes, and whether anything needs saving (new cards placed, renames, the board grown).
 */
/** Whether git has ever had a board's pelota/ folder in this project (on any branch). */
function tracked(folder: string): boolean {
  try {
    return execFileSync('git', ['-C', folder, 'log', '--all', '-1', '--format=%h', '--', DIR], { stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000 }).toString().trim() !== ''
  } catch {
    return false
  }
}

function readBox(entry: BoxEntry, cache: Cache, now: number): { box: Box; kids: Node[]; locs: Map<string, Loc>; dirty: boolean; gone?: boolean } {
  const { folder } = entry
  adoptPrimerFolder(folder)
  const there = statOf(folder)?.isDirectory() ?? false
  if (there) healMerge(folder)
  if (there) ensureObsidianSnippet(folder) // the watcher reads the board when Obsidian first opens it
  const conflict = there && unreadable(folder)
  const archived = there ? archivedCount(folder) : 0
  const meta = readMeta(folder)
  const firstRead = !cache.boxes[entry.id]?.seen
  const bc = boxCache(cache, entry.id)
  const box: Box = {
    id: entry.id,
    type: 'primer',
    position: { x: entry.x, y: entry.y },
    width: entry.w,
    height: entry.h,
    data: { title: meta.title || basename(folder), folder, ...(there ? {} : { missing: true }), ...(conflict ? { conflict: true } : {}), ...(there && !conflict && newer(folder) ? { newer: true } : {}), ...(there && isSample(folder) ? { sample: true } : {}), ...(archived ? { archived } : {}), ...(inWorkspaces(folder) ? { workspace: true } : {}), ...(entry.agents?.length ? { agents: entry.agents } : {}) },
  }
  const locs = new Map<string, Loc>()
  // A folder Pelota made, removed in Finder: the board goes too. A project's folder that's gone may
  // have moved (or be on a drive not connected): it shows Folder missing, to find or delete. (The
  // Trash can't tell: macOS lets only apps with Full Disk Access look in it.)
  // Check the parent again if pelota/ vanished during this read. A rename
  // in that window is not a request to remove the board.
  const hasDirectory = existsSync(join(folder, DIR))
  if (!there || (!hasDirectory && !existsSync(folder))) {
    // Renamed or moved in Finder: the board follows (its reference says where, server/refs.ts)
    const went = renamedWorkspace(folder, bc.workspaceIdentity) ?? whereNow(entry.id, folder, trashDir())
    if (went && went !== 'deleted' && statOf(went)?.isDirectory()) {
      const r = readBox({ ...entry, folder: went }, cache, now)
      // A ~/Pelota folder renamed in Finder renames its board (or Pelota would rename it back)
      if (inWorkspaces(went)) r.box.data.title = basename(went)
      return { ...r, dirty: true }
    }
    // Deleted (in the Trash, or gone): the board goes too. A ~/Pelota folder Pelota made goes when
    // it's gone at all; a project's, with nothing to say where it is, may have moved (or be on a
    // disk not connected): it shows Folder missing while it's looked for (followMissing).
    return { box, kids: [], locs, dirty: false, ...(went === 'deleted' || inWorkspaces(folder) ? { gone: true } : {}) }
  }
  // Its pelota/ folder deleted (the project still there): the board goes too, unless git tracks
  // pelota/ there, when a branch without it may just be checked out.
  if (!hasDirectory) {
    if ((bc.seen || Object.keys(bc.files).length > 0) && !tracked(folder)) return { box, kids: [], locs, dirty: false, gone: true }
  } else bc.seen = true

  let dirty = false
  const rels = scan(folder)
  const guide = GUIDES.includes(rels[0] ?? '') ? rels[0]! : null
  const guideRel = guide ?? AGENTS_MD // a blank AGENTS.md card has no file until it's written
  const cards: Record<string, Layout> = { ...meta.cards }
  // The guide's layout follows it between AGENTS.md and CLAUDE.md.
  for (const g of GUIDES) {
    if (g !== guideRel && cards[g] && !cards[guideRel]) {
      cards[guideRel] = cards[g]!
      delete cards[g]
    }
  }

  // A shared board can have a different local id on this machine.
  const { byId, byFile, placements, group, edges } = canvasPlaces(folder, entry.id, meta.title)
  if (firstRead && group && group.id !== entry.id) {
    if (Number.isFinite(group.width) && group.width > 0) box.width = group.width
    if (Number.isFinite(group.height) && group.height > 0) box.height = group.height
  }
  if (!isFile(join(folder, CANVAS)) && isFile(join(folder, META))) dirty = true // a board from before board.canvas: write it
  const taken = new Set(Object.values(cards).map((l) => l.id))
  const imported = new Set<string>()
  for (const rel of rels) {
    const at = byFile.get(rel)
    if (cards[rel] || !at || taken.has(at.id)) continue
    cards[rel] = { id: at.id, x: at.x, y: at.y }
    taken.add(at.id)
    imported.add(at.id)
    dirty = true
  }

  const stats = new Map(rels.map((r) => [r, statSync(join(folder, r))]))
  const hash = (rel: string) => {
    const st = stats.get(rel)!
    const prev = bc.files[rel]
    if (prev && prev.ino === st.ino && prev.size === st.size && prev.mtime === st.mtimeMs && prev.hash) return prev.hash
    return st.size <= MAX_FILE_BYTES ? hashOf(join(folder, rel)) : undefined
  }

  // Cards whose file is gone, and cards that lost their file earlier (orphans), can be claimed by new files.
  const present = new Set(rels)
  type Candidate = { rel: string; layout: Layout; ino?: number; hash?: string; orphan?: Orphan; used?: boolean }
  const lost: Candidate[] = Object.keys(cards)
    .filter((r) => !present.has(r) && r !== guideRel && !GUIDES.includes(r))
    .map((r) => ({ rel: r, layout: cards[r]!, ino: bc.files[r]?.ino, hash: bc.files[r]?.hash }))
  const candidates: Candidate[] = [...lost, ...bc.orphans.map((o) => ({ rel: o.rel, layout: o as Layout, ino: o.ino, hash: o.hash, orphan: o }))]
  for (const rel of rels) {
    if (cards[rel] || rel === guideRel) continue
    const st = stats.get(rel)!
    const free = candidates.filter((c) => !c.used)
    let match = free.find((c) => c.rel === rel) ?? free.find((c) => c.ino !== undefined && c.ino === st.ino)
    if (!match && free.some((c) => c.hash)) {
      const h = hash(rel)
      match = h ? free.find((c) => c.hash === h) : undefined
    }
    if (!match) continue
    match.used = true
    const { id, x, y, w, h, by, at, session, pin } = match.layout
    cards[rel] = { id, x, y, ...(w ? { w } : {}), ...(h ? { h } : {}), ...(by ? { by } : {}), ...(at ? { at } : {}), ...(session ? { session: sessionKey(session) } : {}), ...(pin ? { pin } : {}) }
    dirty = true
  }
  // Unclaimed lost cards wait a week as orphans (their file may come back, renamed).
  for (const c of lost) {
    delete cards[c.rel]
    if (!c.used) bc.orphans.push({ ...c.layout, rel: c.rel, ...(c.ino !== undefined ? { ino: c.ino } : {}), ...(c.hash ? { hash: c.hash } : {}), gone: now })
    dirty = true
  }
  bc.orphans = bc.orphans.filter((o) => !candidates.some((c) => c.orphan === o && c.used) && now - o.gone < ORPHAN_KEEP_MS)
  bc.files = Object.fromEntries(rels.map((r) => {
    const st = stats.get(r)!
    const h = hash(r)
    return [r, { ino: st.ino, size: st.size, mtime: st.mtimeMs, ...(h ? { hash: h } : {}) }]
  }))

  // Cards, in file order; ones without a place yet go in the first free slots.
  const kids: Node[] = []
  const unplaced: Node[] = []
  const seen = new Set<string>()
  const all = guide ? rels : [AGENTS_MD, ...rels]
  for (const rel of all) {
    const layout = cards[rel]
    let id = layout?.id ?? stableId(entry.id, rel)
    if (seen.has(id)) id = stableId(entry.id, rel)
    seen.add(id)
    const st = stats.get(rel) ?? { size: 0, mtimeMs: now }
    const node = { ...readCard(folder, rel, id, layout, st, rel === guideRel), parentId: entry.id } as Node
    if (layout?.pin && node.type !== 'idea' && node.type !== 'heading' && node.type !== 'primer') node.data.pinned = true
    if (rel === guideRel && !guide && node.type === 'file') node.data = { ...node.data, preview: '', size: 0 }
    locs.set(id, { box: entry.id, rel })
    if (node.type === 'file' && !node.data.guide && fileDestination(folder, rel) !== rel) dirty = true
    // Obsidian appends a new node when a file is dropped again. Keep the
    // Pelota identity even if Obsidian reordered the original above it.
    const added = placements.get(rel)?.findLast(view => view.id !== id && !taken.has(view.id))
    const at = added ?? byId.get(id) ?? byFile.get(rel)
    if (added) dirty = true
    if (layout && at) {
      const valid = importGeometry(box, node, at, !!added)
      if (!valid && imported.has(id)) {
        unplaced.push(node)
        continue
      }
      const size = estimateSize(node)
      // Save accepted edits and restore rejected geometry in board.canvas.
      const moved = at.x !== layout.x || at.y !== layout.y
      const resized = node.type === 'file' && (size.w !== layout.w || size.h !== layout.h)
      if (moved || resized || at.w !== Math.round(size.w) || at.h !== Math.round(size.h)) dirty = true
    }
    if (layout) kids.push(node)
    else unplaced.push(node)
  }
  // Headings: board.canvas wins for where they sit and what they say (a text node, "## Todo").
  for (const [id, h] of Object.entries(meta.headings)) {
    const c = byId.get(id)
    const title = c?.text !== undefined ? headingText(c.text) : h.text
    // 0.1.15 rewrites both files with just the first line and resets the height.
    // Recover only that combination, so a rename in another canvas app still wins.
    const text = c?.h === HEADING_H && !h.h && h.text === title && c.pelotaHeading?.startsWith(title + '\n')
      ? c.pelotaHeading : title
    const node: Node = { id, type: 'heading', parentId: entry.id, position: { x: h.x, y: h.y },
      ...(h.w ? { width: h.w } : {}), height: h.wrap && h.h ? h.h : headingHeight(text), data: { text, ...(h.wrap ? { wrap: true } : {}) } }
    if (c) importGeometry(box, node, c)
    if (text !== h.text || (c && (c.x !== h.x || c.y !== h.y || c.w !== estimateSize(node).w || c.h !== node.height))) dirty = true
    kids.push(node)
  }
  // Keep Markdown headings as headings. Other nonempty canvas text becomes
  // a file through the ordinary new-card path, under the write lock.
  for (const c of byId.values()) {
    if (!c.text?.trim() || seen.has(c.id) || meta.headings[c.id] || c.id === entry.id) continue
    const base = { id: c.id, parentId: entry.id, position: { x: c.x, y: c.y } }
    let node: Node
    if (/^#{1,6}\s+\S/.test(c.text.trim())) {
      const text = headingText(c.text)
      node = { ...base, type: 'heading', height: headingHeight(text), data: { text } }
    } else {
      if (conflict || box.data.newer || !c.id || Object.values(cache.boxes).some(b => b.trashed?.[c.id])) continue
      node = { ...base, type: 'idea', data: { text: importedText(c.text), edited: new Date(now).toISOString() } }
    }
    if (importGeometry(box, node, c)) kids.push(node)
    else unplaced.push(node)
    dirty = true
  }
  // New files need the headings present for placement, just like agent writes.
  if (unplaced.length) {
    const board: Board = { id: '', name: '', nodes: [box, ...kids] }
    for (const n of unplaced) {
      // The guide goes top left when that spot is free.
      const placed = n.type === 'file' && n.data.guide && free(board, entry.id, { x: 24, y: 64, w: 200, h: 132 }) ? { ...n, position: { x: 24, y: 64 } } : place(board, entry.id, n)
      board.nodes.push(placed)
      kids.push(placed)
    }
    // On a branch without the board, its guide has no layout by design.
    // Marking it dirty would turn every read into a new save and version.
    if (hasDirectory || firstRead) dirty = true
  }
  // Only a saved edge list is authoritative. Keep layout links when rebuilding
  // a missing canvas. Resolve repeated file drops before matching endpoints.
  if (Array.isArray(edges)) {
    const notes = new Set(kids.filter(n => n.type === 'idea').map(n => n.id))
    const aliases = new Map<string, string>()
    for (const [rel, views] of placements) {
      const id = cards[rel]?.id
      if (id && notes.has(id)) for (const view of views) if (!taken.has(view.id)) aliases.set(view.id, id)
    }
    const parents = new Map<string, Set<string>>()
    for (const edge of edges) {
      if (!edge) continue
      const from = aliases.get(edge.fromNode) ?? edge.fromNode
      const to = aliases.get(edge.toNode) ?? edge.toNode
      if (from === to || !notes.has(from) || !notes.has(to)) continue
      const set = parents.get(to) ?? new Set<string>()
      set.add(from)
      parents.set(to, set)
    }
    for (const note of kids) {
      if (note.type !== 'idea') continue
      const incoming = branchValue([...(parents.get(note.id) ?? [])])
      if (JSON.stringify(note.data.branchFrom) === JSON.stringify(incoming)) continue
      if (incoming) note.data.branchFrom = incoming
      else delete note.data.branchFrom
      dirty = true
    }
  }
  // Post-its oldest first, so the newest is drawn on top (in a pile, it's the one you read).
  const slots = kids.flatMap((n, i) => (n.type === 'idea' ? [i] : []))
  const notes = slots.map((i) => kids[i]!).sort((a, b) => edited(a).localeCompare(edited(b)))
  slots.forEach((slot, k) => (kids[slot] = notes[k]!))
  return { box, kids, locs, dirty }
}
/** A heading's text from a JSON Canvas text node: without Markdown's #s. */
const headingText = (md: string) => md.replace(/^\s*#+\s*/, '').trim()
const edited = (n: Node) => (n.type === 'idea' ? (n.data.edited ?? n.data.at ?? '') : '')
function free(board: Board, boxId: string, r: { x: number; y: number; w: number; h: number }) {
  return childrenOf(board, boxId).every((n) => n.position.x >= r.x + r.w || n.position.y >= r.y + r.h || n.position.x + (n.width ?? 160) <= r.x || n.position.y + (n.height ?? 160) <= r.y)
}

/** Every canvas and board, read from the index and the boards' folders. */
export function assemble(index: Index, cache: Cache, now = Date.now()): { state: PrimerState; dirty: boolean } {
  let dirty = false
  const state: PrimerState = { version: index.version, boards: [] }
  const locs = locsOf(state)
  for (const c of index.canvases) {
    const nodes: Node[] = []
    const kids: Node[] = []
    for (const entry of c.boxes) {
      const r = readBox(entry, cache, now)
      if (r.gone) {
        // Saved without it, and never made again (a save from the canvas may still name it)
        ;(cache.boards ??= {})[entry.id] = { folder: entry.folder, to: '', whole: true, at: now, removed: true }
        dirty = true
        continue
      }
      nodes.push(r.box)
      kids.push(...r.kids)
      for (const [id, l] of r.locs) locs.set(id, l)
      dirty ||= r.dirty || r.box.width !== entry.w || r.box.height !== entry.h
    }
    state.boards.push({ id: c.id, name: c.name, ...(c.archived && { archived: true }), nodes: [...nodes, ...kids] })
  }
  return { state, dirty }
}

// ---------- Writing changes back ----------

/**
 * Something is running in the folder (an agent, a shell): its working folder is in it. A workspace
 * isn't renamed then, or the agent's paths would point at a folder that's gone; it's renamed once
 * nothing runs there (`renameWaiting`).
 */
export function folderInUse(folder: string): boolean {
  let real: string
  try {
    real = realpathSync(folder)
  } catch {
    return false
  }
  try {
    const out = execFileSync('lsof', ['-a', '-d', 'cwd', '-Fn'], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] })
    return out.split('\n').some((l) => l.startsWith('n') && (l.slice(1) === real || l.slice(1).startsWith(real + sep)))
  } catch (e) {
    // lsof exits 1 when some processes can't be read; its output still counts
    const out = String((e as { stdout?: string }).stdout ?? '')
    return out.split('\n').some((l) => l.startsWith('n') && (l.slice(1) === real || l.slice(1).startsWith(real + sep)))
  }
}

/** A workspace whose folder name no longer follows its board's title, now free to be renamed. */
export function renameWaiting(folders: string[]): boolean {
  return folders.some((folder) => {
    if (!inWorkspaces(folder) || !existsSync(folder)) return false
    let title = ''
    try {
      title = String((JSON.parse(readFileSync(join(folder, META), 'utf8')) as { title?: string }).title ?? '').trim()
    } catch {
      return false
    }
    if (!title) return false
    const name = safeName(title, 'Untitled').slice(0, 80)
    const base = basename(folder)
    const follows = base === name || (base.startsWith(name + ' ') && /^\d+$/.test(base.slice(name.length + 1)))
    return !follows && !existsSync(join(workspaceRoot(), name)) && !folderInUse(folder)
  })
}

/** A box's own workspace, for boards made without a folder: ~/Pelota/<title>, numbered if taken. */
export function workspaceFor(taken: (dir: string) => boolean, title: string): string {
  const name = safeName(title, 'Untitled').slice(0, 80)
  let dir = join(workspaceRoot(), name)
  for (let i = 2; taken(dir); i++) dir = join(workspaceRoot(), `${name} ${i}`)
  return dir
}

/**
 * A board left the canvas: its files go to the Trash, so the board and its folder stay in step.
 * A folder Pelota made (~/Pelota/<title>) goes whole; a project keeps everything but its pelota/
 * folder (its code and AGENTS.md are the project's). Undo brings them back (restoreBoard).
 */
function trashBoard(cache: Cache, boxId: string, folder: string, now: number) {
  // Something running in it (an agent): only its board files go, so its working folder stays
  const whole = inWorkspaces(folder) && !folderInUse(folder)
  const from = whole ? folder : join(folder, DIR)
  if (!existsSync(from)) {
    // Nothing to move (its folder is missing, or was deleted in Finder): Undo still knows its folder
    ;(cache.boards ??= {})[boxId] = { folder, to: '', whole, at: now }
    return
  }
  const name = whole ? basename(folder) : `${basename(folder)} board`
  let to = join(trashDir(), name)
  for (let i = 2; existsSync(to); i++) to = join(trashDir(), `${name} ${i}`)
  move(from, to)
  ;(cache.boards ??= {})[boxId] = { folder, to, whole, at: now }
}
/** A deleted board coming back (Undo): its files come out of the Trash. Returns its folder. */
function restoreBoard(cache: Cache, boxId: string): string | null {
  const t = cache.boards?.[boxId]
  if (!t) return null
  delete cache.boards![boxId]
  const into = t.whole ? t.folder : join(t.folder, DIR)
  if (t.to && existsSync(t.to) && !existsSync(into)) move(t.to, into)
  return t.folder
}

function trash(cache: Cache, boxId: string, id: string, folder: string, rel: string, now: number) {
  const from = join(folder, rel)
  if (!existsSync(from)) return
  const ext = extname(rel)
  let to = join(trashDir(), `${basename(rel, ext)}${ext}`)
  for (let i = 2; existsSync(to); i++) to = join(trashDir(), `${basename(rel, ext)} ${i}${ext}`)
  move(from, to)
  boxCache(cache, boxId).trashed[id] = { rel, to, at: now }
}

const sameData = (a: Node | undefined, b: Node) =>
  !!a && JSON.stringify(a.data) === JSON.stringify(b.data) && (b.type !== 'drawing' || (a.width === b.width && a.height === b.height))
const layoutOf = (n: Node): Layout => {
  const f = n.type === 'file' ? n.data : null
  const sized = n.type === 'file' || n.type === 'drawing'
  return {
    id: n.id,
    x: Math.round(n.position.x),
    y: Math.round(n.position.y),
    ...(n.type === 'idea' && n.data.branchFrom ? { branchFrom: n.data.branchFrom } : {}),
    ...(sized && n.width !== undefined ? { w: Math.round(n.width) } : {}),
    ...(sized && n.height !== undefined ? { h: Math.round(n.height) } : {}),
    ...(f?.by ? { by: f.by } : {}),
    ...(f?.by && f.at ? { at: f.at } : {}),
    ...(f?.session ? { session: sessionKey(f.session) } : {}),
    ...(n.type !== 'idea' && (n.data as { pinned?: boolean }).pinned ? { pin: true } : {}),
  }
}
const metaJson = (m: Meta) =>
  `${JSON.stringify(
    {
      title: m.title,
      cards: Object.fromEntries(Object.keys(m.cards).sort().map((k) => [k, m.cards[k]])),
      ...(Object.keys(m.headings).length ? { headings: Object.fromEntries(Object.keys(m.headings).sort().map((k) => [k, m.headings[k]])) } : {}),
      ...m.extra,
    },
    null,
    1,
  )}\n`

/**
 * Write a changed state back: each board's cards into its folder (new ones get files, changed
 * ones are rewritten, deleted ones go to the Trash, moved ones move folders) and its layout into
 * pelota/.board.json. Returns the new index. Deleting a board from the canvas leaves its folder.
 */
export function persist(before: { boards: Board[]; locs: Map<string, Loc> }, after: PrimerState, index: Index, cache: Cache, now = Date.now(), scope?: string): Index {
  const locs = locsOf(after)
  const prevNodes = new Map(before.boards.flatMap((b) => b.nodes).map((n) => [n.id, n]))
  const liveIds = new Set(after.boards.flatMap((b) => b.nodes).map((n) => n.id))
  // A partial save must reserve other canvases' folders and retain their cache
  // and index entries before checking for deleted boards.
  const untouched = scope === undefined ? [] : index.canvases.filter(c => c.id !== scope)
  const reserved = new Set(untouched.flatMap(c => c.boxes.map(b => b.id)))
  const reservedFolders = new Set(untouched.flatMap(c => c.boxes.map(b => b.folder)))
  const folders = new Set(reservedFolders)
  const taken = (dir: string) => folders.has(dir) || allBoxes(after).some((b) => b.box.data.folder === dir) || (existsSync(join(dir, META)) && !index.canvases.some((c) => c.boxes.some((e) => e.folder === dir)))
  const prevFolder = new Map(index.canvases.flatMap((c) => c.boxes).map((e) => [e.id, e.folder]))

  const canvases: Index['canvases'] = []
  for (const board of after.boards) {
    const entries: BoxEntry[] = []
    for (const box of board.nodes.filter((n): n is Box => n.type === 'primer')) {
      if (reserved.has(box.id)) throw new PrimerError('This board belongs to another canvas.')
      const d = box.data
      if (cache.boards?.[box.id]?.removed) continue // its ~/Pelota folder was removed in Finder
      // A deleted board coming back (Undo): its folder, and its files out of the Trash.
      if (!prevFolder.has(box.id) && cache.boards?.[box.id]) d.folder = restoreBoard(cache, box.id) ?? d.folder
      // Every board has a folder: one of its own when it was made without one.
      if (!d.folder) d.folder = workspaceFor(taken, d.title)
      if (reservedFolders.has(d.folder)) throw new PrimerError('This folder belongs to another canvas.')
      // A workspace Pelota made follows the board's title.
      const want = d.title.trim() && inWorkspaces(d.folder) ? workspaceFor((dir) => dir !== d.folder && taken(dir), d.title) : d.folder
      if (want !== d.folder && dirname(want) === dirname(d.folder) && existsSync(d.folder) && !existsSync(want) && !folderInUse(d.folder)) {
        renameSync(d.folder, want)
        d.folder = want
      }
      folders.add(d.folder)
      entries.push({ id: box.id, folder: d.folder, x: Math.round(box.position.x), y: Math.round(box.position.y), w: Math.round(box.width ?? 420), h: Math.round(box.height ?? 260), ...(d.agents?.length ? { agents: d.agents } : {}) })
      if (!existsSync(d.folder)) {
        if (!inWorkspaces(d.folder)) continue // a repo that moved: write nothing until the person picks it again
        // Finder can move an existing workspace between assemble and persist.
        // Leave the index intact so the next read can follow its file reference.
        if (prevFolder.has(box.id)) throw new PrimerError('The board folder moved during save. Try again.')
        mkdirSync(d.folder, { recursive: true })
      }
      const kids = childrenOf(board, box.id)
      // A checkout can remove a tracked board. Saving unrelated changes must
      // not recreate its layout and block switching back to the original branch.
      if (cache.boxes[box.id]?.seen && !existsSync(join(d.folder, DIR)) &&
          kids.every(n => n.type === 'file' && n.data.guide) && tracked(d.folder)) continue
      if (!prevFolder.has(box.id) && existsSync(join(d.folder, META))) {
        // A board coming back (Undo), or made on a folder that already has one (a cloned repo):
        // its cards are already on disk. With none on the canvas yet, the folder is read as it is.
        if (!kids.length) continue
        for (const [id, l] of readBox({ id: box.id, folder: d.folder, x: 0, y: 0, w: 0, h: 0 }, cache, now).locs) if (!locs.has(id)) locs.set(id, l)
      }
      writeBox(box, board, { prevNodes, locs, beforeLocs: before.locs, liveIds, cache, now, folderOf: (id) => (id === box.id ? d.folder : (allBoxes(after).find((b) => b.box.id === id)?.box.data.folder ?? prevFolder.get(id) ?? '')) })
    }
    canvases.push({ id: board.id, name: board.name, ...(board.archived && { archived: true }), boxes: entries })
  }
  if (scope !== undefined) {
    const updated = canvases[0]
    if (canvases.length !== 1 || updated?.id !== scope) throw new PrimerError('A scoped save must preserve its canvas.')
    canvases.splice(0, 1, ...index.canvases.map(c => c.id === scope ? updated : c))
  }
  // Boards that left the canvas (deleted, or with their canvas): their files go to the Trash.
  const live = new Set(canvases.flatMap((c) => c.boxes.map((e) => e.id)))
  // Never a folder another board still shows (or one inside or around it): those files are its too
  const inUse = canvases.flatMap((c) => c.boxes.map((e) => e.folder))
  const shared = (folder: string) => inUse.some((f) => f === folder || f.startsWith(folder + sep) || folder.startsWith(f + sep))
  for (const [id, folder] of prevFolder) if (!live.has(id) && folder && !shared(folder)) trashBoard(cache, id, folder, now)
  for (const [id, t] of Object.entries(cache.boards ?? {})) if (now - t.at > TRASH_KEEP_MS) delete cache.boards![id]
  for (const id of Object.keys(cache.boxes)) if (!live.has(id)) delete cache.boxes[id]
  return { format: 2, version: index.version, canvases }
}

// What 0.1.35 wrote: an untouched copy is replaced with the current one.
const obsidianCards0135 = `/* Only unfocused Markdown cards in this vault's canvases. */
.canvas-node:not(.is-focused) .canvas-node-content.markdown-embed :is(.inline-title, .metadata-container, .frontmatter-container) {
  display: none !important;
}
.canvas-node:not(:hover):not(.is-focused):has(.canvas-node-content.markdown-embed) > .canvas-node-label {
  opacity: 0;
}
.canvas-node:not(.is-focused) .canvas-node-content.markdown-embed > .markdown-embed-content > .markdown-preview-view {
  padding: 0 10px;
  font-size: 14px;
  line-height: 1.35;
  --p-spacing: 0.5em;
}
`

// Obsidian renders lines after "## Title" as separate blocks. Exclude file cards.
const pelotaHeading = '.canvas-node:not(.is-focused):not(.is-editing):not(:has(> .canvas-node-label)):has(.markdown-preview-sizer > .el-h2):not(:has(.markdown-preview-sizer > :is(.el-ul, .el-ol, .el-pre, .el-table, .el-blockquote)))'
const obsidianCards = `${obsidianCards0135}/* Keep the editor focused on the note's body. */
.canvas-node :is(.inline-title, .metadata-container, .frontmatter-container),
.markdown-source-view.mod-inside-iframe :is(.inline-title, .metadata-container, .frontmatter-container) {
  display: none !important;
}
/* Compact Markdown titles inside cards, including live preview. */
.canvas-node .canvas-node-content.markdown-embed .markdown-preview-view,
.markdown-source-view.mod-inside-iframe {
  --h1-size: 16px;
  --h2-size: 16px;
  --h3-size: 16px;
  --h1-line-height: 1.25;
  --h2-line-height: 1.25;
  --h3-line-height: 1.25;
}
/* Keep heading text and its continuation lines visible. */
${pelotaHeading} > .canvas-node-container {
  contain: none;
  overflow: visible;
  border-color: transparent;
  background: none;
  box-shadow: none;
}
${pelotaHeading} :is(.canvas-node-content, .markdown-embed-content, .markdown-preview-view) {
  overflow: visible !important;
  background: none;
}
${pelotaHeading} .markdown-preview-view {
  padding: 3px 4px !important;
}
${pelotaHeading} :is(h2, p) {
  margin: 0;
  font-size: 21px;
  line-height: 26px;
  font-weight: 600;
  letter-spacing: -0.01em;
  white-space: pre;
}
`

// Optional and off by default, and only for a board Obsidian has opened: it makes .obsidian, Pelota never does.
// Never follow a linked settings folder or replace a custom snippet.
function ensureObsidianSnippet(folder: string) {
  try {
    const settings = join(folder, DIR, '.obsidian')
    if (!lstatSync(settings, { throwIfNoEntry: false })?.isDirectory()) return
    // Obsidian rewrites its window layout constantly: keep that out of a shared board's git status.
    ignoreInBoard(folder, '.obsidian/workspace*.json')
    const dir = join(settings, 'snippets')
    if (!lstatSync(dir, { throwIfNoEntry: false })) mkdirSync(dir)
    if (!lstatSync(dir).isDirectory()) return
    const file = join(dir, 'pelota-cards.css')
    const there = lstatSync(file, { throwIfNoEntry: false })
    if (!there) writeFileSync(file, obsidianCards, { flag: 'wx' })
    else if (there.isFile()) {
      const css = readFileSync(file, 'utf8')
      // Only known, untouched development snippets may be upgraded.
      if (css === obsidianCards) return
      const previous = createHash('sha256').update(css).digest('hex')
      if (css === obsidianCards0135 || previous === '18c2233d619adc0e4d36920b46176038286a6c60cbc557fe1a5847bb66ac1608' ||
          previous === '51fc28e6c6383b34ccf3f9984bcc40e39cc697528d706a16b6d2ddb352b0f363' ||
          previous === 'f18040d042af0c3c48092f8a0087ce8fe0e487f887ca77f1faf244922ef1fd14' ||
          previous === '525b76f6f43f386f4f237eaa4b3814f40cd815ce63ebd2f7e75dc6c91023cd3c') {
        writeIfChanged(file, obsidianCards)
      }
    }
  } catch {
    // Read-only Obsidian settings must never block a board save.
  }
}

function writeBox(
  box: Box,
  board: Board,
  o: { prevNodes: Map<string, Node>; locs: Map<string, Loc>; beforeLocs: Map<string, Loc>; liveIds: Set<string>; cache: Cache; now: number; folderOf: (boxId: string) => string },
) {
  const folder = box.data.folder
  const primer = join(folder, DIR)
  if (!existsSync(primer)) {
    mkdirSync(primer)
    // Commit the board with the project; transcripts can hold secrets, so they stay out.
    writeIfChanged(join(primer, '.gitignore'), 'conversations/\n')
    keepOutByDefault(folder)
  }
  const bc = boxCache(o.cache, box.id)
  if (dirname(folder) === workspaceRoot()) bc.workspaceIdentity ??= workspaceIdentity(folder)
  else delete bc.workspaceIdentity
  const claimed = new Set([...o.locs.values()].filter((l) => l.box === box.id).map((l) => l.rel))
  const cards: Record<string, Layout> = {}
  const headings: Record<string, HeadingLayout> = {}
  const placed: { kid: Node; rel: string }[] = []
  for (const kid of childrenOf(board, box.id)) {
    if (kid.type === 'heading') {
      // No file: its text and place go in .board.json (an empty one isn't kept, like a blank post-it).
      const text = kid.data.text.trim()
      if (!text) continue
      headings[kid.id] = { ...(kid.data.wrap ? { wrap: true } : {}), ...(kid.height && kid.height !== HEADING_H ? { h: kid.height } : {}), text, x: Math.round(kid.position.x), y: Math.round(kid.position.y), ...(kid.width ? { w: Math.round(kid.width) } : {}) }
      placed.push({ kid, rel: '' })
      continue
    }
    let loc = o.locs.get(kid.id)
    const prev = o.prevNodes.get(kid.id)
    const changed = !sameData(prev, kid)
    if (loc && loc.box !== box.id) {
      // Dragged here from another board: its file moves folders.
      const from = join(o.folderOf(loc.box), loc.rel)
      const rel = freeRel(folder, loc.rel, claimed)
      if (existsSync(from) && !(kid.type === 'file' && kid.data.guide)) move(from, join(folder, rel))
      loc = { box: box.id, rel }
      o.locs.set(kid.id, loc)
    }
    if (!loc) {
      // New card, or one coming back from the Trash (Undo).
      const back = Object.values(o.cache.boxes).find((c) => c.trashed[kid.id])?.trashed[kid.id]
      if (back && existsSync(back.to)) {
        const rel = freeRel(folder, back.rel, claimed)
        move(back.to, join(folder, rel))
        for (const c of Object.values(o.cache.boxes)) delete c.trashed[kid.id]
        loc = { box: box.id, rel }
      } else {
        const rel = newRel(folder, kid, claimed)
        if (!rel) continue // still empty; written once it has content
        if (kid.type === 'file' && kid.data.copyFrom) {
          const id = kid.data.copyFrom
          const source = o.locs.get(id) ?? o.beforeLocs.get(id)
          if (!source) throw new PrimerError('The original file is no longer available.')
          // The source may have moved or been deleted earlier in this same save.
          const from = o.cache.boxes[source.box]?.trashed[id]?.to ?? join(o.folderOf(source.box), source.rel)
          const path = join(folder, rel)
          mkdirSync(dirname(path), { recursive: true })
          copyFileSync(from, path, constants.COPYFILE_EXCL)
          kid.data.at = new Date(statSync(path).mtimeMs).toISOString()
          kid.data.name = basename(path)
          delete kid.data.copyFrom
        }
        loc = { box: box.id, rel }
      }
      o.locs.set(kid.id, loc)
      const bytes = cardBytes(kid)
      if (bytes !== null && (!back || changed)) writeIfChanged(join(folder, loc.rel), bytes)
    } else if (changed) {
      const bytes = cardBytes(kid)
      if (bytes !== null) writeIfChanged(join(folder, loc.rel), bytes)
    }
    if (kid.type === 'file' && !kid.data.guide) {
      const before = o.beforeLocs.get(kid.id)
      const previous = before?.box === box.id ? before.rel : loc.rel
      const dest = fileDestination(folder, loc.rel)
      if (dest !== loc.rel) {
        const rel = freeRel(folder, dest, claimed)
        move(join(folder, loc.rel), join(folder, rel))
        loc = { box: box.id, rel }
        o.locs.set(kid.id, loc)
        kid.data.name = basename(rel)
      }
      // A Finder rename can arrive before the next scan. Keep the inode with the card.
      if (previous !== loc.rel && bc.files[previous]) {
        bc.files[loc.rel] = bc.files[previous]
        delete bc.files[previous]
      }
    }
    // Atomic replacement changes the inode. Remember it before unlocking:
    // a Finder rename can happen before the watcher scans the new file.
    if (changed || !bc.files[loc.rel]) {
      const path = join(folder, loc.rel)
      const st = statOf(path)
      if (st) bc.files[loc.rel] = {
        ino: st.ino, size: st.size, mtime: st.mtimeMs,
        hash: st.size <= MAX_FILE_BYTES ? hashOf(path) : undefined,
      }
    }
    cards[loc.rel] = layoutOf(kid)
    placed.push({ kid, rel: loc.rel })
  }
  // Cards deleted from this board go to the Trash (never the guide: it's the project's file).
  for (const [id, loc] of o.beforeLocs) {
    if (loc.box !== box.id || o.liveIds.has(id)) continue
    const prev = o.prevNodes.get(id)
    if (prev?.type === 'file' && prev.data.guide) continue
    trash(o.cache, box.id, id, folder, loc.rel, o.now)
  }
  for (const [id, t] of Object.entries(bc.trashed)) if (o.now - t.at > TRASH_KEEP_MS) delete bc.trashed[id]
  // A layout file that can't be read is the person's to fix (a git conflict): writing a new one
  // would lose the title, headings and every card's place. Cards' own files are still written.
  // The same for one a newer Pelota saved in a format this one doesn't write.
  if (unreadable(folder) || newer(folder)) return
  const was = readMeta(folder)
  const before = new Set([...Object.values(was.cards).map((l) => l.id), ...Object.keys(was.headings)])
  writeIfChanged(join(folder, META), metaJson(keepUnknown(folder, { title: box.data.title, cards, headings })))
  writeCanvas(folder, box, placed, before, was.title)
  ensureObsidianSnippet(folder)
}

/**
 * The board as JSON Canvas, in pelota/board.canvas: a group for the board, and a node for each
 * card (its file, or a link node for a link), in drawing order. Nodes and edges another app added
 * are kept; ones for cards that are gone are dropped.
 */
function writeCanvas(folder: string, box: Box, placed: { kid: Node; rel: string }[], before: Set<string>, previousTitle: string) {
  const prev = readCanvas(folder)
  const prevNodes = (prev?.nodes ?? []).filter(isCanvasNode)
  const group = canvasGroup(prevNodes, box.id, previousTitle)
  const ox = group ? Math.round(group.x) : 0
  const oy = group ? Math.round(group.y) : 0
  const nodes: CanvasNode[] = [{ ...group, id: group?.id ?? box.id, type: 'group', pelotaBoard: true, x: ox, y: oy, width: Math.round(box.width ?? 420), height: Math.round(box.height ?? 260), label: box.data.title }]
  for (const { kid, rel } of placed) {
    if (kid.type === 'file' && kid.data.guide) continue // The guide lives outside the vault.
    const size = estimateSize(kid)
    const link = kid.type === 'source' && kid.data.kind === 'link'
    const geo = { x: ox + Math.round(kid.position.x), y: oy + Math.round(kid.position.y), width: Math.round(size.w), height: Math.round(size.h) }
    // id and type first, then anything another app added to the node, then what Pelota knows now.
    const heading = kid.type === 'heading'
    const node: CanvasNode = { id: kid.id, type: heading ? 'text' : link ? 'link' : 'file', ...geo }
    const what = heading ? { text: `## ${kid.data.text.trim()}` } : link ? { url: kid.data.url } : { file: rel.replace(/^pelota\//, '') }
    Object.assign(node, prevNodes.find((n) => n.id === kid.id), { id: kid.id, type: node.type }, what, geo, kid.type === 'idea' ? { color: '3' } : {})
    if (kid.type === 'idea') delete node.text
    // Older Pelota writers preserve extra JSON Canvas fields even when they truncate text.
    if (heading && kid.data.text.trim().includes('\n')) node.pelotaHeading = kid.data.text.trim()
    else delete node.pelotaHeading
    nodes.push(node)
  }
  const ours = new Set(nodes.map((n) => n.id))
  // Keep unscanned references and section embeds. Redirect arrows from a
  // repeated whole-file placement to the existing Pelota card.
  // Only infer a stale card for a missing file directly inside a managed directory.
  function missingCard(n: CanvasNode) {
    if (n.type !== 'file' || typeof n.file !== 'string') return false
    const rel = projectPath(n.file)
    const parts = rel.split('/')
    return parts.length === 3 && SUBS.includes(parts[1]!) && !existsSync(join(folder, rel))
  }
  const files = new Map(placed.map(({ kid, rel }) => [rel, kid.id]))
  const redirects = new Map<string, string>()
  for (const n of prevNodes) {
    if (ours.has(n.id) || before.has(n.id) || missingCard(n)) continue
    const rel = wholeFile(n)
    const original = rel && files.get(rel)
    if (original && ours.has(original)) redirects.set(n.id, original)
    else if (prev && group && oldFrame(n, group, prev)) redirects.set(n.id, group.id)
    else nodes.push(n)
  }
  const ids = new Set(nodes.map((n) => n.id))
  const endpoint = (id: string) => redirects.get(id) ?? id
  // Retain the original edge objects (labels, arrowheads, colors and sides).
  // Only connections between two distinct post-its are managed here.
  const notes = new Map<string, Set<string>>()
  for (const { kid } of placed) {
    if (kid.type === 'idea') notes.set(kid.id, new Set(branchParents(kid.data.branchFrom)))
  }
  const edges: NonNullable<Canvas['edges']> = []
  const linked = new Set<string>()
  const pair = (from: string, to: string) => JSON.stringify([from, to])
  for (const e of prev?.edges ?? []) {
    if (!e) continue
    const fromNode = endpoint(e.fromNode)
    const toNode = endpoint(e.toNode)
    if (!ids.has(fromNode) || !ids.has(toNode)) continue
    const parents = notes.get(toNode)
    if (fromNode !== toNode && parents && notes.has(fromNode) && !parents.has(fromNode)) continue
    edges.push({ ...e, fromNode, toNode })
    linked.add(pair(fromNode, toNode))
  }
  for (const [toNode, parents] of notes) {
    for (const fromNode of parents) {
      if (fromNode === toNode || !notes.has(fromNode) || linked.has(pair(fromNode, toNode))) continue
      edges.push({ id: randomUUID(), fromNode, toNode, toEnd: 'none' })
    }
  }
  writeIfChanged(join(folder, CANVAS), `${JSON.stringify({ ...prev, nodes, edges }, null, '\t')}\n`)
}

/** Move a board to another folder: its pelota/ folder goes along. */
export function moveBoard(state: PrimerState, boxId: string, to: string) {
  const box = boxOf(state, boxId)!
  const from = box.data.folder
  const path = resolve(to)
  if (path === from) return
  const other = allBoxes(state).find((b) => b.box.id !== boxId && b.box.data.folder === path)
  if (other) throw new PrimerError(`${path} is already the folder of "${other.box.data.title}".`)
  if (hasBoard(path)) throw new PrimerError(`${path} already has a board (a pelota/ folder): show it instead of moving this one there.`)
  if (existsSync(join(from, DIR))) {
    rmSync(join(path, DIR), { recursive: true, force: true })
    move(join(from, DIR), join(path, DIR))
    keepOutByDefault(path) // new to this project: out of git until the person switches that off
  }
  // AGENTS.md in a workspace Pelota made comes along, unless the new folder has its own.
  const guide = GUIDES.find((g) => isFile(join(from, g)))
  if (guide && inWorkspaces(from) && !GUIDES.some((g) => existsSync(join(path, g)))) move(join(from, guide), join(path, guide))
  // A workspace Pelota made and that's now empty goes away.
  if (inWorkspaces(from) && list(from).every((n) => n === '.DS_Store')) rmSync(from, { recursive: true, force: true })
  box.data = { ...box.data, folder: path, title: box.data.title.trim() || existingTitle(path) || basename(path) }
  delete box.data.missing
  delete box.data.workspace
}

/** Whether a folder already holds a board's cards (a pelota/ folder with something in it). */
/**
 * Pelota was called Primer, and a board's cards lived in primer/. Rename it to pelota/ the first
 * time the board is read (only a primer/ that holds a board: one with .board.json).
 */
export function adoptPrimerFolder(folder: string) {
  const old = join(folder, 'primer')
  if (existsSync(join(old, '.board.json')) && !existsSync(join(folder, DIR))) {
    try {
      renameSync(old, join(folder, DIR))
    } catch {
      // read-only or busy: the board shows as new until it can be moved
    }
  }
}

export const hasBoard = (folder: string) => (adoptPrimerFolder(folder), list(join(folder, DIR))).some((n) => !ignored(n) || n === META)

// ---------- From the old format (one pelota.json, files in ~/.pelota/files) ----------

type OldBox = { id: string; type: 'primer'; position: { x: number; y: number }; width?: number; height?: number; data: { title?: string; folders?: string[]; agentsMd?: string } }

/**
 * Turn the old single-file data into folders: each board gets its first linked folder (or a
 * workspace), its files are copied in, and the returned state (with paths) is ready for persist(),
 * which writes the post-its, sketches, sources and layout. Loose cards go to an "Unsorted" board.
 */
export function fromOldState(old: { boards: Board[] }, oldFiles: string): PrimerState {
  const state: PrimerState = { version: 1, boards: [] }
  const locs = locsOf(state)
  const used = new Set<string>()
  const taken = (dir: string) => used.has(dir) || existsSync(join(dir, META))
  for (const canvas of old.boards) {
    const nodes = canvas.nodes as Node[]
    const boxes = nodes.filter((n) => n.type === 'primer') as unknown as OldBox[]
    const loose = nodes.filter((n) => n.type !== 'primer' && !n.parentId)
    if (loose.length) {
      const x = Math.min(...loose.map((n) => n.position.x)) - 24
      const y = Math.min(...loose.map((n) => n.position.y)) - 64
      const id = `unsorted-${canvas.id}`
      boxes.push({ id, type: 'primer', position: { x, y }, width: 480, height: 300, data: { title: 'Unsorted', folders: [] } })
      for (const n of loose) Object.assign(n, { parentId: id, position: { x: n.position.x - x, y: n.position.y - y } })
    }
    const out: Node[] = []
    for (const b of boxes) {
      const title = (b.data.title ?? '').trim()
      let folder = b.data.folders?.[0] ? resolve(b.data.folders[0]) : ''
      if (!folder || used.has(folder)) folder = workspaceFor(taken, title || 'Untitled')
      used.add(folder)
      mkdirSync(folder, { recursive: true })
      out.push({ id: b.id, type: 'primer', position: b.position, width: b.width ?? 480, height: b.height ?? 300, data: { title, folder } })
      const claimed = new Set<string>()
      const kids = nodes.filter((n) => n.parentId === b.id)
      const oldGuide = kids.find((n): n is FileNode => n.type === 'file' && n.data.name === AGENTS_MD)
      const oldBytes = (n: FileNode) => {
        try {
          return readFileSync(join(oldFiles, n.id.replace(/[^\w-]/g, ''), n.data.name))
        } catch {
          return null
        }
      }
      // The guide: the repo's own AGENTS.md/CLAUDE.md wins; different text from Pelota is kept beside it.
      const guideText = oldGuide ? (oldBytes(oldGuide)?.toString('utf8') ?? '') : (b.data.agentsMd ?? '')
      const repoGuide = GUIDES.find((g) => isFile(join(folder, g)))
      const guideId = oldGuide?.id ?? `${b.id}-agents`
      const guidePos = oldGuide?.position ?? { x: 24, y: 64 }
      if (repoGuide) {
        const repoText = readFileSync(join(folder, repoGuide), 'utf8')
        if (guideText.trim() && guideText.trim() !== repoText.trim()) {
          const rel = freeRel(folder, fileRel('AGENTS (from Pelota).md'), claimed)
          writeIfChanged(join(folder, rel), guideText)
          const id = `${guideId}-primer`
          out.push({ id, type: 'file', parentId: b.id, position: { x: guidePos.x + 24, y: guidePos.y + 24 }, width: 200, height: 132, data: { name: basename(rel), kind: 'text' } })
          locs.set(id, { box: b.id, rel })
        }
        locs.set(guideId, { box: b.id, rel: repoGuide })
      } else {
        if (guideText.trim()) writeIfChanged(join(folder, AGENTS_MD), guideText)
        locs.set(guideId, { box: b.id, rel: AGENTS_MD })
      }
      const guideNode: Node = { id: guideId, type: 'file', parentId: b.id, position: guidePos, width: oldGuide?.width ?? 200, height: oldGuide?.height ?? 132, data: { name: repoGuide ?? AGENTS_MD, kind: 'text', guide: true } }
      if (!oldGuide) {
        // A new card: top left when that spot is free, else the first free slot.
        const tmp: Board = { id: '', name: '', nodes: [out.find((n) => n.id === b.id)!, ...kids.filter((k) => k.type !== 'file' || k !== oldGuide)] }
        out.push(free(tmp, b.id, { x: 24, y: 64, w: 200, h: 132 }) ? guideNode : { ...place(tmp, b.id, guideNode), parentId: b.id })
      } else out.push(guideNode)
      for (const k of kids) {
        if (k === oldGuide) continue
        if (k.type === 'file') {
          const bytes = oldBytes(k)
          if (!bytes) continue
          const rel = newRel(folder, k, claimed)!
          writeIfChanged(join(folder, rel), bytes)
          locs.set(k.id, { box: b.id, rel })
        }
        out.push(k)
      }
    }
    state.boards.push({ id: canvas.id, name: canvas.id === 'board-1' && /^(My board|Board #1)$/.test(canvas.name) ? 'Canvas — 1' : canvas.name, nodes: [...out.filter((n) => n.type === 'primer'), ...out.filter((n) => n.type !== 'primer')] })
  }
  return state
}
