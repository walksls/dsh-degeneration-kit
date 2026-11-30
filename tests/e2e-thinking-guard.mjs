// 端到端真跑：把改后的 thinking-guard 挂到一个假宿主上，喂真实的退化序列，
// 验三件事（这三件是用户 issue 里真正关心的结果，不是"代码看起来对"）：
//   ① 折叠说明带消歧句
//   ② 一轮内折叠次数被限流（不会 53 条暴雨）
//   ③ 热覆盖文件改了当场生效（不用重启）
//
// 跑法：node /root/aa/issue修复/verify/e2e-thinking-guard.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const OVERRIDE = path.join(os.homedir(), '.dsh', 'thinking-guard.json')
const backup = fs.existsSync(OVERRIDE) ? fs.readFileSync(OVERRIDE, 'utf8') : null

const { apply } = await import('/mnt/d/gh-push/dsh-degeneration-kit/thinking-guard/lib/thinking-guard.mjs')

// —— 假宿主：够真就行。Session 只要实现 thinking-guard 用到的那几个方法 ——
class FakeSession {
  constructor() {
    this.events = new Map()
    this.surface = { nodes: [] }
    this.seq = 0
    this.appended = []
  }
  append(type, payload, opts = {}) {
    this.seq += 1
    const seq = this.seq
    const surf = opts.surfaceOp
    if (surf === undefined) {
      this.surface.nodes.push(seq)
    } else if (surf.op === 'replace') {
      const at = this.surface.nodes.indexOf(surf.startSeq)
      const endAt = this.surface.nodes.indexOf(surf.endSeq)
      if (at === -1 || endAt === -1) throw new Error(`surfaceOp replace 找不到节点 ${surf.startSeq}..${surf.endSeq}`)
      this.surface.nodes.splice(at, endAt - at + 1, seq)
    }
    this.events.set(seq, { seq, type, payload, surfaceOp: opts.surfaceOp })
    this.appended.push({ seq, type, payload, opts })
    return seq
  }
  /** 宿主真的会做这一步：把事件投影成"模型看到的 Message"。 */
  deriveEventMessage(event) {
    if (event === undefined || event === null) return null
    if (event.type === 'user/message') return event.payload ?? event.data
    if (event.type === 'assistant/message') return event.payload ?? event.data
    return null
  }
  eventAt(seq) {
    const e = this.events.get(seq)
    if (e === undefined) return undefined
    // thinking-guard 期望的结构：{ type, payload } 或者直接事件对象
    return {
      seq,
      type: e.type,
      payload: e.payload,
      surfaceOp: e.surfaceOp?.op ?? 'append',
      sourceEventSeqs: e.opts?.sourceEventSeqs ?? [],
      data: e.payload,
    }
  }
}

// 造一条"含退化的 assistant 消息"事件
// repeat 句**完全相同**的短句（单元 9 字 < maxUnit 30），总长 = repeat*10，
// 只要 repeat>=40 就能同时过 minChars(400) 与"老判据 minRepeats(25) 抓得到"两条线。
const degeneratedMessage = (repeat = 50) => ({
  id: `m${Math.random()}`,
  role: 'assistant',
  content: [
    { type: 'reasoning', text: Array(repeat).fill('我们再看看这个文件').join('。') + '。' },
    { type: 'text', text: '' },
  ],
})

const makeAgent = (session) => ({ session, id: 'test-agent' })

let pass = 0
let fail = 0
const check = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (ok) { pass += 1; console.log(`  ✓ ${name}`) } else { fail += 1; console.log(`  ✗ ${name}\n      得到 ${JSON.stringify(got)}\n      期望 ${JSON.stringify(want)}`) }
}
const includes = (name, hay, needle) => check(name, hay.includes(needle), true)

// 假 ctx：收集 warn/info 与钩子
const makeCtx = () => {
  const hooks = {}
  const logs = { warn: [], info: [] }
  return {
    hooks,
    logs,
    on(event, fn) { hooks[event] = fn },
    logger: {
      warn: (m) => logs.warn.push(m),
      info: (m) => logs.info.push(m),
    },
  }
}

const runStep = async (hooks, agent) => {
  let called = false
  await hooks['agent/pre-step']({ agent, signal: undefined }, async () => { called = true })
  if (!called) throw new Error('pre-step 没有调用 next()（这会让全机会话哑火）')
}

console.log('\n=== 准备：清掉可能存在的热覆盖文件 ===')
if (fs.existsSync(OVERRIDE)) fs.unlinkSync(OVERRIDE)
console.log('  ok')

console.log('\n=== ① 折叠说明带消歧句（issue #2(c)） ===')
{
  const ctx = makeCtx()
  apply(ctx, { maxRun: 45, minChars: 400, debugFile: '/tmp/tg-e2e.log' })
  const session = new FakeSession()
  const agent = makeAgent(session)
  const msg = degeneratedMessage(60)
  session.append('assistant/message', msg)
  await runStep(ctx.hooks, agent)
  const notes = session.appended.filter((a) => a.type === 'user/message')
  check('产生了一条折叠说明', notes.length, 1)
  if (notes.length > 0) {
    const text = notes[0].payload.content[0].text
    console.log('  --- 实际注入的说明 ---')
    console.log('  ' + text.split('\n').join('\n  '))
    console.log('  ----------------------')
    includes('说明含"不是用户发言"', text, '不是用户发言')
    includes('说明标明插件来源', text, '⟪thinking-guard⟫')
    check('说明的 source.kind 是插件（不是用户）', notes[0].payload.source.kind, 'plugin:thinking-guard')
    check('退化节点确实从 surface 下架', session.surface.nodes.includes(1), false)
  }
}

console.log('\n=== ② 一轮内限流（issue #2(d)：不能 53 条暴雨） ===')
{
  const ctx = makeCtx()
  apply(ctx, { maxRun: 45, minChars: 400, maxFoldsPerTurn: 3 })
  const session = new FakeSession()
  const agent = makeAgent(session)
  // 造 12 条连续退化步（模拟"一秒内多次折叠"）
  for (let i = 0; i < 12; i += 1) session.append('assistant/message', degeneratedMessage(60))
  await runStep(ctx.hooks, agent)
  const notes = session.appended.filter((a) => a.type === 'user/message')
  check('12 条退化步 -> 只产生 3 条说明（限流生效）', notes.length, 3)
  check('被限流的 9 条原文仍在 surface（宁可不折也不灌同构样本）', session.surface.nodes.filter((s) => session.events.get(s)?.type === 'assistant/message').length, 9)
}

console.log('\n=== ③ 热覆盖：改了当场生效，不用重启（issue #2(b)） ===')
{
  const ctx = makeCtx()
  apply(ctx, { maxRun: 45, minChars: 400, maxFoldsPerTurn: 0, debugFile: '/tmp/tg2.log' })
  const session = new FakeSession()
  const agent = makeAgent(session)

  // ⚠️ 样本要挑「只有 maxRun 抓得到」的：20 连 < 老判据 minRepeats(25)，
  //    所以折叠与否**完全由 maxRun 决定**，能干净地证明热覆盖生效。
  //    （一开始用 60 连，结果老判据也命中，maxRun=0 照样折 —— 那是测试设计错，不是 bug。）
  fs.writeFileSync(OVERRIDE, JSON.stringify({ maxRun: 0 }))
  // 样本必须同时满足：① 总长 > minChars(400) ② 老判据抓不到（否则 maxRun=0 也会折）
  // 20 连太短（200 字）过不了 minChars；60 连老判据就抓到了。
  // 用「40 句各不相同 + 20 句重复」：长 600 字过门槛，单句最多 20 连 ⇒ 老判据（要 25 连）抓不到。
  const distinct40 = Array.from({ length: 40 }, (_, i) => `第${i}步的处理内容都不相同`).join('。') + '。'
  const tail20 = Array(20).fill('我们再看看这个文件').join('。') + '。'
  session.append('assistant/message', {
    id: 'm-hot', role: 'assistant',
    content: [{ type: 'reasoning', text: distinct40 + tail20 }, { type: 'text', text: '' }],
  })
  await runStep(ctx.hooks, agent)
  check('热覆盖 maxRun=0 后这段不折叠', session.appended.filter((a) => a.type === 'user/message').length, 0)
  includes('日志说明了热重载生效', ctx.logs.info.join('\n'), '热重载生效')

  // 再改回来：开 maxRun。
  // ⚠️ 必须换一个新 session：节点一旦被扫过就进了 seen，同一个 session 再跑也不会重扫
  //    （这是插件的正确行为 —— 同一个节点不能折两次）。第一版没换，测试才误报。
  await new Promise((r) => setTimeout(r, 20))
  fs.writeFileSync(OVERRIDE, JSON.stringify({ maxRun: 15 }))
  const session2 = new FakeSession()
  session2.append('assistant/message', {
    id: 'm-hot2', role: 'assistant',
    content: [{ type: 'reasoning', text: distinct40 + tail20 }, { type: 'text', text: '' }],
  })
  await runStep(ctx.hooks, makeAgent(session2))
  const hotNotes = session2.appended.filter((a) => a.type === 'user/message')
  check('改成 maxRun=15 后新会话里同样样本立刻被折叠', hotNotes.length, 1)
  if (hotNotes.length === 0) {
    console.log('      [诊断] cfg 的 maxRun 现在是多少？看 ctx.logs.info:')
    console.log('      ' + ctx.logs.info.join('\n      '))
  }

  // 坏文件不能崩
  fs.writeFileSync(OVERRIDE, '{ 这不是 json')
  await runStep(ctx.hooks, agent)
  includes('坏的热覆盖文件会 warn 而不是静默/崩溃', ctx.logs.warn.join('\n'), '热覆盖文件解析失败')
}

console.log('\n=== ④ 收尾：还原热覆盖文件 ===')
if (backup !== null) fs.writeFileSync(OVERRIDE, backup)
else { try { fs.unlinkSync(OVERRIDE) } catch {} }
console.log('  ok')

console.log(`\n结果：${pass} 过 / ${fail} 败 / 共 ${pass + fail}`)
process.exit(fail === 0 ? 0 : 1)
