import fs from 'node:fs'
import path from 'node:path'
const file = path.join(process.env.TEMP, 'polar-app.js')
const text = fs.readFileSync(file, 'utf8')
const paths = [...new Set([...text.matchAll(/path:"([^"]+)"/g)].map(match => match[1]))]
console.log('paths:', paths.slice(0, 50).join(', '))
let index = 0
let count = 0
while ((index = text.indexOf('login', index)) >= 0 && count < 12) {
  console.log('---', index)
  console.log(text.slice(Math.max(0, index - 160), index + 240).replace(/\s+/g, ' '))
  index += 5
  count++
}
