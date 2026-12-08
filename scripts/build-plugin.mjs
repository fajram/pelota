// Bundles the MCP server and the session hook into plugin/server/ as standalone files
// (no node_modules needed), so the plugin works wherever it's installed.
import { build } from 'rolldown'

for (const [input, file] of [
  ['server/mcp.ts', 'plugin/server/primer-mcp.mjs'],
  ['server/hook.ts', 'plugin/server/primer-hook.mjs'],
  ['server/session-end.ts', 'plugin/server/primer-session-end.mjs'],
  ['server/codex-import.ts', 'plugin/server/primer-codex-import.mjs'],
]) {
  await build({ input, platform: 'node', output: { file, format: 'esm', minify: false }, logLevel: 'warn' })
  console.log('built', file)
}
