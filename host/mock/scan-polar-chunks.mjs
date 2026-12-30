import fs from 'node:fs'
import path from 'node:path'

const dir = path.join(process.env.TEMP, 'polar-chunks')
fs.mkdirSync(dir, { recursive: true })
const html = await (await fetch('https://www.polarctf.com/')).text()
const urls = [...new Set([...html.matchAll(/href=([^ >]+\.js)/g)].map(match => match[1]))]
for (const url of urls) {
  const name = url.split('/').pop()
  const target = path.join(dir, name)
  if (fs.existsSync(target)) continue
  try {
    const response = await fetch('https://www.polarctf.com' + url)
    if (!response.ok) continue
    fs.writeFileSync(target, Buffer.from(await response.arrayBuffer()))
  } catch { /* ignore */ }
}
const files = fs.readdirSync(dir).filter(name => name.endsWith('.js'))
console.log('files:', files.length)
const needles = ['登录', 'password', 'login', 'submit']
for (const name of files) {
  const text = fs.readFileSync(path.join(dir, name), 'utf8')
  const hits = needles.filter(needle => text.includes(needle))
  if (!hits.length) continue
  console.log('===', name, hits.join(','))
  for (const needle of ['password', '登录']) {
    let index = text.indexOf(needle)
    let count = 0
    while (index >= 0 && count < 3) {
      console.log(needle, '>', text.slice(Math.max(0, index - 200), index + 260).replace(/\s+/g, ' '))
      index = text.indexOf(needle, index + needle.length)
      count++
    }
  }
}
