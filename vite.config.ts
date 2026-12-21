import react from '@vitejs/plugin-react'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { defineConfig } from 'vite'
import { apiPlugin } from './server/api.ts'

/** Mermaid's ELK layout is 1.5 MB and rarely asked for: draw those diagrams with its dagre layout. */
function mermaidWithoutElk() {
  return {
    name: 'mermaid-without-elk',
    enforce: 'pre' as const,
    resolveId(source: string, importer: string | undefined) {
      if (!importer?.includes('/node_modules/mermaid/') || !/^\.\/elk-\w+\.mjs$/.test(source)) return null
      const dir = dirname(importer)
      const dagre = readdirSync(dir).find((f) => /^dagre-\w+\.mjs$/.test(f))
      return dagre ? join(dir, dagre) : null
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [mermaidWithoutElk(), react(), apiPlugin()],
  // The DMG staging folder links to /Applications. Following it leaves watchers
  // on installed apps even after mac/build.sh removes the staging folder.
  server: { watch: { ignored: ['**/mac/.build/**'] } },
  // Pre-bundle the icons with React and avoid a dev reload on the first Markdown preview.
  optimizeDeps: { include: ['@primer/octicons-react', 'marked', 'dompurify'], rolldownOptions: { plugins: [mermaidWithoutElk()] } },
  resolve: { dedupe: ['react', 'react-dom'] },
  // The version the feedback link fills in.
  define: { __PELOTA_VERSION__: JSON.stringify(JSON.parse(readFileSync('package.json', 'utf8')).version) },
})
