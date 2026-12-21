// Bundles the MCP server and the session hook into plugin/server/ as standalone files
// (no node_modules needed), so the plugin works wherever it's installed.
import { build } from 'rolldown'
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'

const { name, description } = JSON.parse(readFileSync('plugin/.claude-plugin/plugin.json', 'utf8'))
const marketplace = { name, owner: { name: 'Pelota' }, plugins: [{ name, source: './plugin', description }] }
mkdirSync('.claude-plugin', { recursive: true })
writeFileSync('.claude-plugin/marketplace.json', JSON.stringify(marketplace, null, 2) + '\n')

for (const [input, file] of [
  ['server/mcp.ts', 'plugin/server/pelota-mcp.mjs'],
  ['server/hook.ts', 'plugin/server/pelota-hook.mjs'],
  ['server/session-end.ts', 'plugin/server/pelota-session-end.mjs'],
  ['server/stop.ts', 'plugin/server/pelota-stop.mjs'],
  ['server/opencode.ts', 'plugin/server/pelota-opencode.mjs'],
  ['server/codex-import.ts', 'plugin/server/pelota-codex-import.mjs'],
  // `pelota` (npx pelota / npm start): serves dist/ and the API. Lives in bin/ so the
  // package root (one folder up) is where launch.ts and connect.ts expect it.
  ['server/serve.ts', 'bin/pelota.mjs'],
]) {
  const banner = file.startsWith('bin/') ? '#!/usr/bin/env node' : undefined
  // The parser's UMD entry leaves relative require calls in a standalone bundle.
  const resolve = { alias: { 'jsonc-parser': 'jsonc-parser/lib/esm/main.js' } }
  await build({ input, platform: 'node', resolve, output: { file, format: 'esm', minify: false, banner }, logLevel: 'warn' })
  if (banner) chmodSync(file, 0o755)
  console.log('built', file)
}
