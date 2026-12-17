// Loaded only in OpenCode sessions launched from a Pelota board.
import { realpathSync } from 'node:fs'
import { saveConversation } from './conversations.ts'
import { readState } from './db.ts'
import { findBox } from './ops.ts'

type Request = { path: { id: string } }
type Session = { directory: string; parentID?: string; time: { created: number } }
type Message = {
  info: { role: string; summary?: boolean | object }
  parts: { type: string; text?: string; synthetic?: boolean; ignored?: boolean }[]
}
type Client = { session: {
  get(req: Request): Promise<{ data?: Session }>
  messages(req: Request): Promise<{ data?: Message[] }>
} }

export async function Pelota({ client }: { client: Client }) {
  const box = process.env.PELOTA_BOX
  return {
    async event({ event }: { event: { type: string; properties: { sessionID: string } } }) {
      if (!box || event.type !== 'session.idle') return
      const id = event.properties.sessionID
      const req = { path: { id } }
      try {
        const { data: session } = await client.session.get(req)
        if (!session || session.parentID) return
        const { data } = await client.session.messages(req)
        if (!data) return
        const folder = findBox(readState(), box).box.data.folder
        if (realpathSync(session.directory) !== realpathSync(folder)) return
        const turns = []
        for (const { info, parts } of data) {
          if (info.summary === true || (info.role !== 'user' && info.role !== 'assistant')) continue
          const text = parts.filter(p => p.type === 'text' && !p.synthetic && !p.ignored).map(p => p.text).join('\n').trim()
          if (!text) continue
          // Skip Pelota's automatic introduction and the reply it generates.
          if (!turns.length && (info.role !== 'user' || text.startsWith('Use pelota_get_board for the current folder. '))) continue
          turns.push({ who: info.role === 'user' ? 'You' : 'OpenCode', text })
        }
        if (turns.length) saveConversation(box, 'OpenCode', id, new Date(session.time.created), turns)
      } catch {
        console.warn('Pelota could not save this OpenCode conversation.')
      }
    },
  }
}
