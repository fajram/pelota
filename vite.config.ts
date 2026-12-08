import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { apiPlugin } from './server/api.ts'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), apiPlugin()],
  // Pre-bundle the icon set with React from the start, so a dev server never loads two copies of React.
  optimizeDeps: { include: ['@primer/octicons-react'] },
  resolve: { dedupe: ['react', 'react-dom'] },
})
