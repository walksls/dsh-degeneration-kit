// issue #1 判据自测：maxRun（最长连续相同句）
// 跑法：node /root/aa/issue修复/verify/test-maxrun.mjs
import { runVerdict, longestRun, detect, setDebugFile } from '/mnt/d/gh-push/dsh-degeneration-kit/thinking-guard/lib/escape-valve.mjs'

let pass = 0
let fail = 0
const check = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (ok) { pass += 1; console.log(`  ✓ ${name}`) } else { fail += 1; console.log(`  ✗ ${name}\n      得到 ${JSON.stringify(got)}\n      期望 ${JSON.stringify(want)}`) }
}

console.log('\n=== ① 用户分布的两侧：正常侧 ≤6 连必须不折，异常侧 ≥45 连必须折 ===')
const normal = '我们需要先读文件。这个是A。这个是B。这个是C。这个是D。这个是E。这个是F。'
check('正常思考（最长 1 连）不折', runVerdict(normal).verdict, 'ok')
check('正常思考 run=1', runVerdict(normal).run, 1)

const six = ['甲句', '乙句', '丙句', '甲句', '乙句', '丙句', '丁句', '戊句'].join('。') + '。'
check('6 连（正常侧上限）不折', runVerdict(six).verdict, 'ok')

const fortyFive = Array(45).fill('我们再看看').join('。') + '。'
check('45 连（异常侧下限）必须折', runVerdict(fortyFive).verdict, 'fold')
check('45 连 run=45', runVerdict(fortyFive).run, 45)

const sixty = Array(60).fill('好').join('。') + '。'
check('60 连必须折', runVerdict(sixty).verdict, 'fold')

console.log('\n=== ② 中间 38 连宽的"空隙"：7~44 连一律不折（用户数据里真实样本数为 0） ===')
for (const n of [7, 20, 30, 44]) {
  const text = Array(n).fill('我们再看看').join('。') + '。'
  check(`${n} 连落在空隙里 -> 不折`, runVerdict(text).verdict === 'fold' ? 'fold' : 'not-fold', 'not-fold')
}

console.log('\n=== ③ 二档：warn（默认 10）只记录不折 ===')
const ten = Array(12).fill('执行').join('。') + '。'
check('12 连 -> warn', runVerdict(ten).verdict, 'warn')
check('12 连不 fold', runVerdict(ten, { maxRun: 45 }).verdict !== 'fold', true)
check('maxRun 调到 10 时 12 连就 fold', runVerdict(ten, { maxRun: 10 }).verdict, 'fold')

console.log('\n=== ④ startShare：告诉调用方退化从哪开始（#2(a) 部分折叠要用的位置） ===')
// 前 5 句有效 + 50 句重复 ⇒ 退化几乎从开头就来，startShare 应该很小
const mixed = ['有效分析第一句', '有效分析第二句', '有效分析第三句', '有效分析第四句', '我们再看看'].join('。')
  + '。' + Array(49).fill('我们再看看').join('。') + '。'
const m = longestRun(mixed)
check('混合块 run=50', m.run, 50)
check('退化从开头起（startShare<0.15）', m.startShare < 0.15, true)

// 前 50 句有效 + 50 句重复 ⇒ 有效内容占一半，startShare 应该 ≈ 0.5
const valid = Array.from({ length: 50 }, (_, i) => `有效分析第${i}句还在干活`)
const half = valid.join('。') + '。' + Array(50).fill('我们再看看').join('。') + '。'
const m2 = longestRun(half)
check('后半段退化 run=50', m2.run, 50)
check('退化起点在中点附近（0.4~0.6）', m2.startShare > 0.4 && m2.startShare < 0.6, true)

console.log('\n=== ⑤ 与两把老尺子的分工：分散型退化老判据漏、新判据抓 ===')
// A×20 + B×20 + C×20：每句只重复 20 次，够不着 minRepeats=25
const scattered = (unit, n) => Array(n).fill(unit).join('。') + '。'
const spread = scattered('甲方案', 20) + scattered('乙方案', 20) + scattered('丙方案', 20)
const oldHit = detect(spread, { minRepeats: 25, minShare: 0.2, topUnitShareMin: 0.5 })
check('老判据（单单元计数）对这种写法没命中', oldHit === null, true)
check('新判据 run=20 -> warn 档（默认阈值下不折）', runVerdict(spread).verdict, 'warn')

// 单句 50 连：两把都该抓
const single = scattered('我们再看看', 50)
check('单句 50 连：老判据也命中', detect(single, { minRepeats: 25, minShare: 0.2, topUnitShareMin: 0.5 }) !== null, true)
check('单句 50 连：新判据 fold', runVerdict(single).verdict, 'fold')

console.log('\n=== ⑥ 不能误伤：长句 / 纯标记 / 空文本 ===')
check('长句不参与（>30 字）', runVerdict(Array(60).fill('这是一句明显超过三十个字符阈值的很长很长的中文句子用来测试长度过滤').join('。')).verdict, 'ok')
check('纯标点不参与', runVerdict('…… '.repeat(60)).verdict, 'ok')
check('空文本', runVerdict(''), { verdict: 'ok', run: 0, unit: '', startShare: 0 })

console.log('\n=== ⑦ maxRun=0 关掉判据（老行为可回退） ===')
check('maxRun=0 时 60 连也不折', runVerdict(sixty, { maxRun: 0 }).verdict, 'ok')


console.log('\n=== ⑧ 任务单指定的样本：A×20 + B×20 + C×20 + 正常 40 段 ===')
// 任务单要求「断言 maxRun=45 能抓到」—— 注意这里有个口径要说清：
// 这个样本的**最长连续**只有 20（每句各自 20 连，彼此不同），所以 maxRun=45 抓不到它。
// 抓到它需要 maxRun ≤ 20。这不是 bug，是两把尺子的分工：
//   · maxRun 量"连续"，天生看不见 A→B→C 的轮换；
//   · 分散型退化的正确判据是"多个单元各自高频"，那属于 detect 的 minRepeats/minShare 口径。
// 所以这里如实断言两件事：默认 45 抓不到、调到 20 才抓到。
const A20 = Array(20).fill('甲方案').join('。') + '。'
const B20 = Array(20).fill('乙方案').join('。') + '。'
const C20 = Array(20).fill('丙方案').join('。') + '。'
const normal40 = Array.from({ length: 40 }, (_, i) => `第${i}句是正常的分析内容各不相同`).join('。') + '。'
const taskSample = normal40 + A20 + B20 + C20
check('任务单样本：最长连续 = 20', longestRun(taskSample).run, 20)
check('默认 maxRun=45 抓不到它（连续口径看不见轮换）', runVerdict(taskSample).verdict !== 'fold', true)
check('把 maxRun 调到 20 才抓到', runVerdict(taskSample, { maxRun: 20 }).verdict, 'fold')
check('它会被 warn 档记下来（默认阈值 10）', runVerdict(taskSample).verdict, 'warn')
// 纯正常 40 段不该有任何动静
check('只有正常 40 段 -> ok', runVerdict(normal40).verdict, 'ok')

console.log(`\n结果：${pass} 过 / ${fail} 败 / 共 ${pass + fail}`)
process.exit(fail === 0 ? 0 : 1)
