#!/usr/bin/env node
/**
 * 抖音 CDP 探针：用真实 Edge（自带签名/指纹）打开视频页，读 video 状态、截图、测 screencast。
 *
 * 用法：
 *   node tools/cdp-douyin.cjs --url="https://www.douyin.com/video/7718793669511367971"
 *   node tools/cdp-douyin.cjs --url=... --headed          # 有头（首次可能要扫码登录）
 *   node tools/cdp-douyin.cjs --url=... --shot=D:\x.png   # 截图落盘
 *   node tools/cdp-douyin.cjs --url=... --frames=10       # 数 screencast 帧
 *   node tools/cdp-douyin.cjs --url=... --keep            # 不关浏览器
 */
'use strict'

const { spawn } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const http = require('node:http')

const EDGE = process.env.CDP_EDGE || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
const PORT = Number(process.env.CDP_PORT || 9333)
const PROFILE = process.env.CDP_PROFILE || 'D:\\plugins\\.tools\\cdp-profile'

const args = process.argv.slice(2)
function flag(name) {
  return args.includes('--' + name)
}
function opt(name, dflt) {
  const hit = args.find((a) => a.startsWith('--' + name + '='))
  return hit ? hit.slice(name.length + 3) : dflt
}

const URL_TO_OPEN = opt('url', 'https://www.douyin.com/video/7718793669511367971')
const HEADED = flag('headed')
const KEEP = flag('keep')
const SHOT = opt('shot', '')
const FRAMES = Number(opt('frames', '0'))
const SETTLE = Number(opt('settle', '6000'))

const log = (...a) => console.log(...a)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function httpJson(method, p) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: PORT, path: p, method }, (res) => {
      let b = ''
      res.on('data', (c) => (b += c))
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, json: JSON.parse(b) })
        } catch {
          resolve({ status: res.statusCode, raw: b })
        }
      })
    })
    req.on('error', reject)
    req.setTimeout(4000, () => req.destroy(new Error('http timeout')))
    req.end()
  })
}

async function waitPort(ms) {
  const until = Date.now() + ms
  let lastErr = ''
  while (Date.now() < until) {
    try {
      const r = await httpJson('GET', '/json/version')
      if (r.json && r.json.webSocketDebuggerUrl) return r.json
      lastErr = JSON.stringify(r).slice(0, 200)
    } catch (e) {
      lastErr = e.message
    }
    await sleep(300)
  }
  throw new Error('CDP 端口未就绪: ' + lastErr)
}

class Cdp {
  constructor(ws) {
    this.ws = ws
    this.seq = 0
    this.pending = new Map()
    this.handlers = new Map()
    ws.addEventListener('message', (ev) => {
      let msg
      try {
        msg = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data))
      } catch {
        return
      }
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id)
        this.pending.delete(msg.id)
        if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)))
        else resolve(msg.result)
        return
      }
      if (msg.method) {
        const hs = this.handlers.get(msg.method)
        if (hs) for (const h of hs) h(msg.params)
      }
    })
  }
  static async connect(url) {
    const ws = new WebSocket(url)
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true })
      ws.addEventListener('error', (e) => reject(new Error('ws error')), { once: true })
      setTimeout(() => reject(new Error('ws open timeout')), 10000)
    })
    return new Cdp(ws)
  }
  on(method, fn) {
    if (!this.handlers.has(method)) this.handlers.set(method, [])
    this.handlers.get(method).push(fn)
  }
  send(method, params) {
    const id = ++this.seq
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.ws.send(JSON.stringify({ id, method, params: params || {} }))
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id)
          reject(new Error('cdp timeout: ' + method))
        }
      }, 45000)
    })
  }
  async eval(expr) {
    const r = await this.send('Runtime.evaluate', {
      expression: expr,
      returnByValue: true,
      awaitPromise: true,
      userGesture: true,
    })
    if (r.exceptionDetails) {
      return { __error: r.exceptionDetails.text || 'eval error', detail: r.exceptionDetails.exception?.description }
    }
    return r.result ? r.result.value : undefined
  }
  close() {
    try {
      this.ws.close()
    } catch {}
  }
}

const PROBE_EXPR = `(() => {
  const vs = Array.from(document.querySelectorAll('video'))
  const one = (v) => ({
    src: String(v.currentSrc || v.src || '').slice(0, 160),
    readyState: v.readyState,
    currentTime: Number(v.currentTime.toFixed(2)),
    duration: Number.isFinite(v.duration) ? Number(v.duration.toFixed(2)) : null,
    videoWidth: v.videoWidth,
    videoHeight: v.videoHeight,
    paused: v.paused,
    muted: v.muted,
    volume: v.volume,
    rect: (() => { const r = v.getBoundingClientRect(); return [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)] })(),
  })
  const meta = document.querySelector('meta[property="og:title"]')
  return {
    href: location.href,
    title: document.title,
    og: meta ? meta.getAttribute('content') : null,
    hasRouterData: !!window._ROUTER_DATA,
    bodyLen: (document.body && document.body.innerText || '').length,
    videoCount: vs.length,
    videos: vs.slice(0, 3).map(one),
    textHead: ((document.body && document.body.innerText) || '').replace(/\\s+/g, ' ').slice(0, 400),
  }
})()`

async function main() {
  if (!fs.existsSync(EDGE)) throw new Error('找不到 Edge: ' + EDGE)
  fs.mkdirSync(PROFILE, { recursive: true })

  const wait0 = Number(opt('wait', '0'))
  if (wait0) {
    log(`[1] 等 ${wait0}ms 让已在跑的实例退出…`)
    await sleep(wait0)
  }

  const chromeArgs = [
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${PROFILE}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-features=Translate,MediaRouter',
    '--autoplay-policy=no-user-gesture-required',
    '--window-size=1280,860',
    'about:blank',
  ]
  if (!HEADED) {
    chromeArgs.unshift('--headless=new')
    chromeArgs.splice(3, 0, '--disable-gpu', '--mute-audio')
  }

  log(`[1] 启动 Edge ${HEADED ? '(有头)' : '(无头)'} port=${PORT}`)
  const child = spawn(EDGE, chromeArgs, { stdio: 'ignore', detached: true })
  child.unref()

  const ver = await waitPort(20000)
  log('[2] CDP 就绪:', ver.Browser)

  let page
  try {
    const t = await httpJson('PUT', '/json/new?url=about%3Ablank')
    page = t.json
  } catch (e) {
    log('    新建标签失败，复用现有标签:', e.message)
  }
  if (!page || !page.webSocketDebuggerUrl) {
    const list = await httpJson('GET', '/json/list')
    page = (list.json || []).find((x) => x.type === 'page')
  }
  if (!page) throw new Error('没有可用 page 目标')
  log('[3] 目标:', page.id, page.webSocketDebuggerUrl.slice(0, 60) + '…')

  const cdp = await Cdp.connect(page.webSocketDebuggerUrl)
  await cdp.send('Page.enable')
  await cdp.send('Runtime.enable')
  await cdp.send('Network.enable')

  const netFails = []
  cdp.on('Network.loadingFailed', (p) => netFails.push((p.errorText || '') + ' ' + (p.type || '')))
  const consoleErrs = []
  cdp.on('Runtime.consoleAPICalled', (p) => {
    if (p.type === 'error') consoleErrs.push(p.args.map((a) => a.value || a.description || '').join(' ').slice(0, 200))
  })
  cdp.on('Page.javascriptDialogOpening', () => cdp.send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {}))

  let loaded = false
  cdp.on('Page.loadEventFired', () => (loaded = true))

  log('[4] 打开', URL_TO_OPEN)
  const t0 = Date.now()
  await cdp.send('Page.navigate', { url: URL_TO_OPEN })

  // 等 load 或 25s
  while (!loaded && Date.now() - t0 < 25000) await sleep(200)
  log('    load 事件:', loaded, `(${Date.now() - t0}ms)`)

  // 等 video 出现并开始缓冲
  const deadline = Date.now() + SETTLE + 20000
  let probe = null
  while (Date.now() < deadline) {
    probe = await cdp.eval(PROBE_EXPR)
    const v = probe && probe.videos && probe.videos[0]
    if (v && v.readyState >= 2) break
    await sleep(500)
  }
  await sleep(Math.min(SETTLE, 4000))
  probe = await cdp.eval(PROBE_EXPR)
  log('[5] 页面探测:\n' + JSON.stringify(probe, null, 2).slice(0, 2600))

  // 推进一步时间看 currentTime 是否动
  const before = await cdp.eval(TIME_EXPR)
  await sleep(1500)
  const after = await cdp.eval(TIME_EXPR)
  log('[6] currentTime 采样:', JSON.stringify({ before, after }))

  if (SHOT) {
    const s = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
    const buf = Buffer.from(s.data, 'base64')
    fs.mkdirSync(path.dirname(SHOT), { recursive: true })
    fs.writeFileSync(SHOT, buf)
    log(`[7] 截图 ${SHOT} ${(buf.length / 1024).toFixed(1)} KB`)
  }

  if (FRAMES > 0) {
    let count = 0
    let bytes = 0
    let firstAt = 0
    cdp.on('Page.screencastFrame', async (p) => {
      count++
      if (!firstAt) firstAt = Date.now()
      bytes += Math.ceil((p.data.length * 3) / 4)
      try {
        await cdp.send('Page.screencastFrameAck', { sessionId: p.sessionId })
      } catch {}
    })
    await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 55, maxWidth: 960, everyNthFrame: 1 })
    log(`[8] screencast 开 ${FRAMES} 帧上限 / 8s …`)
    const t1 = Date.now()
    while (count < FRAMES && Date.now() - t1 < 8000) await sleep(150)
    await cdp.send('Page.stopScreencast').catch(() => {})
    log(`    收到 ${count} 帧, ${(bytes / 1024).toFixed(1)} KB, 首帧延迟 ${firstAt ? firstAt - t1 : -1}ms`)
  }

  const net = await cdp.eval(`({ ok: true })`)
  log('[9] 网络失败样本:', netFails.slice(0, 8))
  log('[10] 控制台错误样本:', consoleErrs.slice(0, 6))

  cdp.close()
  if (!KEEP) {
    try {
      await httpJson('GET', '/json/close/' + page.id)
    } catch {}
    log('[11] 关闭页面，结束')
  } else {
    log('[11] --keep：浏览器留着')
  }
  process.exit(0)
}

const TIME_EXPR = `(() => {
  const v = document.querySelector('video')
  return v ? { t: Number(v.currentTime.toFixed(2)), paused: v.paused, rs: v.readyState } : null
})()`

main().catch((e) => {
  console.error('探针失败:', e.message)
  process.exit(1)
})
