// Local API for the web app, mounted into the Vite dev server at /api.
// The app reads and writes the same boards the MCP server uses (each in its own folder).
//
//   GET  /api/state    → PrimerState
//   GET  /api/version  → { version }
//   GET  /api/events   → server-sent events: { version } whenever anything changed (agents, folders, saves)
//   POST /api/patch    → { boardId, upserts, removes } → { version }
//   POST /api/boards   → { op: create | rename | delete, … } → { version }
//   GET  /api/agents   → { agents: AgentStatus[] }   (which agents are here, connected or not)
//   POST /api/agents/connect → { id, off? } → { agents }   (connect, or disconnect with off)
//   GET  /api/dock     → { agents: DockAgent[] }   (available agents and editors)
//   POST /api/launch   → { agent, box } → { folder, linked }   (open a local agent on a box)
//   POST /api/files    → { box, name, kind, text | base64, position?, size? } → { node }   (add a file)
//   POST /api/editor   → { box, pick? } (a folder or a project file)
//   POST /api/open     → { id }   (open a file card in its own app)
//   POST /api/files/text → { id, text }; POST /api/files/rename → { id, name }
//   GET  /api/files/text?id= → { text };  GET /api/file/<id> → the file's bytes (images)
//   POST /api/box      → { op: choose-folder | reveal-folder, box }
//   POST /api/drop-folder → { name, entries, canvas?, x, y } → { box, folder, existed } | null   (a folder dropped on the canvas)
//   POST /api/sample → { canvas?, x, y } → { box, existed }   (Try a sample board: server/sample.ts)
//   POST /api/start    → { pick, canvas? } → { box, title, imported } | null   (first board, from a project folder)
import type { IncomingMessage, ServerResponse } from 'node:http'
import { fileURLToPath } from 'node:url'
import type { Connect, Plugin } from 'vite'
import { z } from 'zod'
import { agentStatuses, connectAgent, disconnectAgent, agentsFromPrimer, refreshClaudePlugin } from './connect.ts'
import { archiveCanvas, dataFile, readCanvas, mutate, readState, readVersion } from './db.ts'
import { chooseFolder, connectEditor, dockAgents, editorStatuses, dropFolder, launch, openEditor, openFile, revealFile, revealFolder, showTerminal } from './launch.ts'
import { makeSample } from './sample.ts'
import { startsAtLogin, takeAutoNotice } from './login.ts'
import { prepareCopies, pathOf, putFile, readBytes, renameFile, writeText } from './files.ts'
import { extOf, IMAGE_MIME } from './folders.ts'
import { projectSource } from './projectSource.ts'
import { matchCodeFile, noteLinks, pickedFile, searchProject } from './links.ts'
import { activeEditors } from './editorAccess.ts'
import { applyPatch, boardOp, findBox, PrimerError } from './ops.ts'
import { bringBack, archivedOn, archiveCards } from './archive.ts'
import { contributors } from './contributors.ts'
import { gitState, keepOutOfGit } from './git.ts'
import { runningAgents } from './running.ts'
import { writeSelection } from './selection.ts'
import { ensureWatching, onVersion } from './watch.ts'
import type { StoredNode } from '../src/model.ts'

const MAX_BODY_BYTES = 30_000_000 // images arrive as base64
/** The repo folder, for the Connect panel's setup commands. */
const ROOT = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '')

const Patch = z.object({
  branchEdits: z.array(z.string()).optional(),
  bases: z.record(z.string(), z.string()).optional(),
  boardId: z.string(),
  upserts: z.array(z.object({ id: z.string(), type: z.enum(['idea', 'source', 'primer', 'file', 'drawing', 'heading']) }).passthrough()).max(5000),
  removes: z.array(z.string()).max(5000),
})
const BoardOp = z.discriminatedUnion('op', [
  z.object({ op: z.literal('archive'), id: z.string(), archived: z.boolean() }),
  z.object({ op: z.literal('create'), id: z.string(), name: z.string().max(200) }),
  z.object({ op: z.literal('rename'), id: z.string(), name: z.string().max(200) }),
  z.object({ op: z.literal('delete'), id: z.string() }),
])
const NewFile = z.object({
  box: z.string(),
  name: z.string().min(1).max(200),
  kind: z.enum(['text', 'image', 'other']),
  text: z.string().optional(),
  base64: z.string().optional(),
  position: z.object({ x: z.number(), y: z.number() }).optional(),
  size: z.object({ w: z.number().min(40).max(4000), h: z.number().min(40).max(4000) }).optional(),
})

const BoxOp = z.object({ op: z.enum(['choose-folder', 'reveal-folder']), box: z.string() })

function send(res: ServerResponse, status: number, body: unknown) {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json')
  res.setHeader('Cache-Control', 'no-store')
  res.end(JSON.stringify(body))
}

/** Only the app itself may write, so other websites can't change your data. */
function fromThisApp(req: IncomingMessage): boolean {
  const origin = req.headers.origin
  if (!origin) return req.method === 'GET'
  try {
    return new URL(origin).host === req.headers.host
  } catch {
    return false
  }
}

function readBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let body = ''
    // A UTF-8 character can span adjacent chunks of a source file.
    req.setEncoding('utf8')
    req.on('data', (chunk) => {
      body += chunk
      if (body.length > MAX_BODY_BYTES) {
        reject(new Error('Request too large.'))
        req.destroy()
      }
    })
    req.on('end', () => {
      try {
        resolve(JSON.parse(body))
      } catch {
        reject(new Error('Invalid JSON.'))
      }
    })
    req.on('error', reject)
  })
}

function eventStream(res: ServerResponse, subscribe: (emit: (event: unknown) => void) => () => void) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' })
  const stop = subscribe((event) => res.write(`data: ${JSON.stringify(event)}\n\n`))
  const ping = setInterval(() => res.write(': ping\n\n'), 25_000)
  res.once('close', () => {
    stop()
    clearInterval(ping)
  })
}

export const handler: Connect.NextHandleFunction = async (req, res, next) => {
  const url = req.url ?? ''
  const path = url.split('?', 1)[0]
  const param = (key: string) => new URL(url, 'http://x').searchParams.get(key) ?? ''
  if (!fromThisApp(req)) return send(res, 403, { error: 'Forbidden' })
  try {
    const scope = param('canvas') || undefined
    if (req.method === 'GET' && path === '/state') {
      const state = new URL(url, 'http://x').searchParams.has('canvas') ? readCanvas(scope ?? '') : readState()
      return send(res, 200, { ...state, file: dataFile(), root: ROOT })
    }
    if (req.method === 'GET' && path === '/agents') return send(res, 200, { agents: await agentStatuses() })
    if (req.method === 'GET' && path === '/dock') {
      const [agents, editors] = await Promise.all([dockAgents(), editorStatuses(param('box'))])
      return send(res, 200, { agents, editors })
    }
    if (req.method === 'GET' && path === '/login-item') return send(res, 200, { on: startsAtLogin(), auto: takeAutoNotice() })
    if (req.method === 'GET' && path.startsWith('/file/')) {
      const got = readBytes(readState(scope), decodeURIComponent(path.slice(6)))
      if (!got) return send(res, 404, { error: 'Missing.' })
      res.statusCode = 200
      res.setHeader('Content-Type', got.node.data.kind === 'image' ? (IMAGE_MIME[extOf(got.node.data.name)] ?? 'application/octet-stream') : 'text/plain; charset=utf-8')
      res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'")
      res.setHeader('Cache-Control', 'no-cache')
      return res.end(got.bytes)
    }
    if (req.method === 'GET' && path === '/files/text') {
      const id = param('id')
      const got = readBytes(readState(scope), id)
      return send(res, 200, { text: got ? got.bytes.toString('utf8') : '' })
    }
    if (req.method === 'GET' && path === '/events') {
      ensureWatching()
      return eventStream(res, (emit) => {
        emit({ version: readVersion() })
        return onVersion((version) => emit({ version }))
      })
    }
    if (req.method === 'GET' && path === '/running') return send(res, 200, { running: await runningAgents(), editors: activeEditors() })
    if (req.method === 'GET' && path === '/contributors') return send(res, 200, await contributors(readState(scope), param('canvas')))
    if (req.method === 'GET' && path === '/git') {
      const { box } = findBox(readState(scope), param('box'))
      return send(res, 200, { state: gitState(box.data.folder) })
    }
    if (req.method === 'GET' && path === '/archive') return send(res, 200, { notes: archivedOn(param('box'), scope) })
    if (req.method === 'GET' && path === '/version') {
      ensureWatching()
      return send(res, 200, { version: readVersion() })
    }
    if (req.method === 'POST') {
      if (!req.headers['content-type']?.includes('application/json')) return send(res, 415, { error: 'Expected JSON.' })
      const body = await readBody(req)
      if (path === '/patch') {
        const p = Patch.parse(body)
        const upserts = p.upserts as unknown as StoredNode[]
        // A pasted file can have its source on a different canvas.
        const copying = upserts.some(n => n.type === 'file' && n.data?.copyFrom)
        const { version, result } = mutate((s) => {
          const files = prepareCopies(s, p.boardId, upserts)
          const diverged = applyPatch(s, p.boardId, upserts, p.removes, p.bases, p.branchEdits)
          return { copies: files, diverged }
        }, copying ? undefined : p.boardId)
        return send(res, 200, { version, ...result })
      }
      if (path === '/selection') {
        const s = z.object({ box: z.string().nullable(), ids: z.array(z.string()).max(1000) }).parse(body)
        writeSelection(s.box, s.ids)
        return send(res, 200, {})
      }
      if (path === '/boards') {
        const op = BoardOp.parse(body)
        if (op.op === 'archive') {
          const version = archiveCanvas(op.id, op.archived)
          ensureWatching()
          return send(res, 200, { version })
        }
        return send(res, 200, { version: mutate((s) => boardOp(s, op)).version })
      }
      if (path === '/files') {
        const f = NewFile.parse(body)
        const bytes = f.base64 !== undefined ? Buffer.from(f.base64, 'base64') : (f.text ?? '')
        const { result, version } = mutate((s) => {
          const r = putFile(s, f.box, { name: f.name, kind: f.kind }, bytes, { size: f.size })
          if (f.position && r.created) r.node.position = { x: Math.round(f.position.x), y: Math.round(f.position.y) }
          return r.node
        }, scope)
        return send(res, 200, { node: result, version })
      }
      if (path === '/files/text') {
        const { id, text } = z.object({ id: z.string(), text: z.string().max(5_000_000) }).parse(body)
        return send(res, 200, { node: mutate((s) => writeText(s, id, text), scope).result })
      }
      if (path === '/files/rename') {
        const { id, name } = z.object({ id: z.string(), name: z.string().min(1).max(200) }).parse(body)
        return send(res, 200, { node: mutate((s) => renameFile(s, id, name), scope).result })
      }
      if (path === '/open' || path === '/reveal') {
        const { id } = z.object({ id: z.string() }).parse(body)
        const file = pathOf(readState(scope), id)
        if (path === '/reveal') await revealFile(file)
        else await openFile(file)
        return send(res, 200, {})
      }
      if (path === '/agents/connect') {
        const { id, off } = z.object({ id: z.enum(['claude-code', 'codex']), off: z.boolean().optional() }).parse(body)
        await (off ? disconnectAgent(id) : connectAgent(id))
        return send(res, 200, { agents: await agentStatuses() })
      }
      if (path === '/editor/mcp') {
        const { editor } = z.object({ editor: z.enum(['VS Code', 'Cursor']) }).strict().parse(body)
        await connectEditor(editor)
        return send(res, 200, {})
      }
      if (path === '/launch') {
        const o = z.object({ agent: z.enum(['claude-code', 'codex', 'opencode']), box: z.string() }).parse(body)
        return send(res, 200, await launch(o.agent, o.box, scope))
      }
      if (path === '/running/show') {
        const target = z.union([
          z.object({ box: z.string().min(1), agent: z.enum(['Claude Code', 'Codex', 'OpenCode']), session: z.string().length(64).optional() }).strict(),
          z.object({}).strict().transform(() => undefined),
        ]).parse(body)
        await showTerminal(target)
        return send(res, 200, {})
      }
      if (path === '/sample') {
        const o = z.object({ canvas: z.string().optional(), x: z.number(), y: z.number() }).parse(body)
        return send(res, 200, makeSample(o))
      }
      if (path === '/drop-folder') {
        const o = z.object({ name: z.string().min(1).max(255), entries: z.array(z.string().max(255)).max(2000), canvas: z.string().optional(), x: z.number(), y: z.number() }).parse(body)
        const dropped = await dropFolder(o)
        if (dropped) ensureWatching()
        return send(res, 200, { dropped })
      }
      if (path === '/archive') {
        const op = z.union([z.object({ op: z.literal('archive'), ids: z.array(z.string()).min(1).max(200) }), z.object({ op: z.literal('restore'), box: z.string(), file: z.string().max(255) })]).parse(body)
        if (op.op === 'archive') return send(res, 200, { archived: archiveCards(op.ids, 'person', scope) })
        return send(res, 200, { id: bringBack(op.box, op.file, scope) ?? null })
      }
      if (path === '/git') {
        const op = z.object({ box: z.string(), keepOut: z.boolean() }).parse(body)
        return send(res, 200, { state: keepOutOfGit(findBox(readState(scope), op.box).box.data.folder, op.keepOut) })
      }
      if (path === '/search') {
        const op = z.object({ box: z.string(), query: z.string().trim().min(1).max(256) }).parse(body)
        const controller = new AbortController()
        res.once('close', () => controller.abort())
        const hits = await searchProject(readState(scope), op.box, op.query, controller.signal)
        if (!res.destroyed) send(res, 200, hits)
        return
      }
      if (path === '/links' && body && typeof body === 'object' && 'codeName' in body) {
        const op = z.object({ box: z.string(), codeName: z.string().max(1024), text: z.string().max(1024 * 1024) }).parse(body)
        return send(res, 200, { path: await matchCodeFile(readState(scope), op.box, op.codeName, op.text) })
      }
      if (path === '/links') {
        const op = z.object({ box: z.string(), files: z.array(z.string().max(4096)).max(4096).optional() }).parse(body)
        return send(res, 200, await noteLinks(readState(scope), op.box, op.files))
      }
      if (path === '/editor' || path === '/project-source') {
        const editor = z.enum(['VS Code', 'Cursor']).optional()
        const box = z.string()
        const pick = z.string().max(4096)
        const state = readState(scope)
        if (path === '/editor') {
          const op = z.object({ box, pick: pick.optional(), editor }).strict().parse(body)
          const folder = findBox(state, op.box).box.data.folder
          await openEditor(folder, op.pick === undefined ? undefined : await pickedFile(folder, op.pick), op.editor)
          return send(res, 200, {})
        }
        const edit = z.object({ version: z.string(), text: z.string().max(1024 * 1024) }).optional()
        const op = z.object({ box, pick, edit }).strict().parse(body)
        const folder = findBox(state, op.box).box.data.folder
        return send(res, 200, projectSource(folder, await pickedFile(folder, op.pick), op.edit))
      }
      if (path === '/box') {
        const op = BoxOp.parse(body)
        if (op.op === 'choose-folder') {
          const r = await chooseFolder(op.box, scope)
          // A file can arrive immediately, before the index change event.
          if (r) ensureWatching()
          return send(res, 200, { folder: r?.folder ?? null, how: r?.how ?? null })
        }
        // Only the box's own folder, so this can't open arbitrary paths.
        await revealFolder(findBox(readState(scope), op.box).box.data.folder)
        return send(res, 200, {})
      }
    }
  } catch (e) {
    if (e instanceof z.ZodError) return send(res, 400, { error: 'Invalid request.' })
    if (e instanceof PrimerError) return send(res, 409, { error: e.message })
    return send(res, 500, { error: e instanceof Error ? e.message : 'Failed.' })
  }
  next()
}

export function apiPlugin(): Plugin {
  return {
    name: 'pelota-api',
    configureServer(server) {
      server.middlewares.use('/api', handler)
      ensureWatching()
      void agentsFromPrimer().then(refreshClaudePlugin) // agents set up by Primer (the old name), then Claude Code's copy of the plugin, if Pelota changed since
    },
  }
}
