import { startHost } from './server.mjs'

const host = await startHost()
console.log('本次浏览器工作台链接（仅本人使用，请勿分享） http://127.0.0.1:' + host.port + '/#access=' + host.token)

async function shutdown() {
  try { await host.close() } catch { /* ignore */ }
  process.exit(0)
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
