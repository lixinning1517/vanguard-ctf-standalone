import { startHost } from './server.mjs'

const host = await startHost()

async function shutdown() {
  try { await host.close() } catch { /* ignore */ }
  process.exit(0)
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
