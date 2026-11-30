// issue #3 真机验证：跨站请求必须被拒，同源/脚本照旧可用。
//
// 做法：**不碰正在运行的 web**。把仓库版 index.js 的路由逻辑抽出来，在一个
// 最小 http 服务器里跑同一段判定函数，然后用真实 HTTP 请求打它 ——
// 这样验的是"发出去的字节确实带 Origin 时会被 403"，不是"我读代码觉得它对"。
//
// 跑法：node /root/aa/issue修复/verify/test-cors.mjs
import http from 'node:http'
import fs from 'node:fs'

// 直接从仓库源码里把判定函数抠出来（避免复制粘贴走样）
const src = fs.readFileSync('/mnt/d/gh-push/dsh-degeneration-kit/auto-checkpoint/index.js', 'utf8')
const grab = (name) => {
  // 必须匹配行首（前面只有空白）的 `const <name> =`，避免撞上注释/字符串里的同名字样
  const re = new RegExp(`^\\s*const ${name} = `, 'm')
  const match = re.exec(src)
  if (match === null) throw new Error(`找不到 ${name}`)
  const start = match.index + match[0].length - `const ${name} = `.length
  let i = start + `const ${name} = `.length
  // 跳过箭头函数签名（参数表是圆括号），到第一个 `{` 才算函数体
  let depth = 0
  let inString = null
  let bodyStart = -1
  for (; i < src.length; i += 1) {
    const c = src[i]
    if (inString !== null) { if (c === inString && src[i - 1] !== '\\') inString = null; continue }
    if (c === '"' || c === "'" || c === '`') { inString = c; continue }
    if (c === '(' || c === '[') { depth += 1; continue }
    if (c === ')' || c === ']') { depth -= 1; continue }
    if (c === '{' && depth === 0) { bodyStart = i; break }
  }
  if (bodyStart === -1) throw new Error(`找不到 ${name} 的函数体`)
  // 从函数体 `{` 起配平到收尾 `}`
  depth = 0
  inString = null
  for (i = bodyStart; i < src.length; i += 1) {
    const c = src[i]
    if (inString !== null) { if (c === inString && src[i - 1] !== '\\') inString = null; continue }
    if (c === '"' || c === "'" || c === '`') { inString = c; continue }
    if (c === '/' && src[i + 1] === '*') { const end = src.indexOf('*/', i + 2); i = end === -1 ? src.length : end + 1; continue }
    if (c === '/' && src[i + 1] === '/') { const end = src.indexOf('\n', i); i = end === -1 ? src.length : end; continue }
    if (c === '{') depth += 1
    else if (c === '}') { depth -= 1; if (depth === 0) break }
  }
  return `const ${name} = ` + src.slice(start + `const ${name} = `.length, i + 1) + '\n'
}

const code = [
  grab('isLoopbackHost'),
  grab('sameHost'),
  grab('isTrustedCaller'),
  'export { isLoopbackHost, sameHost, isTrustedCaller }',
].join('\n')
fs.writeFileSync('/tmp/cors-extract.mjs', code)
const { isTrustedCaller, isLoopbackHost, sameHost } = await import('/tmp/cors-extract.mjs')

// ⚠️ Node 的 fetch 会**静默丢弃 `host` 头**（它由 URL 决定，属禁改头）。
//    所以涉及 Host 的场景不能用 fetch，必须用裸 http.request 才发得出去。
const rawCall = (headers) => new Promise((resolve, reject) => {
  const req = http.request(
    { host: '127.0.0.1', port, path: '/dsh-auto-checkpoint/state', method: 'GET', headers },
    (res) => { res.resume(); resolve({ status: res.statusCode ?? 0, acao: res.headers['access-control-allow-origin'] ?? null }) }
  )
  req.on('error', reject)
  req.end()
})

let pass = 0
let fail = 0
const check = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (ok) { pass += 1; console.log(`  ✓ ${name}`) } else { fail += 1; console.log(`  ✗ ${name}\n      得到 ${JSON.stringify(got)}\n      期望 ${JSON.stringify(want)}`) }
}

console.log('\n=== ① 起一个真的 http 服务器，用真请求验（不是读代码猜） ===')
const server = http.createServer((req, res) => {
  if (!isTrustedCaller(req)) {
    res.statusCode = 403
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ ok: false, error: 'forbidden: cross-site request rejected' }))
    return
  }
  res.statusCode = 200
  res.setHeader('content-type', 'application/json')
  // 注意：**不发任何 access-control-allow-origin**
  res.end(JSON.stringify({ ok: true }))
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const port = server.address().port
const url = `http://127.0.0.1:${port}/dsh-auto-checkpoint/state`

const call = async (headers) => {
  const res = await fetch(url, { headers })
  return { status: res.status, acao: res.headers.get('access-control-allow-origin') }
}

// 场景 A：恶意网页跨域读（浏览器自动带 Origin）
check('跨站 Origin（evil.example）被拒 403', (await call({ origin: 'http://evil.example' })).status, 403)
check('跨站 Origin 时也不回 ACAO 头', (await call({ origin: 'http://evil.example' })).acao, null)
check('同网段但不是本机地址（192.168.x）被拒', (await call({ origin: 'http://192.168.1.5:3081' })).status, 403)
check('跨站 + 明确 cross-site 被拒', (await call({ origin: 'http://evil.example', 'sec-fetch-site': 'cross-site' })).status, 403)

// 场景 B：正常调用必须照旧可用
check('同源页面（Origin 与本页一致）放行', (await call({ origin: `http://127.0.0.1:${port}` })).status, 200)
check('同源 localhost 写法放行', (await call({ origin: `http://localhost:${port}` })).status, 200)
check('curl/脚本（无 Origin）放行', (await call({})).status, 200)
check('同页内 fetch（Origin 带端口，sec-fetch-site=same-origin）放行', (await call({ origin: `http://127.0.0.1:${port}`, 'sec-fetch-site': 'same-origin' })).status, 200)

// 场景 C：DNS rebinding —— Host 是攻击者域名，Origin 与它同源
console.log('\n=== ② DNS rebinding：Host 是攻击者域名时必须拒（只看 Origin 会被绕过） ===')
check('Host=evil.example + Origin=evil.example 被拒（防 rebinding）',
  (await rawCall({ host: 'evil.example', origin: 'http://evil.example' })).status, 403)
check('Host=evil.example 无 Origin 也被拒', (await rawCall({ host: 'evil.example' })).status, 403)
check('Host=192.168.1.5 被拒（不是本机）', (await rawCall({ host: '192.168.1.5:3081' })).status, 403)
check('Host=127.0.0.1 正常放行', (await rawCall({ host: `127.0.0.1:${port}` })).status, 200)

// 场景 D：非 http 协议
check('Origin=file:// 被拒', (await call({ origin: 'file://' })).status, 403)
check('Origin=null（沙箱 iframe）被拒', (await call({ origin: 'null' })).status, 403)

console.log('\n=== ③ 直接单测判定函数（边界） ===')
const ev = (headers) => isTrustedCaller({ headers })
check('loopback 127.0.0.1:3081', isLoopbackHost('127.0.0.1:3081'), true)
check('loopback [::1]:3081', isLoopbackHost('[::1]:3081'), true)
check('loopback localhost', isLoopbackHost('localhost'), true)
check('非 loopback 192.168.1.5', isLoopbackHost('192.168.1.5:3081'), false)
check('缺 Host 头 -> 拒', ev({}), false)
check('localhost 与 127.0.0.1 视为同一主机', sameHost('localhost', '127.0.0.1'), true)
check('但 127.0.0.1 与 evil.example 不是同一主机', sameHost('127.0.0.1', 'evil.example'), false)
check('Origin 端口不一致 -> 拒', ev({ host: '127.0.0.1:3081', origin: 'http://127.0.0.1:9999' }), false)
check('Origin 主机名不一致 -> 拒', ev({ host: '127.0.0.1:3081', origin: 'http://attacker.example:3081' }), false)

server.close()

console.log(`\n结果：${pass} 过 / ${fail} 败 / 共 ${pass + fail}`)
process.exit(fail === 0 ? 0 : 1)
