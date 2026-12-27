#!/usr/bin/env node
/**
 * 渲染探针：不开浏览器、不重载插件，直接在 Node 里跑一遍 Panel()，
 * 把整棵元素树走一遍，抓「元素类型非法 / 渲染抛错」这类会让槽位 active:false 的问题。
 *
 * 用法：node tools/render-probe.cjs [场景]
 *   场景：empty（默认，st 为空）、full（什么字段都有，条件分支全开）、cap（评论额度用完）
 *
 * 原理：客户端半用 window.__ModuleLoader__.load({ id, factory }) 导出，
 * 组件通过 ctx.slots.register(opts, Comp) 拿到。用假的 h / hooks 跑 Comp() 即可。
 */
const fs = require('fs')
const path = require('path')

const CLIENT = process.env.WHALE_CLIENT
  || (process.argv.find((a) => a.startsWith('--client=')) || '').slice(9)
  || path.join(__dirname, '..', 'client.js')
const scene = process.argv[2] || 'empty'
const code = fs.readFileSync(CLIENT, 'utf8')

const now = Date.now()
const FULL = {
  loggedIn: true, autoRun: true, runningSince: now - 60_000, nextRunAt: now + 30_000,
  dailyBudget: 6, perRunBudget: 0.2, spentToday: 1.2345, runsToday: 12,
  tokensUsedToday: 1180, dailyTokens: 967741,
  commentMode: 'check-auto', commentDailyCap: 10, commentedToday: 7,
  masterName: 'demo-owner', masterUid: '10000', masterNameUid: '10000',
  interest: [{ tag: '美食探店', weight: 9 }, { tag: '旅行Vlog', weight: 7 }],
  learnedSamples: 40, learnedFrom: '关注列表+历史', learnedAt: now - 3_600_000,
  learnChance: 0.35, decayDays: 7, decayFloor: 1,
  login: { status: 'idle' }, loginText: '',
  notes: [{ id: 'a', status: 'pending', text: '待回', key: 'x' }],
  commentLog: [{ rpid: '1', at: now, text: '评论内容', bvid: 'BV1xx', title: '标题', kind: 'mention' }],
  failedComments: [{ at: now, text: '失败了', reason: '-111' }],
  history: [{ bvid: 'BV1zz', title: '看过', at: now }],
  lastRun: [{ bvid: 'BV1aa', title: '池内', aid: 1, cid: 2, duration: 300 }],
  current: { bvid: 'BV1aa', title: '当前视频', aid: 1, cid: 2, duration: 300 },
  watched: [{ bvid: 'BV1bb', title: '看过B' }],
  watchLog: [{ bvid: 'BV1aa', title: '它看过的一条', author: 'UP', source: 'plugin', at: now }],
  pending: { attempts: 1, done: 3, target: 12 },
  targetCount: 12, maxResume: 2, cruiseGapSec: 45, daysBack: 7, visionShots: 1,
  dwellSec: 300, mentionThreshold: 0.7, mentionChance: 0.7, offTopicShare: 0.3,
  followTraits: ['美食探店', '游戏电竞'], manualTopics: ['原神'],
  seedLinks: ['https://www.bilibili.com/video/BV1xx'],
  exhausted: false, paused: false, lastError: '出错了',
  priceInput: 2, priceOutput: 8, peakValley: true, offPeakDiscount: 0.5,
  styleGate: true, selfCheck: true, commentChance: 0.6, replyChance: 0.5,
  commentLearn: { count: 40, avgLen: 22, emojiRate: 0.2 },
  // 草稿两条：一条带贴合度（1.30.0 新字段）、一条被自检压住，用来覆盖这两个分支
  drafts: [
    { id: 'd1', bvid: 'BV1aa', aid: 1, title: '一条带贴合度的草稿', author: 'UP', text: '这条评论接着评论区那个点说的', at: new Date(now - 60000).toISOString(), status: 'ready', source: 'model', seenComments: 40, atName: 'demo-owner', material: 'subtitle', matchScore: 0.62, matchHits: ['剪辑', '开场'] },
    { id: 'd2', bvid: 'BV1bb', aid: 2, title: '一条被自检压住的草稿', author: 'UP2', text: '自检没过的草稿', at: new Date(now - 120000).toISOString(), status: 'held', reason: '太像 AI 写的', source: 'model', seenComments: 0, material: 'title', matchScore: null, matchHits: [] },
  ],
  // 抖音评论区设置（1.33.21）：覆盖「开启 + 草稿 + @」分支
  dyVisible: false, dyAuto: true, dyCommentMode: 'draft', dyCommentDailyCap: 3, dyCommentsToday: 1,
  dyCommentChance: 0.6, dyMentionChance: 0.5, dyMentionThreshold: 0.7, dyMentionName: 'demo-owner',
  dyDrafts: [{
    id: 'dd1', at: new Date(now - 60000).toISOString(), title: '抖音草稿一条', author: 'UP3',
    text: '画面里那个转身真的绝了', auto: true, atName: 'demo-owner', mention: '@demo-owner 这个想让你看看',
  }],
  dyHistory: [{ url: 'https://www.douyin.com/video/1', title: '抖音看过的', author: 'UP3', at: new Date(now - 120000).toISOString() }],
  // B站私信回复（1.33.24）
  dmReplyOn: true, dmOtherChance: 0.6, dmOtherDailyCap: 10,
  dmMasterToday: 2, dmOtherToday: 3, dmSince: now - 3600,
  dmSeen: [], dmLastSeq: {}, dmRetry: {},
  dmLog: [
    { key: 'dm1', at: now - 60000, uid: '10000', master: true, text: '收到啦，我在。' },
    { key: 'dm2', at: now - 120000, uid: '12345', master: false, text: '看到了，谢谢你的消息。' },
  ],
}
const CAP = { ...FULL, commentedToday: 10, commentDailyCap: 10, nextRunAt: now + 3_600_000, capBlockedDay: '2026-10-29' }
const PAUSED = { ...FULL, paused: true, runningSince: 0, nextRunAt: 0 }
const ST = scene === 'cap' ? CAP : (scene === 'paused' ? PAUSED : (scene === 'full' ? FULL : null))

const store = {}
// 探针支持 `--tab=notes|monitor|run|learn`：页签是字符串型 useState，布尔强制技巧对它无效，
// 只能从 localStorage 预置（客户端就是这么恢复页签的）。
const tabArg = process.argv.find((a) => a.startsWith('--tab='))
if (tabArg) store['dsh-whale-panel:tab'] = tabArg.slice('--tab='.length)
// `--plat=douyin`：面板最上面那个平台开关是字符串型 useState，同样只能从 localStorage 预置
const platArg = process.argv.find((a) => a.startsWith('--plat='))
if (platArg) store['dsh-whale-panel:platform'] = platArg.slice('--plat='.length)
// `--dytab=monitor|comment|record`：抖音分区自己的页签
const dyTabArg = process.argv.find((a) => a.startsWith('--dytab='))
if (dyTabArg) store['dsh-whale-panel:dytab'] = dyTabArg.slice('--dytab='.length)
global.window = {
  localStorage: {
    getItem: (k) => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v) },
    removeItem: (k) => { delete store[k] },
  },
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
}
global.document = { hidden: false }

const h = (type, props, ...children) => {
  if (typeof type !== 'string' && typeof type !== 'function') {
    throw new Error('元素类型非法：' + String(type) + '（props: ' + JSON.stringify(Object.keys(props || {})) + '）')
  }
  const flat = []
  const push = (c) => { if (Array.isArray(c)) c.forEach(push); else flat.push(c) }
  push(children)
  return { $$el: true, type, props: props || {}, children: flat }
}

let nullCount = 0
const fakeNulls = [
  ST,                                             // st
  { name: 'demo-owner', mid: 10000, face: '' },          // card
  { bvid: 'BV1aa', title: '视频', aid: 1, cid: 2, duration: 300, danmaku: 9 },
  { name: '选片中', detail: '目标 12 条 · 峰时' }, // phaseInfo
]
// 面板默认是收起的（只剩一个「鲸」小图标）。要体检面板本体，就得把第一个
// 布尔 useState 强制成 true（client.js 里第一个就是 open，见 useState(false)）。
// 探针加 --open 才这么做，默认保留真实行为，方便顺便验证「开机默认收起」。
let forceOpen = process.argv.includes('--open')
let boolStateCount = 0
// hook 计数：只统计「当前正在渲染的组件叫 Panel」时的调用。
// 用它抓一类真事故（1.33.0）——把 useCallback 写在 `if (!open) return 小图标` 之后，
// 一展开就多跑一个 hook，React 直接抛错、整个浮窗被摘掉。桩本身不校验 hook 顺序，
// 所以要靠「收起时 Panel 的 hook 数」和「展开时 Panel 的 hook 数」必须相等来兜。
let hookOwner = ''
let hookCalls = 0
// 每次「完整渲染一遍」之前都要重置这些计数器：否则第二次渲染拿到的 bool/null 状态
// 已经被上一趟消耗掉了（--html 导出会再渲染一遍，就会画成收起状态的「鲸」小图标）。
const resetRenderState = () => {
  boolStateCount = 0
  nullCount = 0
  hookCalls = 0
  hookOwner = ''
}
class ProbeComponent {
  constructor(props) {
    this.props = props || {}
    this.state = {}
  }

  setState(patch) {
    const next = typeof patch === 'function' ? patch(this.state, this.props) : patch
    this.state = { ...this.state, ...(next || {}) }
  }
}
ProbeComponent.prototype.isReactComponent = {}

const countHook = () => { if (hookOwner === 'Panel') hookCalls += 1 }

const React = {
  createElement: h,
  Component: ProbeComponent,
  useState: (init) => {
    countHook()
    let v
    if (typeof init === 'function') v = init()
    else if (init === null) { v = fakeNulls[nullCount] ?? null; nullCount += 1 }
    else if (Array.isArray(init)) {
      // 只有 Panel 自己的「事件流」数组给一条假日志（B站 监测页要看到样子）；
      // DySection 里的 comments / pick 这些空数组保持空，否则会多出「日志行」和一个坏图占位。
      v = init.length ? init : ((ST && hookOwner === 'Panel') ? [{ bvid: 'BV1aa', title: '条目', aid: 1, cid: 2, duration: 300, at: now, text: '日志行', kind: 'info', level: 'info' }] : [])
    } else v = init
    if (typeof v === 'boolean') {
      boolStateCount += 1
      if (forceOpen && boolStateCount === 1) v = true
    }
    return [v, () => {}]
  },
  useRef: (v) => { countHook(); return { current: v } },
  useEffect: () => { countHook() },
  useMemo: (f) => { countHook(); return f() },
  useCallback: (f) => { countHook(); return f },
  Fragment: 'fragment',
}

const PANEL_ID = (process.argv.find((a) => a.startsWith('--panel=')) || '--panel=whale-panel').slice(8)
const comps = new Map()
let Comp = null
global.window.__ModuleLoader__ = {
  load: ({ factory }) => {
    const mod = factory((name) => {
      if (name === 'react') return React
      throw new Error('意外的 require: ' + name)
    })
    mod.apply({
      slots: {
        inject: (name, fn) => fn(),
        register: (opts, C) => { comps.set(String(opts?.id || ''), C); if (String(opts?.id || '') === PANEL_ID) Comp = C },
      },
    })
  },
}
global.fetch = async () => ({ json: async () => ({ state: ST }) })

try {
  new Function('window', code)(global.window)
} catch (e) {
  console.error('模块加载就抛了：\n' + e.stack)
  process.exit(1)
}
if (!Comp) {
  console.error('没抓到组件：想要 ' + PANEL_ID + '，实际注册了 ' + (comps.size ? [...comps.keys()].join(', ') : '（无）'))
  process.exit(1)
}

/** 调用一个组件（类组件要 new，函数组件直接调）；错误边界类的边界行为也一并模拟 */
const runComp = (type, props) => {
  const prevOwner = hookOwner
  hookOwner = (type && type.name) || 'fn'
  try {
    if (type.prototype && type.prototype.isReactComponent) {
      const inst = new type(props || {})
      if (typeof type.getDerivedStateFromError === 'function') {
        // 近似 React 的行为：先按正常渲染，抛错后带 err 状态再渲染一次
        try {
          return inst.render()
        } catch (e) {
          inst.state = { ...inst.state, ...type.getDerivedStateFromError(e) }
          return inst.render()
        }
      }
      return inst.render()
    }
    return type(props || {})
  } finally {
    hookOwner = prevOwner
  }
}

let tree
try {
  tree = runComp(Comp, {})
} catch (e) {
  console.error('Panel() 渲染抛错：\n' + e.stack)
  process.exit(1)
}

let nodes = 0
const seen = new Set()
const bad = []
let texts = ''
const walk = (n, trail) => {
  if (n === null || n === undefined || typeof n === 'boolean') return
  if (typeof n === 'string' || typeof n === 'number') { texts += String(n) + '\u0000'; return }
  if (Array.isArray(n)) { n.forEach((c, i) => walk(c, trail + '[' + i + ']')); return }
  if (!n.$$el) { bad.push(trail + ' → 不是元素：' + typeof n); return }
  nodes += 1
  if (seen.has(n)) return
  seen.add(n)
  // 组件就地执行一遍：这样内层组件（抖音分区、图标、开关）真有毛病也能在这里炸出来
  if (typeof n.type === 'function') {
    let inner
    try {
      // 子元素要放进 props.children 再交给组件：错误边界就是靠 this.props.children 往下渲染的
      const props = { ...(n.props || {}) }
      if (n.children && n.children.length) props.children = n.children
      inner = runComp(n.type, props)
    } catch (e) {
      bad.push(trail + '>' + (n.type.name || 'fn') + ' 渲染抛错：' + (e && e.message))
      return
    }
    walk(inner, trail + '>' + (n.type.name || 'fn'))
    return
  }
  const kids = [...(n.children || [])]
  if (n.props && n.props.children !== undefined) kids.push(n.props.children)
  kids.forEach((c) => walk(c, trail + '>' + String(n.type)))
}
walk(tree, 'root')

if (bad.length) {
  console.error('发现非法节点：\n' + bad.join('\n'))
  process.exit(1)
}

// hook 数一致性检查（只在 --open 时做）：收起 / 展开两个状态下 Panel 的 hook 数必须一样多,
// 否则就是「hook 写在 if (!open) return 之后」那类致命 bug。
if (forceOpen) {
  const walkExec = (n) => {
    if (n === null || n === undefined || typeof n !== 'object') return
    if (Array.isArray(n)) { n.forEach(walkExec); return }
    if (!n.$$el) return
    if (typeof n.type === 'function') {
      const props = { ...(n.props || {}) }
      if (n.children && n.children.length) props.children = n.children
      let inner
      try { inner = runComp(n.type, props) } catch { return }
      walkExec(inner)
      return
    }
    ;(n.children || []).forEach(walkExec)
  }
  const measure = (open) => {
    forceOpen = open
    resetRenderState()
    walkExec(runComp(Comp, {}))
    return hookCalls
  }
  const expanded = measure(true)
  const collapsed = measure(false)
  forceOpen = true
  if (collapsed !== expanded) {
    console.error(`✗ hook 数不一致：收起时 ${collapsed} 个、展开时 ${expanded} 个 ——`
      + '\n  说明有 hook 写在 `if (!open) return` 之后，真机上点开就会抛错并把浮窗整块摘掉。')
    process.exit(1)
  }
}

console.log(`OK [${scene}] 元素节点 ${nodes} 个，无非法类型`)

// `--html=路径`：把整棵树序列化成静态 HTML，方便用无头浏览器截图核对视觉
const htmlArg = process.argv.find((a) => a.startsWith('--html='))
if (htmlArg) {
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  // React 会把样式里的数字当 px 处理，这里必须跟着补单位，否则 width:18 / gap:8 这种都是无效 CSS，
  // 预览图就会缺间距、缺尺寸（2026-12-14 踩过：迷你开关轨道宽度 18 直接塌成 0，看不见）。
  const UNITLESS = new Set([
    'fontweight', 'opacity', 'zindex', 'lineheight', 'flex', 'flexgrow', 'flexshrink',
    'order', 'zoom', 'animationiterationcount', 'columncount', 'gridrow', 'gridcolumn',
    'tabsize', 'orphans', 'widows', 'fillopacity', 'stopopacity', 'aspectratio',
  ])
  const cssText = (o) => Object.entries(o || {}).map(([k, v]) => {
    if (v === null || v === undefined || typeof v === 'function') return ''
    const key = k.replace(/[A-Z]/g, (m) => '-' + m.toLowerCase())
    if (typeof v === 'number' && v !== 0 && !UNITLESS.has(key)) return `${key}:${v}px;`
    return `${key}:${String(v)};`
  }).join('')
  const VOID = new Set(['img', 'input', 'br', 'hr', 'meta', 'link', 'source'])
  const ser = (n) => {
    if (n === null || n === undefined || typeof n === 'boolean') return ''
    if (typeof n === 'string' || typeof n === 'number') return esc(n)
    if (Array.isArray(n)) return n.map(ser).join('')
    if (!n.$$el) return ''
    if (typeof n.type === 'function') {
      const props = { ...(n.props || {}) }
      if (n.children && n.children.length) props.children = n.children
      return ser(runComp(n.type, props))
    }
    const props = n.props || {}
    let attrs = ''
    for (const [k, v] of Object.entries(props)) {
      if (k === 'key' || k === 'children' || k === 'ref' || typeof v === 'function' || v === null || v === undefined) continue
      if (k === 'style') { attrs += ` style="${esc(cssText(v))}"`; continue }
      if (k === 'className') { attrs += ` class="${esc(v)}"`; continue }
      attrs += ` ${k}="${esc(v)}"`
    }
    const t = String(n.type)
    const inner = [...(n.children || []), ...(props.children !== undefined ? [props.children] : [])].map(ser).join('')
    if (VOID.has(t)) return `<${t}${attrs}>`
    return `<${t}${attrs}>${inner}</${t}>`
  }
  const out = htmlArg.slice('--html='.length)
  // 再渲染一遍之前重置计数器，否则会画出「收起」状态（只剩一个鲸）
  forceOpen = true
  resetRenderState()
  fs.writeFileSync(out, `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<title>白鲸台 UI 预览</title>
<style>
  html,body{margin:0;min-height:100%}
  body{background:#0b1220;display:flex;justify-content:center;padding:20px 0;
       font-family:system-ui,-apple-system,"Segoe UI","PingFang SC",sans-serif}
  /* 预览页里把浮窗的 fixed 定位改成静态，方便整张截图 */
  body > div{position:static !important;max-height:none !important}
</style></head><body>${ser(tree)}</body></html>`, 'utf8')
  console.log(`· 已导出静态预览：${out}`)
}

// `--dump=路径`：把整棵树里的文字导出成 UTF-8 文件（中文走命令行会被 GBK 搞坏，所以用文件核对文案）
const dumpArg = process.argv.find((a) => a.startsWith('--dump='))
if (dumpArg) {
  const out = dumpArg.slice('--dump='.length)
  fs.writeFileSync(out, texts.split('\u0000').filter((t) => t.trim()).join('\n'), 'utf8')
  console.log(`· 已导出界面文字：${out}`)
}

// `--grep=文本`：顺便确认某段 UI 文案真的渲染出来了（改文案时用来防「写了但没显示」）
const grepArg = process.argv.find((a) => a.startsWith('--grep='))
if (grepArg) {
  const needle = grepArg.slice('--grep='.length)
  const hits = texts.split('\u0000').filter((t) => t.includes(needle))
  if (!hits.length) {
    console.error(`✗ 界面里没有「${needle}」`)
    process.exit(1)
  }
  console.log(`✓ 命中「${needle}」：${hits.slice(0, 3).map((t) => t.trim()).join(' | ')}`)
}
