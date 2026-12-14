#!/usr/bin/env node
/**
 * 抖音 CDP 公共库：启动 Edge、连 CDP、发命令、读 video 状态、抓帧。
 * 只在 tools/ 下用（CJS）。插件宿主侧有自己的一份 ESM 实现。
 */
'use strict'

const { spawn } = require('node:child_process')
const fs = require('node:fs')
const http = require('node:http')

const EDGE = process.env.CDP_EDGE || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function httpJson(port, method, p) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: p, method }, (res) => {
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

async function waitPort(port, ms) {
  const until = Date.now() + ms
  let last = ''
  while (Date.now() < until) {
    try {
      const r = await httpJson(port, 'GET', '/json/version')
      if (r.json && r.json.webSocketDebuggerUrl) return r.json
      last = JSON.stringify(r).slice(0, 160)
    } catch (e) {
      last = e.message
    }
    await sleep(300)
  }
  throw new Error('CDP 端口未就绪: ' + last)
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
      ws.addEventListener('error', () => reject(new Error('ws error')), { once: true })
      setTimeout(() => reject(new Error('ws open timeout')), 10000)
    })
    return new Cdp(ws)
  }

  on(method, fn) {
    if (!this.handlers.has(method)) this.handlers.set(method, [])
    this.handlers.get(method).push(fn)
  }

  send(method, params, timeoutMs) {
    const id = ++this.seq
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.ws.send(JSON.stringify({ id, method, params: params || {} }))
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id)
          reject(new Error('cdp timeout: ' + method))
        }
      }, timeoutMs || 45000)
    })
  }

  async eval(expression) {
    const r = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
      userGesture: true,
    })
    if (r.exceptionDetails)
      return { __error: r.exceptionDetails.text || 'eval error', detail: r.exceptionDetails.exception?.description }
    return r.result ? r.result.value : undefined
  }

  close() {
    try {
      this.ws.close()
    } catch {}
  }
}

/** 启动（或复用）一个带调试端口的 Edge，返回 {port, child, reused} */
async function launch({ port = 9333, profile, headed = false, waitMs = 0, windowSize = '1280,860' } = {}) {
  if (!fs.existsSync(EDGE)) throw new Error('找不到 Edge: ' + EDGE)
  fs.mkdirSync(profile, { recursive: true })

  // 端口已开 = 已在跑，直接复用
  try {
    const v = await httpJson(port, 'GET', '/json/version')
    if (v.json && v.json.webSocketDebuggerUrl) return { port, child: null, reused: true, version: v.json.Browser }
  } catch {}

  if (waitMs) await sleep(waitMs)

  const argv = []
  if (!headed) {
    // 同 douyincdp.js：Edge 159 在无头下不加 --no-sandbox 可能连上 WS 但 Page.enable 永远没响应
    argv.push('--headless=new', '--disable-gpu', '--mute-audio', '--no-sandbox')
  }
  argv.push(
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-features=Translate,MediaRouter',
    '--autoplay-policy=no-user-gesture-required',
    `--window-size=${windowSize}`,
    'about:blank',
  )
  const child = spawn(EDGE, argv, { stdio: 'ignore', detached: true })
  child.unref()
  const ver = await waitPort(port, 25000)
  return { port, child, reused: false, version: ver.Browser }
}

/** 新建标签并返回 page 目标 */
async function newPage(port, url = 'about:blank') {
  try {
    const t = await httpJson(port, 'PUT', '/json/new?url=' + encodeURIComponent(url))
    if (t.json && t.json.webSocketDebuggerUrl) return t.json
  } catch {}
  const list = await httpJson(port, 'GET', '/json/list')
  return (list.json || []).find((x) => x.type === 'page')
}

const PROBE_VIDEO = `(() => {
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
    rect: (() => { const r = v.getBoundingClientRect(); return [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)] })(),
  })
  const meta = document.querySelector('meta[property="og:title"]')
  const body = (document.body && document.body.innerText || '')
  return {
    href: location.href,
    title: document.title,
    og: meta ? meta.getAttribute('content') : null,
    hasRouterData: !!window._ROUTER_DATA,
    bodyLen: body.length,
    videoCount: vs.length,
    videos: vs.slice(0, 3).map(one),
    textHead: body.replace(/\\s+/g, ' ').slice(0, 400),
  }
})()`

module.exports = { EDGE, sleep, httpJson, waitPort, Cdp, launch, newPage, PROBE_VIDEO }
