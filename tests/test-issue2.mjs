// issue #2(b)(c)(d) 自测：热重载 / 消歧句 / 限流
// 跑法：node /root/aa/issue修复/verify/test-issue2.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildFoldNote, DEFAULT_NOTE, DEFAULT_MAX_FOLDS_PER_TURN } from '/mnt/d/gh-push/dsh-degeneration-kit/thinking-guard/lib/thinking-guard.mjs'

let pass = 0
let fail = 0
const check = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (ok) { pass += 1; console.log(`  ✓ ${name}`) } else { fail += 1; console.log(`  ✗ ${name}\n      得到 ${JSON.stringify(got)}\n      期望 ${JSON.stringify(want)}`) }
}
const includes = (name, haystack, needle) => check(name, haystack.includes(needle), true)

console.log('\n=== #2(c) 折叠说明必须带消歧句（模型不能把它当用户发言） ===')
const plain = buildFoldNote({ unit: '我们再看看', count: 20, share: 0.62, text: '我们需要先看这个文件。', results: [] }, {})
console.log('--- 产物 ---')
console.log(plain)
console.log('------------')
includes('纯思考步的折叠说明含"不是用户发言"', plain, '不是用户发言')
includes('DEFAULT_NOTE 也含"不是用户发言"', DEFAULT_NOTE, '不是用户发言')
includes('折叠说明标明来源是插件', plain, '⟪thinking-guard⟫')

const withTools = buildFoldNote({
  unit: '执行。', count: 30, share: 0.7, text: '先看看。',
  results: [{ name: 'bash', args: '{"command":"ls"}', isError: false, text: 'ok' }]
}, {})
includes('含工具调用的折叠说明也带消歧句', withTools, '不是用户发言')
includes('工具调用结果仍被摘要出来', withTools, 'bash')

console.log('\n=== #2(c) 祈使句禁令：说明里不能出现"请…/不要…/直接…" ===')
// 这是 DEFAULT_NOTE 的既定口径，折叠说明必须与它一致
const imperatives = ['请你', '请不要', '不要', '直接', '必须', '禁止']
for (const p of imperatives) {
  check(`折叠说明不含祈使词「${p}」`, plain.includes(p), false)
}

console.log('\n=== #2(d) 限流默认值 ===')
check('默认每轮最多折 3 次', DEFAULT_MAX_FOLDS_PER_TURN, 3)

console.log('\n=== #2(b) 热重载：源码里必须真的按 mtime 重读，且白名单含 foldToolSteps ===')
const src = fs.readFileSync('/mnt/d/gh-push/dsh-degeneration-kit/thinking-guard/lib/thinking-guard.mjs', 'utf8')
includes('存在热覆盖文件路径常量', src, "'.dsh', 'thinking-guard.json'")
includes('按 mtime 判变化', src, 'mtimeMs')
includes('白名单含 foldToolSteps', src, "'enabled', 'foldToolSteps'")
includes('pre-step 每步都调 applyOverride', src, 'applyOverride()')
includes('解析失败会 warn 而不是静默', src, '热覆盖文件解析失败')
includes('foldToolSteps=false 跳过时会 warn', src, '含工具调用，foldToolSteps=false')
includes('限流分支存在', src, '本轮已达折叠上限')

console.log(`\n结果：${pass} 过 / ${fail} 败 / 共 ${pass + fail}`)
process.exit(fail === 0 ? 0 : 1)
