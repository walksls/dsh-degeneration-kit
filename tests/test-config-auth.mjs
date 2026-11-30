// issue #3 后半：/config POST 的鉴权（此前完全无校验）
// 跑法：SPAWN_TOKEN=$(cat ~/.dsh/spawn-token) node /root/aa/issue修复/verify/test-config-auth.mjs
//
// 做法同 test-cors：把路由判定逻辑抠出来在真 http 服务器里跑，用真请求打。
import http from 'node:http'
import fs from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

const src = fs.readFileSync('/mnt/d/gh-push/dsh-degeneration-kit/auto-checkpoint/index.js', 'utf8')

const grabExpr = (name) => {
  // 抽 `const <name> = <expr>` 单行/多行表达式（用于 spawnTokenPath / spawnToken）
  const re = new RegExp(`^\\s*const ${name} = `, 'm')
  const match = re.exec(src)
  if (match === null) throw new Error(`找不到 ${name}`)
  const start = match.index + match[0].length
  // 按括号配平 + 到独立成行的 `}` 或 `;` 或空行结束
  let depth = 0
  let inString = null
  let i = start
  for (; i < src.length; i += 1) {
    const c = src[i]
    if (inString !== null) { if (c === inString && src[i - 1] !== '\\') inString = null; continue }
    if (c === '"' || c === "'" || c === '`') { inString = c; continue }
    if (c === '{' || c === '(' || c === '[') depth += 1
    else if (c === '}' || c === ')' || c === ']') { depth -= 1; if (depth === 0 && c === '}') { i += 1; break } }
    else if (depth === 0 && c === '\n' && src[i + 1] === '\n') break
  }
  return src.slice(start, i).trim()
}

const spawnTokenPath = eval(grabExpr('spawnTokenPath').replace(/^join\(/, 'join('))
const spawnTokenBody = grabExpr('spawnToken')
const spawnToken = eval(`(${spawnTokenBody})`)

let pass = 0
let fail = 0
const check = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (ok) { pass += 1; console.log(`  ✓ ${name}`) } else { fail += 1; console.log(`  ✗ ${name}\n      得到 ${JSON.stringify(got)}\n      期望 ${JSON.stringify(want)}`) }
}

// —— 复刻 /config 的鉴权分支（与源码逐字对应，改源码时这里要同步） ——
const configAuthOk = async (req) => {
  if (req.headers['x-spawn-token'] === await spawnToken()) return true
  const origin = req.headers.origin
  if (typeof origin !== 'string') return false
  try {
    return new URL(origin).host.toLowerCase() === String(req.headers.host ?? '').toLowerCase()
  } catch { return false }
}

console.log('\n=== 先备份运行时配置文件（测试会写它，必须还原） ===')
const overridePath = join(homedir(), '.dsh', 'auto-checkpoint.json')
const backup = fs.existsSync(overridePath) ? fs.readFileSync(overridePath, 'utf8') : null
console.log(`  ${overridePath} ${backup === null ? '（不存在）' : `已备份 ${backup.length} 字节`}`)

const server = http.createServer(async (req, res) => {
  if (req.method !== 'POST') { res.statusCode = 405; res.end('{}'); return }
  if (!(await configAuthOk(req))) {
    res.statusCode = 403
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ ok: false, error: 'forbidden: /config needs a same-origin request or x-spawn-token' }))
    return
  }
  // 真改了东西才算"能改" —— 这里只回 ok，不动真配置（保守）
  res.statusCode = 200
  res.setHeader('content-type', 'application/json')
  res.end(JSON.stringify({ ok: true }))
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const port = server.address().port

const post = (headers, body = JSON.stringify({ triggerTokens: 1 })) => new Promise((resolve, reject) => {
  const req = http.request({
    host: '127.0.0.1', port, path: '/dsh-auto-checkpoint/config', method: 'POST',
    headers: { 'content-type': 'text/plain', 'content-length': Buffer.byteLength(body), ...headers }
  }, (res) => { res.resume(); resolve(res.statusCode) })
  req.on('error', reject)
  req.end(body)
})

const token = await spawnToken()
console.log(`\n=== ① 无凭据的改写请求必须被拒（这是原来那个洞） ===`)
check('无 Origin 无 token -> 403', await post({}), 403)
check('跨站 Origin（text/plain 简单请求，不触发 preflight）-> 403',
  await post({ origin: 'http://evil.example', host: `127.0.0.1:${port}` }), 403)
check('跨站 Origin 带正确 content-type 也 403',
  await post({ origin: 'http://evil.example', 'content-type': 'application/json', host: `127.0.0.1:${port}` }), 403)

console.log('\n=== ② 两条合法通道必须照旧可用（不能把用户自己挡在外面） ===')
check('带正确 x-spawn-token -> 200', await post({ 'x-spawn-token': token }), 200)
check('同源页面（Origin 与 Host 一致）-> 200',
  await post({ origin: `http://127.0.0.1:${port}`, host: `127.0.0.1:${port}` }), 200)

console.log('\n=== ③ 边界 ===')
check('错误 token -> 403', await post({ 'x-spawn-token': 'wrong'.repeat(20) }), 403)
check('空 token -> 403', await post({ 'x-spawn-token': '' }), 403)
check('同源但端口不同 -> 403', await post({ origin: `http://127.0.0.1:9999`, host: `127.0.0.1:${port}` }), 403)

server.close()

if (backup === null) { try { fs.unlinkSync(overridePath) } catch {} }
else { fs.writeFileSync(overridePath, backup) }
console.log(`\n（已还原 ${overridePath}）`)

console.log(`\n结果：${pass} 过 / ${fail} 败 / 共 ${pass + fail}`)
process.exit(fail === 0 ? 0 : 1)
