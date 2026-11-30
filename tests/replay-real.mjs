// issue #1 真日志回跑：把用户实际会话里的思考块全捞出来，跑 maxRun 判据，
// 看它在这 501 块基线上报多少（正常侧应该极少，异常侧应该把 103 块抓住）。
// 跑法：node /root/aa/issue修复/verify/replay-real.mjs
import fs from 'node:fs'
import { execSync } from 'node:child_process'
import path from 'node:path'
import os from 'node:os'
import { longestRun, runVerdict, detect } from '/mnt/d/gh-push/dsh-degeneration-kit/thinking-guard/lib/escape-valve.mjs'

// 抽样策略：按日志大小取前 N 个（默认 40），避免全量 2.2 GB 解压。
// 用 MAX_LOGS 环境变量覆盖。
const MAX_LOGS = Number(process.env.MAX_LOGS ?? 40)
const all = execSync(`ls -d ${os.homedir()}/.dsh/sessions/*/session-*/ 2>/dev/null || true`, { encoding: 'utf8' })
  .trim().split('\n').filter(Boolean)
const sized = []
for (const d of all) {
  for (const f of fs.readdirSync(d)) {
    if (!/^session\.v[34]\.jsonl\.zst/.test(f)) continue
    try { sized.push({ dir: d, file: f, size: fs.statSync(path.join(d, f)).size }) } catch {}
  }
}
sized.sort((a, b) => b.size - a.size)
const dirs = sized.slice(0, MAX_LOGS).map((x) => x.dir)
console.log(`候选 ${sized.length} 个日志，取最大 ${dirs.length} 个`)

const blocks = []
let scanned = 0
for (const dir of dirs) {
  const files = fs.readdirSync(dir).filter((f) => /^session\.v[34]\.jsonl\.zst/.test(f)).slice(0, 1)
  for (const file of files) {
    scanned += 1
    let raw
    try {
      raw = execSync(`zstd -dc ${JSON.stringify(path.join(dir, file))} 2>/dev/null || true`, { encoding: 'utf8', maxBuffer: 512 * 1024 * 1024 })
    } catch { continue }
    for (const line of raw.split('\n')) {
      if (!line.includes('"reasoning"')) continue
      let rec
      try { rec = JSON.parse(line) } catch { continue }
      const walk = (node) => {
        if (node === null || typeof node !== 'object') return
        if (Array.isArray(node)) { node.forEach(walk); return }
        if (Array.isArray(node.content)) {
          for (const b of node.content) {
            if (b && b.type === 'reasoning' && typeof b.text === 'string' && b.text.length > 80) blocks.push(b.text)
          }
        }
        for (const v of Object.values(node)) if (v !== null && typeof v === 'object') walk(v)
      }
      walk(rec)
    }
  }
}

console.log(`扫过 ${scanned} 个会话日志，捞到 ${blocks.length} 个思考块（>80 字符）`)

const buckets = { fold: 0, warn: 0, ok: 0 }
const reasons = { repeat: 0, rotation: 0, run: 0 }
let maxSeen = 0
const hist = new Map()
for (const text of blocks) {
  const measured = longestRun(text)
  maxSeen = Math.max(maxSeen, measured?.run ?? 0)
  const run = Math.min(measured?.run ?? 0, 60)
  hist.set(run, (hist.get(run) ?? 0) + 1)
  const v = runVerdict(text)
  buckets[v.verdict] += 1
  // 三把尺子谁先命中
  const old = detect(text, {})
  if (old !== null) reasons.repeat += 1
  else if (v.verdict === 'fold') reasons.run += 1
}

console.log('\n最长连续句分布（run -> 块数，60 表示 ≥60）：')
const keys = [...hist.keys()].sort((a, b) => a - b)
for (const k of keys) {
  const bar = '█'.repeat(Math.min(60, hist.get(k)))
  console.log(`  ${String(k).padStart(3)} -> ${String(hist.get(k)).padStart(4)}  ${bar}`)
}
console.log(`\n观测到的最长连续：${maxSeen}`)
console.log(`\n判据结论：fold=${buckets.fold} warn=${buckets.warn} ok=${buckets.ok}（共 ${blocks.length}）`)
console.log(`谁抓到的：老判据 detect=${reasons.repeat}｜新判据 maxRun=${reasons.run}`)
console.log(`\n关键对照项（用户口径）：`)
console.log(`  · 用户实测异常侧 103 块（45 连以上）`)
console.log(`  · 本次扫描 fold 数 = ${buckets.fold}`)
