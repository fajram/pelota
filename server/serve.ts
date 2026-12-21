// `pelota`: the canvas without Vite. Serves the built app (dist/) and the local API on
// 127.0.0.1, then opens the browser. If Pelota is already running, it just opens it.
//
//   The first run asks whether to start at login (Enter: yes), or turns it on with no Terminal (server/login.ts).
//   pelota --uninstall   remove everything Pelota installed (server/uninstall.ts); the boards stay in their folders
//   pelota --no-login    stop starting it at login (remembered: it won't turn itself back on)
//   pelota --login       start it at login again (--install still works too)
//   PELOTA_PORT=4417   PELOTA_NO_OPEN=1 (don't open a browser)
import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { extname, join, normalize, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { handler } from './api.ts'
import { agentsFromPrimer, refreshClaudePlugin } from './connect.ts'
import { autoStartAtLogin, handOffToLoginItem, isLoginInstance, loginPlist, retirePrimerLoginItem, setStartsAtLogin } from './login.ts'
import { uninstall } from './uninstall.ts'
import { ensureWatching } from './watch.ts'

// The native shell owns its server. Only load the canvas after this child
// has bound its port, and never install a login item or adopt another server.
const desktop = process.argv[2] === '--desktop'
const flag = process.argv.slice(2).find((a) => a === '--login' || a === '--install' || a === '--no-login' || a === '--uninstall')
if (flag === '--uninstall') process.exit(await uninstall(Number(process.env.PELOTA_PORT) || 4417))
if (flag) {
  try {
    const on = flag === '--login' || flag === '--install'
    await setStartsAtLogin(on)
    console.log(
      on
        ? `Pelota now starts when you log in, and is running at http://localhost:${Number(process.env.PELOTA_PORT) || 4417}.\nTo stop that: npx pelota --no-login`
        : 'Pelota no longer starts when you log in.',
    )
    process.exit(0)
  } catch (e) {
    console.error(e instanceof Error ? e.message : e)
    process.exit(1)
  }
}

const DIST = fileURLToPath(new URL('../dist/', import.meta.url))
const PORT = Number(process.env.PELOTA_PORT) || 4417
const URL_ = `http://localhost:${PORT}`
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.ico': 'image/x-icon',
}

const openBrowser = () => {
  if (process.env.PELOTA_NO_OPEN) return
  execFile(process.platform === 'darwin' ? 'open' : 'xdg-open', [URL_], () => {})
}

const server = createServer(async (req, res) => {
  // Only this machine, by name too (a web page can't reach it through a DNS trick).
  const host = (req.headers.host ?? '').replace(/:\d+$/, '')
  if (host !== 'localhost' && host !== '127.0.0.1') {
    res.statusCode = 403
    return res.end()
  }
  const url = req.url ?? '/'
  if (url === '/api' || url.startsWith('/api/') || url.startsWith('/api?')) {
    req.url = url.slice(4) || '/'
    return handler(req, res, () => {
      res.statusCode = 404
      res.end()
    })
  }
  let path: string
  try {
    path = decodeURIComponent(new URL(url, URL_).pathname)
  } catch {
    res.statusCode = 400
    return res.end()
  }
  const file = normalize(join(DIST, path === '/' ? 'index.html' : path))
  if (!file.startsWith(DIST.endsWith(sep) ? DIST : DIST + sep)) {
    res.statusCode = 403
    return res.end()
  }
  for (const candidate of [file, join(DIST, 'index.html')]) {
    try {
      const body = await readFile(candidate)
      res.setHeader('Content-Type', TYPES[extname(candidate)] ?? 'application/octet-stream')
      if (candidate.includes(`${sep}assets${sep}`)) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
      return res.end(body)
    } catch {
      // try the next
    }
  }
  res.statusCode = 404
  res.end('Pelota isn’t built. Run: npm run build')
})

server.on('error', async (e: NodeJS.ErrnoException) => {
  if (desktop || e.code !== 'EADDRINUSE') throw e
  try {
    await fetch(`${URL_}/api/version`)
    console.log(`Pelota is already running at ${URL_}`)
    openBrowser()
    process.exit(0)
  } catch {
    console.error(`Port ${PORT} is taken. Try PELOTA_PORT=4418 npx pelota`)
    process.exit(1)
  }
})

// Start at login: asked the first time (on by default with no Terminal to ask in). When
// it's on, its copy serves and this one just opens the canvas, so closing Terminal doesn't stop Pelota.
if (!desktop) await retirePrimerLoginItem()
const autoOn = !desktop && await autoStartAtLogin()
if (!desktop && await handOffToLoginItem(URL_)) {
  console.log(
    `Pelota is running in the background at ${URL_}. You can close this window.\n` +
      (autoOn ? 'It now starts when you log in, so it’s always running. To turn that off: npx pelota --no-login' : 'It starts when you log in. To turn that off: npx pelota --no-login'),
  )
  openBrowser()
  process.exit(0)
}

server.listen(PORT, '127.0.0.1', () => {
  ensureWatching()
  if (desktop) {
    process.stdin.once('end', () => process.exit(0))
    process.stdin.resume()
    console.log('PELOTA_READY')
    return
  }
  void agentsFromPrimer().then(refreshClaudePlugin) // agents set up by Primer (the old name), then Claude Code's copy of the plugin, if Pelota changed since
  if (isLoginInstance()) console.log(`Pelota started at login (${loginPlist()}), at ${URL_}`)
  else console.log(`Pelota is running at ${URL_}\nKeep this window open while you use it, or run npx pelota --login to start it at login. Press Ctrl+C to stop.`)
  openBrowser()
})
