// Shared by Windows packaging and the cross-platform staging regression.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export function stageDesktop(root, app) {
  fs.mkdirSync(app, { recursive: true })
  for (const name of ['package.json', 'host', 'dsh-ctf', 'dsh-guosai-preset']) {
    fs.cpSync(path.join(root, name), path.join(app, name), {
      recursive: true,
      filter: source => {
        const rel = path.relative(root, source).split(path.sep).join('/').toLowerCase()
        return !['host/sandbox.mjs', 'host/mock', 'host/node_modules'].includes(rel)
          && !rel.startsWith('host/.dev-home')
      },
    })
  }
  for (const name of ['LICENSE', 'NOTICE.md', 'README.md', 'runtime/python']) {
    const src = path.join(root, name)
    if (fs.existsSync(src)) fs.cpSync(src, path.join(app, name), { recursive: true })
  }
  if (!fs.existsSync(path.join(app, 'runtime/python'))) console.warn('Bundled Python unavailable. System Python required.')
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  stageDesktop(fileURLToPath(new URL('../', import.meta.url)), path.resolve(process.argv[2]))
}
