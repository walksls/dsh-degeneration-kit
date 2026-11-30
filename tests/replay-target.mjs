// 定向回跑：拿 find-degenerate 找到的真实退化日志，验 maxRun 抓得住、老判据抓不住
import fs from 'node:fs'
import { execSync } from 'node:child_process'
import { longestRun, runVerdict, detect } from '/mnt/d/gh-push/dsh-degeneration-kit/thinking-guard/lib/escape-valve.mjs'
import { rotationHit } from '/mnt/d/gh-push/dsh-degeneration-kit/thinking-guard/lib/detect-v2.mjs'

const FILE = process.argv[2]
const raw = execSync(`zstd -dc ${JSON.stringify(FILE)} 2>/dev/null || true`, { encoding: 'utf8', maxBuffer: 1 << 29 })

const blocks = []
for (const line of raw.split('\n')) {
  if (!line.includes('"reasoning"')) continue
  let rec
  try { rec = JSON.parse(line) } catch { continue }
  const walk = (n) => {
    if (n === null || typeof n !== 'object') return
    if (Array.isArray(n)) { n.forEach(walk); return }
    if (Array.isArray(n.content)) for (const b of n.content) {
      if (b && b.type === 'reasoning' && typeof b.text === 'string' && b.text.length > 80) blocks.push(b.text)
    }
    for (const v of Object.values(n)) if (v !== null && typeof v === 'object') walk(v)
  }
  walk(rec)
}

let fold = 0; let warn = 0; let ok = 0
let oldCaught = 0; let rotCaught = 0
let best = { run: 0 }
for (const text of blocks) {
  const v = runVerdict(text)
  if (v.verdict === 'fold') { fold += 1; if (v.run > best.run) best = { ...v, text } }
  else if (v.verdict === 'warn') warn += 1
  else ok += 1
  if (detect(text, {}) !== null) oldCaught += 1
  else if (rotationHit(text, {}) !== null) rotCaught += 1
}

console.log(`会话块数：${blocks.length}`)
console.log(`新判据 maxRun：fold=${fold} warn=${warn} ok=${ok}`)
console.log(`老判据 detect 抓到：${oldCaught}　v2 轮换抓到：${rotCaught}`)
if (best.run > 0) {
  console.log(`\n最长一例：连续 ${best.run} 句，单元「${best.unit}」，起点 ${(best.startShare * 100).toFixed(0)}% 处`)
  console.log(`尾部 200 字：\n${best.text.slice(-200)}`)
}
console.log(`\n判据结论：${fold > 0 ? '✅ 真实退化被抓住' : '❌ 没抓住'}（老判据${oldCaught > 0 ? '也抓到了' : '完全没抓到'}）`)
