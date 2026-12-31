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
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: {
      '^/(host/|app/|ctf-plugin/|health$|legacy|ui/[^/]+[.]js$)': {
        target: 'http://127.0.0.1:17333',
        changeOrigin: true,
        configure(proxy) {
          proxy.on('proxyReq', (outgoing, req) => {
            // Rewrite only our exact development origin, never a foreign one.
            const dev = 'http://127.0.0.1:5173'
            const host = 'http://127.0.0.1:17333'
            if (req.headers.origin === dev) outgoing.setHeader('origin', host)
            if (req.headers.referer?.startsWith(dev + '/')) outgoing.setHeader('referer', host + '/')
          })
        },
      },
    },
  },
})
