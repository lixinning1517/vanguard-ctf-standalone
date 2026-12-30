import fs from 'node:fs'
import path from 'node:path'
const dir = path.join(process.env.TEMP, 'polar-chunks')
const target = fs.readdirSync(dir).find(name => name.startsWith('chunk-7b66007c')) || 'chunk-7b66007c.f3d418be.js'
const text = fs.readFileSync(path.join(dir, target), 'utf8')
for (const needle of ['toLogin', 'changeType', 'type:"login"', 'url:"login"', 'name:"login"', 'path:"login"']) {
  let index = text.indexOf(needle)
  let count = 0
  while (index >= 0 && count < 4) {
    console.log('---', needle, index)
    console.log(text.slice(Math.max(0, index - 350), index + 650).replace(/\s+/g, ' '))
    index = text.indexOf(needle, index + needle.length)
    count++
  }
}
// Find route-like fragments across all chunks.
for (const name of fs.readdirSync(dir)) {
  const content = fs.readFileSync(path.join(dir, name), 'utf8')
  for (const match of content.matchAll(/path:"(login|register|reset_password)[^"]*"/g)) {
    console.log('ROUTE', name, match[1])
  }
  for (const match of content.matchAll(/name:"(login|register)"/g)) {
    console.log('NAME', name, match[1])
  }
}
