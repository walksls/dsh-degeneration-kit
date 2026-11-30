// 找含超长连续复读的会话日志（用户口径的"异常侧"），供 replay 定向验证
import fs from 'node:fs'
import { execSync } from 'node:child_process'
import path from 'node:path'
import os from 'node:os'
import { longestRun } from '/mnt/d/gh-push/dsh-degeneration-kit/thinking-guard/lib/escape-valve.mjs'

const all = execSync(`ls -d ${os.homedir()}/.dsh/sessions/*/session-*/ 2>/dev/null || true`, { encoding: 'utf8' })
  .trim().split('\n').filter(Boolean)
const sized = []
for (const d of all) for (const f of fs.readdirSync(d)) {
  if (!/^session\.v[34]\.jsonl\.zst/.test(f)) continue
  try { sized.push({ d, f, size: fs.statSync(path.join(d, f)).size }) } catch {}
}
sized.sort((a, b) => b.size - a.size)
const LIMIT = Number(process.env.MAX_LOGS ?? 60)
const hits = []
for (const { d, f, size } of sized.slice(0, LIMIT)) {
  let raw
  try { raw = execSync(`zstd -dc ${JSON.stringify(path.join(d, f))} 2>/dev/null || true`, { encoding: 'utf8', maxBuffer: 1 << 29 }) } catch { continue }
  let best = 0
  let bestText = ''
  for (const line of raw.split('\n')) {
    if (!line.includes('"reasoning"')) continue
    let rec
    try { rec = JSON.parse(line) } catch { continue }
    const walk = (n) => {
      if (n === null || typeof n !== 'object') return
      if (Array.isArray(n)) { n.forEach(walk); return }
      if (Array.isArray(n.content)) for (const b of n.content) {
        if (b && b.type === 'reasoning' && typeof b.text === 'string' && b.text.length > 80) {
          const r = longestRun(b.text)?.run ?? 0
          if (r > best) { best = r; bestText = b.text }
        }
      }
      for (const v of Object.values(n)) if (v !== null && typeof v === 'object') walk(v)
    }
    walk(rec)
  }
  if (best >= 20) hits.push({ file: path.join(d, f), size, best, sample: bestText.slice(-160) })
}
hits.sort((a, b) => b.best - a.best)
console.log(`扫 ${Math.min(LIMIT, sized.length)} 个最大的日志，命中（≥20 连）${hits.length} 个：`)
for (const h of hits.slice(0, 10)) {
  console.log(`\n  最长连续 ${h.best}  ${(h.size / 1e6).toFixed(1)}MB  ${h.file}`)
  console.log(`    尾部样本：${h.sample.replace(/\n/g, ' ⏎ ').slice(-120)}`)
}
