import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.dirname(fileURLToPath(import.meta.url))

export default defineConfig({
  root: path.join(root, 'web'),
  base: '/ui/app/',
  plugins: [react()],
  build: {
    outDir: path.join(root, 'host', 'ui', 'app'),
    emptyOutDir: true,
    target: 'chrome110',
    sourcemap: false,
  },
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/host': 'http://127.0.0.1:17333',
      '/ctf-plugin': 'http://127.0.0.1:17333',
      '/health': 'http://127.0.0.1:17333',
      '/legacy': 'http://127.0.0.1:17333',
      '/ui/app': 'http://127.0.0.1:17333',
    },
  },
})
