// Local API for the web app, mounted into the Vite dev server at /api.
// The app reads and writes the same file the MCP server uses (~/.primer/primer.json).
//
//   GET  /api/state    → PrimerState
//   GET  /api/version  → { version }   (polled, to pick up agents' changes)
//   POST /api/patch    → { boardId, upserts, removes } → { version }
//   POST /api/boards   → { op: create | rename | delete, … } → { version }
//   GET  /api/agents   → { agents: AgentStatus[] }   (which agents are here, connected or not)
//   POST /api/agents/connect → { id, off? } → { agents }   (connect, or disconnect with off)
//   GET  /api/dock     → { agents: DockAgent[] }   (agents to drag onto boxes)
//   POST /api/launch   → { agent, box } → { folder, linked }   (open a local agent on a box)
//   POST /api/files    → { box, name, kind, text | base64, position?, size? } → { node }   (add a file)
//   POST /api/files/text → { id, text }; POST /api/files/rename → { id, name }
//   GET  /api/files/text?id= → { text };  GET /api/file/<id> → the file's bytes (images)
//   POST /api/box      → { op: unlink-folder | choose-folder | reveal-folder, box, folder? }
import type { IncomingMessage, ServerResponse } from 'node:http'
import { fileURLToPath } from 'node:url'
import type { Connect, Plugin } from 'vite'
import { z } from 'zod'
import { agentStatuses, connectAgent, disconnectAgent } from './connect.ts'
import { dataFile, mutate, readState } from './db.ts'
import { chooseFolder, dockAgents, launch, revealFolder } from './launch.ts'
import { putFile, readBytes, renameFile, writeText } from './files.ts'
import { applyPatch, boardOp, findBox, PrimerError, unlinkFolder } from './ops.ts'
import type { StoredNode } from '../src/model.ts'

const MAX_BODY_BYTES = 30_000_000 // images arrive as base64
/** The repo folder, for the Connect panel's setup commands. */
const ROOT = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '')

const Patch = z.object({
  boardId: z.string(),
  upserts: z.array(z.object({ id: z.string(), type: z.enum(['idea', 'source', 'primer', 'file', 'drawing']) }).passthrough()).max(5000),
  removes: z.array(z.string()).max(5000),
})
const BoardOp = z.discriminatedUnion('op', [
  z.object({ op: z.literal('create'), id: z.string(), name: z.string().max(200) }),
  z.object({ op: z.literal('rename'), id: z.string(), name: z.string().max(200) }),
  z.object({ op: z.literal('delete'), id: z.string() }),
])
const NewFile = z.object({
  box: z.string(),
  name: z.string().min(1).max(200),
  kind: z.enum(['text', 'image']),
  text: z.string().optional(),
  base64: z.string().optional(),
  position: z.object({ x: z.number(), y: z.number() }).optional(),
  size: z.object({ w: z.number().min(40).max(4000), h: z.number().min(40).max(4000) }).optional(),
})
const MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', heic: 'image/heic' }

const BoxOp = z.discriminatedUnion('op', [
  z.object({ op: z.literal('unlink-folder'), box: z.string(), folder: z.string() }),
  z.object({ op: z.literal('choose-folder'), box: z.string() }),
  z.object({ op: z.literal('reveal-folder'), box: z.string(), folder: z.string() }),
])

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

const handler: Connect.NextHandleFunction = async (req, res, next) => {
  const path = (req.url ?? '').split('?')[0]
  if (!fromThisApp(req)) return send(res, 403, { error: 'Forbidden' })
  try {
    if (req.method === 'GET' && path === '/state') return send(res, 200, { ...readState(), file: dataFile(), root: ROOT })
    if (req.method === 'GET' && path === '/agents') return send(res, 200, { agents: await agentStatuses() })
    if (req.method === 'GET' && path === '/dock') return send(res, 200, { agents: await dockAgents() })
    if (req.method === 'GET' && path.startsWith('/file/')) {
      const got = readBytes(readState(), decodeURIComponent(path.slice(6)))
      if (!got) return send(res, 404, { error: 'Missing.' })
      const ext = got.node.data.name.split('.').pop()?.toLowerCase() ?? ''
      res.statusCode = 200
      res.setHeader('Content-Type', got.node.data.kind === 'image' ? (MIME[ext] ?? 'application/octet-stream') : 'text/plain; charset=utf-8')
      res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'")
      res.setHeader('Cache-Control', 'no-cache')
      return res.end(got.bytes)
    }
    if (req.method === 'GET' && path === '/files/text') {
      const id = new URL(req.url ?? '', 'http://x').searchParams.get('id') ?? ''
      const got = readBytes(readState(), id)
      return send(res, 200, { text: got ? got.bytes.toString('utf8') : '' })
    }
    if (req.method === 'GET' && path === '/version') return send(res, 200, { version: readState().version })
    if (req.method === 'POST') {
      if (!req.headers['content-type']?.includes('application/json')) return send(res, 415, { error: 'Expected JSON.' })
      const body = await readBody(req)
      if (path === '/patch') {
        const p = Patch.parse(body)
        const { version } = mutate((s) => applyPatch(s, p.boardId, p.upserts as unknown as StoredNode[], p.removes))
        return send(res, 200, { version })
      }
      if (path === '/boards') {
        const op = BoardOp.parse(body)
        return send(res, 200, { version: mutate((s) => boardOp(s, op)).version })
      }
      if (path === '/files') {
        const f = NewFile.parse(body)
        const bytes = f.kind === 'image' ? Buffer.from(f.base64 ?? '', 'base64') : (f.text ?? '')
        const { result, version } = mutate((s) => {
          const r = putFile(s, f.box, { name: f.name, kind: f.kind }, bytes, { size: f.size })
          if (f.position && r.created) r.node.position = { x: Math.round(f.position.x), y: Math.round(f.position.y) }
          return r.node
        })
        return send(res, 200, { node: result, version })
      }
      if (path === '/files/text') {
        const { id, text } = z.object({ id: z.string(), text: z.string().max(5_000_000) }).parse(body)
        return send(res, 200, { node: mutate((s) => writeText(s, id, text)).result })
      }
      if (path === '/files/rename') {
        const { id, name } = z.object({ id: z.string(), name: z.string().min(1).max(200) }).parse(body)
        return send(res, 200, { node: mutate((s) => renameFile(s, id, name)).result })
      }
      if (path === '/agents/connect') {
        const { id, off } = z.object({ id: z.enum(['claude-code', 'codex']), off: z.boolean().optional() }).parse(body)
        await (off ? disconnectAgent(id) : connectAgent(id))
        return send(res, 200, { agents: await agentStatuses() })
      }
      if (path === '/launch') {
        const { agent, box } = z.object({ agent: z.enum(['claude-code', 'codex']), box: z.string() }).parse(body)
        return send(res, 200, await launch(agent, box))
      }
      if (path === '/box') {
        const op = BoxOp.parse(body)
        if (op.op === 'choose-folder') return send(res, 200, { folder: await chooseFolder(op.box) })
        if (op.op === 'reveal-folder') {
          // Only folders linked to the box, so this can't open arbitrary paths.
          if (!findBox(readState(), op.box).box.data.folders.includes(op.folder)) return send(res, 400, { error: 'Not linked.' })
          await revealFolder(op.folder)
          return send(res, 200, {})
        }
        const { version } = mutate((s) => unlinkFolder(s, op.box, op.folder))
        return send(res, 200, { version })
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
    name: 'primer-api',
    configureServer(server) {
      server.middlewares.use('/api', handler)
    },
  }
}
