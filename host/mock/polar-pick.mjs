import fs from 'node:fs'
import path from 'node:path'
const file = path.join(process.env.TEMP, 'polar-challenges.json')
const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
const list = Array.isArray(parsed.data) ? parsed.data : []
const byCategory = new Map()
for (const item of list) {
  const cat = String(item.category || 'UNKNOWN').toUpperCase()
  if (!byCategory.has(cat)) byCategory.set(cat, [])
  byCategory.get(cat).push(item)
}
console.log('total:', list.length)
console.log('categories:', [...byCategory.entries()].map(([cat, items]) => `${cat}=${items.length}`).join(' | '))
for (const cat of ['MISC', 'CRYPTO', 'WEB', 'REVERSE', 'PWN']) {
  const items = (byCategory.get(cat) || [])
    .filter(item => Number(item.value) <= 100 && item.solved_by_me !== true)
    .sort((a, b) => Number(b.solves || 0) - Number(a.solves || 0))
    .slice(0, 6)
  console.log('---', cat)
  for (const item of items) {
    console.log(`${item.id}\t${item.name}\tvalue=${item.value}\tsolves=${item.solves}`)
  }
}
