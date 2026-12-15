/**
 * 抖音 CDP 会话（宿主侧）
 *
 * 为什么走浏览器：抖音的业务接口全部要求 `a_bogus` + `uifid` 设备指纹，
 * 拿不到、也不该去伪造。真实 Edge 会自己算签名，我们只是「看它的画面、读它的播放进度」。
 *
 * 能力：
 *   - ensure()      启动/复用一个带调试端口的无头 Edge（独立 profile，登录态持久化）
 *   - open(url)     打开某个作品页，等首帧缓冲
 *   - snapshot()    读标题/作者/时长/当前进度/播放状态
 *   - frame(since)  取最新画面（Page.startScreencast 的帧，前端 <img> 直接显示）
 *   - loginQr()     在页面里点开登录框，把二维码的 dataURL 抠出来给前端显示
 *   - loginState()  看 cookie 里有没有 sessionid
 *
 * 一切只读：不刷评论、不点赞、不住页，不模拟鼠标点击以外的任何写操作。
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const EDGE_CANDIDATES = [
  process.env.WHALE_EDGE,
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  path.join(process.env.LOCALAPPDATA || '', 'Microsoft\\Edge\\Application\\msedge.exe'),
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
].filter(Boolean)

export const FRAME_KEEP = 8

/**
 * 不开浏览器，直接读 profile 的 Cookie 库看「有没有登录票据」（只看 cookie 名字，不解密值）。
 * 为什么需要：面板原来只在浏览器活着时才问得到登录态，浏览器一关就显示「未登录」，
 * 用户点「扫码登录」→ 宿主开窗后才发现其实登着 → 立刻把窗关掉 → 看起来就是「第一次点会闪退」。
 * v1.33.19：浏览器没开时也先读库，登录态和扫码按钮从一开始就一致。
 */
export async function profileLoginState(profile) {
  try {
    const { DatabaseSync } = await import('node:sqlite')
    const file = path.join(profile, 'Default', 'Network', 'Cookies')
    try { await fs.access(file) } catch { return { ok: true, alive: false, loggedIn: false, cookieCount: 0, marks: [], persisted: true } }
    const db = new DatabaseSync(file, { readOnly: true })
    try {
      const rows = db.prepare("select name, CAST(expires_utc AS TEXT) as exp from cookies where host_key like '%douyin%'").all()
      // expires_utc 是「1601 年起的微秒数」，比 JS 安全整数大 → 用 BigInt 比；
      // 过期的 sessionid 不算登录（不然浏览器关了还显示「已登录」，一开窗才发现过期）。
      const nowWin = BigInt(Date.now() + 11644473600000) * 1000n
      const live = rows.filter((r) => {
        let e = 0n
        try { e = BigInt(String(r.exp || '0')) } catch {}
        return e === 0n || e > nowWin
      })
      const names = live.map((r) => String(r.name || ''))
      const marks = names.filter((n) => /session|sid|uid_tt|passport/.test(n)).slice(0, 8)
      return {
        ok: true, alive: false, persisted: true,
        loggedIn: names.some((n) => /^sessionid/.test(n)),
        cookieCount: names.length, marks,
      }
    } finally {
      try { db.close() } catch {}
    }
  } catch (e) {
    return { ok: false, alive: false, persisted: true, loggedIn: false, error: String(e?.message || e) }
  }
}

/**
 * 起点兜底视频：只在「没打开过任何作品、也没有历史」时用来把登录框/自动刷带起来。
 * 任意一条公开作品都行；万一它没了，ensureVideo 会报错，让用户粘一条链接即可。
 */
export const SEED_VIDEO_ID = '7718793669511367971'

function httpJson(port, method, p) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: p, method }, (res) => {
      let b = ''
      res.on('data', (c) => (b += c))
      res.on('end', () => {
        try { resolve(JSON.parse(b)) } catch { resolve(null) }
      })
    })
    req.on('error', reject)
    req.setTimeout(4000, () => req.destroy(new Error('timeout')))
    req.end()
  })
}

async function portAlive(port) {
  try {
    const v = await httpJson(port, 'GET', '/json/version')
    return v && v.webSocketDebuggerUrl ? v : null
  } catch { return null }
}

/** 极简 CDP 客户端（全局 WebSocket） */
class Cdp {
  constructor(ws) {
    this.ws = ws
    this.seq = 0
    this.pending = new Map()
    this.handlers = new Map()
    ws.addEventListener('message', (ev) => {
      let msg
      try { msg = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data)) } catch { return }
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id)
        this.pending.delete(msg.id)
        if (msg.error) reject(new Error(msg.error.message || 'cdp error'))
        else resolve(msg.result)
        return
      }
      if (msg.method) {
        const hs = this.handlers.get(msg.method)
        if (hs) for (const h of hs) { try { h(msg.params) } catch {} }
      }
    })
    ws.addEventListener('close', () => {
      for (const { reject } of this.pending.values()) reject(new Error('cdp closed'))
      this.pending.clear()
    })
  }

  static async connect(url) {
    if (typeof WebSocket !== 'function') throw new Error('Node 没有全局 WebSocket，无法连 CDP')
    const ws = new WebSocket(url)
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('ws open timeout')), 10000)
      ws.addEventListener('open', () => { clearTimeout(t); resolve() }, { once: true })
      ws.addEventListener('error', () => { clearTimeout(t); reject(new Error('ws error')) }, { once: true })
    })
    return new Cdp(ws)
  }

  on(method, fn) {
    if (!this.handlers.has(method)) this.handlers.set(method, [])
    this.handlers.get(method).push(fn)
  }

  send(method, params, timeoutMs = 30000) {
    const id = ++this.seq
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      try { this.ws.send(JSON.stringify({ id, method, params: params || {} })) } catch (e) { reject(e); return }
      setTimeout(() => {
        if (this.pending.has(id)) { this.pending.delete(id); reject(new Error('cdp timeout: ' + method)) }
      }, timeoutMs)
    })
  }

  async eval(expression, timeoutMs = 20000) {
    const r = await this.send('Runtime.evaluate', {
      expression, returnByValue: true, awaitPromise: true, userGesture: true,
    }, timeoutMs)
    if (r.exceptionDetails) return { __error: r.exceptionDetails.text || 'eval error' }
    return r.result ? r.result.value : undefined
  }

  close() { try { this.ws.close() } catch {} }
}

const JS_SNAPSHOT = `(() => {
  const v = document.querySelector('video')
  const body = (document.body && document.body.innerText) || ''
  // 作者名：取「旁边有粉丝/获赞」的那个用户链接，避开导航里那个「我的」
  const NAV = new Set(['我的', '首页', '朋友', '关注', '推荐', '精选', '直播', '放映厅', '短剧', '小游戏', '搜索'])
  let author = ''
  for (const a of document.querySelectorAll('a[href*="/user/"]')) {
    const n = (a.innerText || '').trim()
    if (!n || n.length > 30 || NAV.has(n)) continue
    let p = a.parentElement
    let near = ''
    for (let i = 0; i < 3 && p; i++, p = p.parentElement) near += (p.innerText || '')
    if (/粉丝|获赞/.test(near)) { author = n; break }
  }
  let title = (document.title || '').replace(/\\s*-\\s*抖音$/, '').trim()
  const likeEl = document.querySelector('[data-e2e="video-player-digg"], [data-e2e="like-count"]')
  return {
    url: location.href,
    title,
    author,
    like: likeEl ? (likeEl.innerText || '').trim().slice(0, 12) : '',
    video: v ? {
      t: Number((v.currentTime || 0).toFixed(2)),
      d: Number.isFinite(v.duration) ? Number(v.duration.toFixed(1)) : 0,
      paused: !!v.paused,
      ended: !!v.ended,
      loop: !!v.loop,
      rs: v.readyState,
      w: v.videoWidth,
      h: v.videoHeight,
    } : null,
    loginModal: /扫码登录|验证码登录|密码登录/.test(body),
    captcha: /请完成下列验证|验证码中间页/.test(body + title),
    // 抖音 404 页：「这个不活了」+ 一只躺着的鲸；没有播放器且页面很短
    is404: !v && (/这个不活了/.test(body) || (/404/.test(body) && body.length < 2000)),
    // 内嵌浏览器的网络错误页（最常见：系统代理指向 Clash 但 Clash 没开 → 代理服务器拒绝连接）
    netError: String(location.href).startsWith('chrome-error://') ||
      /你尚未连接|代理服务器拒绝连接|代理服务器不可用|ERR_PROXY_CONNECTION_FAILED|ERR_INTERNET_DISCONNECTED|ERR_NAME_NOT_RESOLVED|ERR_CONNECTION_REFUSED/.test(body),
    // 抖音「身份验证」（为了保障账号安全 / 获取验证码 / 确认为本人操作）：必须在可见窗口里由人手点
    verify: /身份验证/.test(body + title) && /为了保障账号安全|确认为您本人操作|获取验证码|短信验证|安全验证/.test(body),
    bodyLen: body.length,
    text: body.replace(/\\s+/g, ' ').slice(0, 500),
  }
})()`

/* 作品页右侧的推荐视频链接（带尺寸过滤，避开导航里的 icon 链接） */
const JS_RECOMMEND_LINKS = `(() => {
  const seen = new Set()
  const out = []
  for (const a of document.querySelectorAll('a[href*="/video/"]')) {
    const m = /\\/video\\/(\\d{15,22})/.exec(a.getAttribute('href') || '')
    if (!m || seen.has(m[1])) continue
    const r = a.getBoundingClientRect()
    if (r.width < 40 || r.height < 40) continue
    seen.add(m[1])
    out.push({ id: m[1], w: Math.round(r.width), y: Math.round(r.y) })
  }
  return { list: out.slice(0, 12) }
})()`

/* 用真实鼠标事件点（el.click() 打不开抖音的登录框：它挂了 isTrusted 的事件） */
const JS_LOGIN_BTN_PT = `(() => {
  const els = [...document.querySelectorAll('*')].filter(el => {
    if ((el.innerText || '').trim() !== '登录') return false
    const r = el.getBoundingClientRect()
    return r.width > 0 && r.height > 0 && r.top < 140 && r.left > window.innerWidth * 0.55
  })
  els.sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left)
  const el = els[0]
  if (!el) return null
  const r = el.getBoundingClientRect()
  return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }
})()`

const JS_COMMENT_BOX_PT = `(() => {
  const el = [...document.querySelectorAll('*')].find(e =>
    (e.innerText || '').trim().includes('请先登录后发表评论') && e.getBoundingClientRect().width > 0)
  if (!el) return null
  const r = el.getBoundingClientRect()
  return { x: Math.round(r.x + Math.min(60, r.width / 2)), y: Math.round(r.y + r.height / 2) }
})()`


const JS_QR = `(() => {
  const near = (el) => {
    let p = el
    for (let i = 0; i < 4 && p; i++, p = p.parentElement) {
      const t = p.innerText || ''
      if (t.includes('扫码登录') || t.includes('扫一扫')) return true
    }
    return false
  }
  const cands = []
  for (const el of document.querySelectorAll('img, canvas')) {
    const r = el.getBoundingClientRect()
    if (r.width < 120 || r.width > 460) continue
    if (Math.abs(r.width - r.height) > 20) continue
    if (r.top < 0 || r.left < 0) continue
    let score = 0
    if (near(el)) score += 10
    if (el.tagName === 'CANVAS') score += 4
    if (el.tagName === 'IMG' && String(el.src || '').startsWith('data:image')) score += 6
    cands.push({ el, score })
  }
  cands.sort((a, b) => b.score - a.score)
  for (const c of cands) {
    try {
      if (c.el.tagName === 'IMG') {
        const s = c.el.currentSrc || c.el.src || ''
        if (s.startsWith('data:image')) return { ok: true, qr: s, kind: 'img' }
      } else if (c.el.tagName === 'CANVAS') {
        return { ok: true, qr: c.el.toDataURL('image/png'), kind: 'canvas' }
      }
    } catch (e) {}
  }
  return { ok: false, error: '页面上没找到二维码' }
})()`

function parseAwemeId(text) {
  const s = String(text || '')
  let m = /(?:video|note|share\/video)\/(\d{15,22})/.exec(s)
  if (m) return m[1]
  m = /\b(\d{19})\b/.exec(s)
  return m ? m[1] : ''
}

export class DouyinCdp {
  constructor({ profile, port = 9344, headed = false } = {}) {
    this.profile = profile
    this.port = port
    // true = 显示浏览器窗口（抖音「身份验证」要人手点，无头没法操作）；默认无头
    this.headed = Boolean(headed)
    this.cdp = null
    this.pageId = ''
    this.version = ''
    this.frames = []          // [{ seq, data, t, ts }]
    this.frameSeq = 0
    this.casting = false
    this.lastSeen = 0         // 前端最后一次来取帧的时间
    this.lastUrl = ''
    this.lastError = ''
    this.busy = ''
    this.launched = false
  }

  get alive() { return Boolean(this.cdp) }

  async ensure() {
    if (this.cdp) return this
    if (this.busy) throw new Error('正在' + this.busy)
    this.busy = '启动浏览器'
    try {
      let edge = ''
      for (const p of EDGE_CANDIDATES) {
        try { const st = await fs.stat(p); if (st.isFile()) { edge = p; break } } catch {}
      }
      if (!edge) throw new Error('找不到 Edge/Chrome 可执行文件')

      // 起浏览器（端口已经有人开着就直接复用）
      const boot = async () => {
        let ver = await portAlive(this.port)
        if (ver) return ver
        await fs.mkdir(this.profile, { recursive: true })
        const argv = [
          // headed = 显示窗口（抖音「身份验证」需要人手点）；默认无头
          ...(this.headed ? [] : ['--headless=new', '--disable-gpu', '--mute-audio']),
          // 2026-12-14 实测：这只 Edge（159）不加 --no-sandbox 时，WS 连上了
          // 但 Page.enable / Runtime.evaluate 一直不返回（30s 超时）→ 扫码弹不出。
          // 专用 profile 只访问抖音，这里关掉渲染进程沙箱换稳定。
          '--no-sandbox',
          // 2026-12-14 实测：系统代理开着（Clash 127.0.0.1:7897）但 Clash 没运行时，
          // Edge 整页变成「代理服务器拒绝连接 / 你尚未连接」→ 面板显示"无网"。
          // 抖音/B站 国内直连就够，这只浏览器固定不走系统代理，不再被 Clash 开关连累。
          '--no-proxy-server',
          `--remote-debugging-port=${this.port}`,
          `--user-data-dir=${this.profile}`,
          '--no-first-run', '--no-default-browser-check',
          '--disable-features=Translate,MediaRouter',
          '--autoplay-policy=no-user-gesture-required',
          '--window-size=1280,860',
          'about:blank',
        ]
        const child = spawn(edge, argv, { stdio: 'ignore', detached: true })
        child.unref()
        for (let i = 0; i < 60; i += 1) {
          await sleep(300)
          ver = await portAlive(this.port)
          if (ver) break
        }
        if (!ver) throw new Error('浏览器起来了但调试端口没响应')
        this.launched = true
        return ver
      }

      let ver = await boot()
      this.version = ver.Browser || ''

      // 刚 shutdown 完马上又拉起时，端口可能还半死不活：新建标签会 socket hang up / 拿不到页。
      // 失败就等一下，端口真没了就重新起一只（1.33.8 踩过：关掉后立刻点扫码登录）。
      let page = null
      for (let attempt = 0; attempt < 4; attempt += 1) {
        try {
          const t = await httpJson(this.port, 'PUT', '/json/new?url=' + encodeURIComponent('about:blank'))
          if (t && t.webSocketDebuggerUrl) page = t
        } catch {}
        if (!page) {
          try {
            const list = await httpJson(this.port, 'GET', '/json/list')
            page = (Array.isArray(list) ? list : []).find((x) => x.type === 'page' && x.webSocketDebuggerUrl)
          } catch {}
        }
        if (page && page.webSocketDebuggerUrl) break
        await sleep(700)
        const still = await portAlive(this.port)
        if (!still) { ver = await boot(); this.version = ver.Browser || '' }
      }
      if (!page) throw new Error('没有可用的浏览器标签')

      this.pageId = page.id || ''
      try {
        this.cdp = await Cdp.connect(page.webSocketDebuggerUrl)
      } catch (e) {
        // 端口在、WS 连不上：多半是上一只浏览器还在收尾，等一会重连一次
        await sleep(900)
        const list = await httpJson(this.port, 'GET', '/json/list').catch(() => null)
        const again = (Array.isArray(list) ? list : []).find((x) => x.type === 'page' && x.webSocketDebuggerUrl)
        if (!again) throw e
        this.pageId = again.id || ''
        this.cdp = await Cdp.connect(again.webSocketDebuggerUrl)
      }
      // 连上 WS 不等于能发命令：renderer 没起来时 Page.enable 会挂到超时。
      // 这里失败必须把 cdp 清掉，否则后面每个动作都以为「还活着」，一直超时（2026-12-14 实测）。
      const cdp = this.cdp
      try {
        await cdp.send('Page.enable')
        await cdp.send('Runtime.enable')
        await cdp.send('Network.enable')
        cdp.on('Page.javascriptDialogOpening', () => {
          cdp.send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {})
        })
        cdp.on('Page.screencastFrame', (p) => {
          this.frameSeq += 1
          this.frames.push({ seq: this.frameSeq, data: p.data, ts: Date.now() })
          if (this.frames.length > FRAME_KEEP) this.frames.shift()
          cdp.send('Page.screencastFrameAck', { sessionId: p.sessionId }).catch(() => {})
        })
        // 浏览器中途崩了 / 被关掉：把会话清掉，下次动作会重新 ensure()。
        cdp.ws?.addEventListener?.('close', () => {
          if (this.cdp === cdp) {
            this.cdp = null
            this.pageId = ''
            this.casting = false
          }
        })
        await this.cast(true)
        return this
      } catch (e) {
        try { cdp.close() } catch {}
        if (this.cdp === cdp) {
          this.cdp = null
          this.pageId = ''
          this.casting = false
        }
        throw e
      }
    } finally {
      this.busy = ''
    }
  }

  async cast(on) {
    if (!this.cdp) return
    try {
      if (on && !this.casting) {
        // 面板只有 366px 宽，900px/62 质量对显示是浪费：
        // 每帧 ~70KB 的 base64 要塞进 React 状态，帧一大整个面板就发滞（1.33.6 实测结论）。
        // 640px / 55 质量在面板里看不出差别，体积差不多减半。
        await this.cdp.send('Page.startScreencast', { format: 'jpeg', quality: 55, maxWidth: 640, everyNthFrame: 2 })
        this.casting = true
      } else if (!on && this.casting) {
        await this.cdp.send('Page.stopScreencast')
        this.casting = false
      }
    } catch { this.casting = false }
  }

  async open(input) {
    await this.ensure()
    const awemeId = parseAwemeId(input)
    let url = ''
    if (/^https?:\/\//.test(String(input || ''))) {
      const raw = String(input).trim()
      if (/v\.douyin\.com|iesdouyin\.com/.test(raw) && !awemeId) {
        throw new Error('短链里没解析出作品号，请直接给作品页链接或完整分享文案')
      }
      url = awemeId ? `https://www.douyin.com/video/${awemeId}` : raw
    } else if (awemeId) {
      url = `https://www.douyin.com/video/${awemeId}`
    } else {
      throw new Error('没认出作品号')
    }
    this.lastUrl = url
    await this.cdp.send('Page.navigate', { url })
    // 有播放器才算「真的打开了」：抖音把不存在的作品直接重定向到「精选」页，
    // `<video>` 元素还在但 0×0、readyState 0，光看元素存在会误判成功。
    const usable = (s) => Boolean(s && s.video && s.video.rs > 0 && s.video.w > 0)
    const until = Date.now() + 25000
    let snap = null
    let good = null
    while (Date.now() < until) {
      await sleep(600)
      snap = await this.cdp.eval(JS_SNAPSHOT)
      if (usable(snap)) { good = snap; break }
      if (snap && (snap.captcha || snap.is404 || snap.netError)) break
    }
    // ⚠️ 抖音作品页会自己再跳一次（推荐/重定向）：循环里已经看到可用的播放器之后，
    //    再取一次快照可能正好撞在跳转中途、拿到一个 0×0 的壳，于是「明明能播却报错」。
    //    所以以循环里那份好的快照为准。
    const finalSnap = good || await this.snapshot()
    if (!usable(finalSnap)) {
      if (finalSnap && finalSnap.is404) {
        return { awemeId, url, snap: finalSnap, error: '这条作品打不开（抖音返回 404）：可能被删了，或者链接不对' }
      }
      if (finalSnap && finalSnap.captcha) {
        return { awemeId, url, snap: finalSnap, error: '被抖音的人机验证拦住了，换一条作品再试' }
      }
      if (finalSnap && finalSnap.netError) {
        return {
          awemeId, url, snap: finalSnap,
          error: '内嵌浏览器连不上网：系统代理开着但代理没在运行（把 Clash 打开，或到 Windows 设置里关掉系统代理）',
        }
      }
      return {
        awemeId, url, snap: finalSnap,
        error: '没打开播放器：抖音把它重定向到了别的页面（作品可能不存在 / 已设为私密），换个链接试试',
      }
    }
    try { await this.cdp.eval(`(() => { const v = document.querySelector('video'); if (v && v.paused) { v.muted = false; v.play().catch(()=>{}) } return true })()`) } catch {}
    return { awemeId, url, snap: finalSnap, error: '' }
  }

  /**
   * 在页面上下文里发一个 GET 并返回 JSON（v1.33.18，借鉴 dsh-douyin-scroll 的 cdp-fetch）。
   * ⚠️ 抖音的签名 SDK（bdms）只钩 XMLHttpRequest，不钩 fetch：
   *   - 必须在 /video/<id> 这类页面（SDK 已启动）；
   *   - 用 XHR 才自动补 a_bogus；fetch 会拿到 200 软拒 + 空 body。
   * 2026-12-15 实测：视频页里 XHR 读评论接口 200、status_code=0。
   */
  async apiXhr(pathname, { timeoutMs = 20000 } = {}) {
    if (!this.cdp) return { ok: false, error: '浏览器没开' }
    const url = String(pathname || '')
    if (!url) return { ok: false, error: '没有路径' }
    const js = `(async () => {
      return await new Promise((resolve) => {
        try {
          const x = new XMLHttpRequest()
          x.open('GET', ${JSON.stringify(url)}, true)
          x.timeout = ${Number(timeoutMs) || 20000}
          x.onreadystatechange = () => {
            if (x.readyState !== 4) return
            let j = null
            try { j = JSON.parse(x.responseText) } catch {}
            resolve({ status: x.status, body: j, len: (x.responseText || '').length, head: j ? '' : (x.responseText || '').slice(0, 160) })
          }
          x.onerror = () => resolve({ status: 0, body: null, error: 'onerror' })
          x.ontimeout = () => resolve({ status: 0, body: null, error: 'timeout' })
          x.send()
        } catch (e) { resolve({ status: -1, body: null, error: String(e && e.message || e) }) }
      })
    })()`
    try {
      const r = await this.cdp.eval(js, (Number(timeoutMs) || 20000) + 6000)
      if (!r) return { ok: false, error: '页面没返回' }
      if (r.error) return { ok: false, error: r.error }
      if (r.status !== 200) return { ok: false, error: 'HTTP ' + r.status }
      if (!r.body) return { ok: false, error: '空响应（风控软拒 / 没登录 / SDK 没就绪）' }
      if (Number(r.body.status_code) !== 0) return { ok: false, error: '抖音 status_code=' + r.body.status_code }
      return { ok: true, body: r.body }
    } catch (e) { return { ok: false, error: String(e.message || e) } }
  }

  async snapshot() {
    if (!this.cdp) return null
    try {
      const s = await this.cdp.eval(JS_SNAPSHOT)
      if (!s || s.__error) return null
      return s
    } catch { return null }
  }

  async frame(since) {
    this.lastSeen = Date.now()
    if (this.cdp && !this.casting) await this.cast(true)
    const latest = this.frames[this.frames.length - 1] || null
    if (!latest) return { ok: false, seq: since || 0 }
    if (since && latest.seq <= Number(since)) return { ok: true, seq: latest.seq, fresh: false }
    return {
      ok: true, fresh: true, seq: latest.seq, ts: latest.ts,
      dataUrl: 'data:image/jpeg;base64,' + latest.data,
      cast: this.casting,
    }
  }

  async recentFrames(n = 3) {
    return this.frames.slice(-n).map((f) => f.data)
  }

  async play(on) {
    if (!this.cdp) return null
    await this.cdp.eval(`(() => {
      const v = document.querySelector('video')
      if (!v) return false
      if (${on ? 'true' : 'false'}) v.play().catch(()=>{})
      else v.pause()
      return true
    })()`)
    return this.snapshot()
  }

  async seek(sec) {
    if (!this.cdp) return null
    await this.cdp.eval(`(() => {
      const v = document.querySelector('video')
      if (!v) return false
      v.currentTime = Math.max(0, Math.min(v.duration || 1e9, ${Number(sec) || 0}))
      return true
    })()`)
    return this.snapshot()
  }

  /** 发真实键盘事件（抖音信息流靠键盘 ↓ 翻下一条，document 上的 handler 认 isTrusted） */
  async key(name) {
    if (!this.cdp) return
    const MAP = {
      ArrowDown: { code: 'ArrowDown', vk: 40, keyCode: 40 },
      ArrowUp: { code: 'ArrowUp', vk: 38, keyCode: 38 },
      Space: { code: 'Space', vk: 32, keyCode: 32 },
    }
    const k = MAP[name] || MAP.ArrowDown
    const base = { key: name === 'Space' ? ' ' : name, code: k.code, windowsVirtualKeyCode: k.vk, nativeVirtualKeyCode: k.vk }
    await this.cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', ...base })
    await sleep(60)
    await this.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base })
  }

  /** 滚一下（有些信息流不认键盘，只认滚轮/滚动） */
  async wheelNext() {
    if (!this.cdp) return
    const p = await this.cdp.eval(`(() => ({ x: Math.round(innerWidth / 2), y: Math.round(innerHeight / 2) }))()`)
    await this.cdp.send('Input.dispatchMouseEvent', {
      type: 'mouseWheel', x: p.x, y: p.y, deltaX: 0, deltaY: 900, pointerType: 'mouse',
    })
  }

  /**
   * 保证当前有一个能播的作品页。
   * 「扫码登录」和「开始刷」都从这儿进 —— 用户不用先粘链接：
   * 起点依次取 上次打开的作品 → 历史里第一条 → 内置兜底视频；都没有才需要用户给链接。
   */
  async ensureVideo() {
    const s = await this.snapshot()
    if (s && s.video && s.video.rs > 0 && s.video.w > 0) return { ok: true, snap: s, opened: false }
    const seed = String(this.seedId || SEED_VIDEO_ID || '').trim()
    if (!seed) return { ok: false, error: '还没有可用的起点视频，先粘一条作品链接' }
    const r = await this.open(`https://www.douyin.com/video/${seed}`)
    return { ok: !r.error, snap: r.snap, error: r.error || '', opened: true }
  }

  /**
   * 下一条：按作品页右侧的「推荐视频」列表往下走。
   * 为什么不用信息流：`/?recommend=1` 在无头里必弹滑块验证码，`/jingxuan` 是落地页没有播放器；
   * 只有 `/video/<id>` 是干净的 —— 而它右侧本来就有 10 条抖音自己的推荐（实测能直接打开并播放）。
   */
  async nextByRecommend() {
    if (!this.cdp) return { moved: false }
    const before = await this.snapshot()
    const curId = (String(before?.url || '').match(/\/video\/(\d{15,22})/) || [])[1] || ''
    // 推荐列表是异步渲染的：刚跳完新页面时右侧可能还是空的，等一下再取
    let links = null
    for (let i = 0; i < 10; i += 1) {
      links = await this.cdp.eval(JS_RECOMMEND_LINKS)
      if (links && links.list && links.list.length) break
      await sleep(800)
    }
    const list = (links && links.list) || []
    if (!list.length) return { moved: false, error: '这页右侧没找到推荐视频' }
    if (!this.seenIds) this.seenIds = new Set()
    this.seenIds.add(curId)
    // 优先没看过的；都看过了就退而取第一条（列表会滚动更新）
    const next = list.find((x) => x.id !== curId && !this.seenIds.has(x.id)) || list.find((x) => x.id !== curId) || list[0]
    if (!next) return { moved: false, error: '没有可用的下一条' }
    const r = await this.open(`https://www.douyin.com/video/${next.id}`)
    if (r.error) return { moved: false, error: r.error, snap: r.snap }
    this.seenIds.add(next.id)
    return { moved: true, before, after: r.snap, id: next.id }
  }

  async openFeed() {
    await this.ensure()
    // 信息流（精选页）：真实抖音打开后就是这样一条接一条地刷
    const url = 'https://www.douyin.com/jingxuan'
    this.lastUrl = url
    await this.cdp.send('Page.navigate', { url })
    const until = Date.now() + 25000
    let snap = null
    while (Date.now() < until) {
      await sleep(600)
      snap = await this.cdp.eval(JS_SNAPSHOT)
      if (snap && snap.video && snap.video.rs > 0 && snap.video.w > 0) break
      if (snap && (snap.captcha || snap.is404 || snap.netError)) break
    }
    const finalSnap = await this.snapshot()
    const usable = Boolean(finalSnap && finalSnap.video && finalSnap.video.rs > 0 && finalSnap.video.w > 0)
    if (!usable) {
      return {
        url, snap: finalSnap,
        error: finalSnap && finalSnap.captcha
          ? '精选页被人机验证拦住了，先打开一条作品再试'
          : '精选页没跑起来播放器',
      }
    }
    try { await this.cdp.eval(`(() => { const v = document.querySelector('video'); if (v && v.paused) { v.muted = false; v.play().catch(()=>{}) } return true })()`) } catch {}
    return { url, snap: finalSnap, error: '' }
  }

  /**
   * 下一条：先按 ↓（抖音信息流的键），没动静再滚一下。
   * 返回 { moved, before, after }
   */
  async next() {
    if (!this.cdp) return null
    const before = await this.snapshot()
    const key = (s) => (s ? `${s.url}|${s.title}|${s.video?.d || 0}` : '')
    const beforeKey = key(before)

    for (const how of ['key', 'wheel']) {
      if (how === 'key') await this.key('ArrowDown')
      else await this.wheelNext()
      const until = Date.now() + 6000
      while (Date.now() < until) {
        await sleep(400)
        const now = await this.snapshot()
        if (now && now.video && now.video.rs > 0 && key(now) !== beforeKey) {
          // 新视频开始播了
          try { await this.cdp.eval(`(() => { const v = document.querySelector('video'); if (v && v.paused) v.play().catch(()=>{}) ; return true })()`) } catch {}
          return { moved: true, how, before, after: now }
        }
      }
    }
    return { moved: false, before, after: await this.snapshot() }
  }

  async loginQr() {
    // 浏览器没开时先读 profile 里的 cookie 库：已经登着就别白开一次窗口再关（那看着就是闪退）
    if (!this.cdp) {
      const ps = await profileLoginState(this.profile)
      if (ps.loggedIn) return { ok: false, alreadyLoggedIn: true, error: '抖音已经登录了（要换号先点「退登」再扫）' }
    }
    await this.ensure()
    // 已经登录了就不折腾：直接告诉界面「你登着呢」
    const ls = await this.loginState()
    if (ls.loggedIn) return { ok: false, alreadyLoggedIn: true, error: '抖音已经登录了（要换号先点「退登」再扫）' }

    const tryOnce = async () => {
      try {
        const qr = await this.cdp.eval(JS_QR)
        return qr && qr.ok ? qr : null
      } catch { return null }
    }
    // 在当前页找二维码：已经弹着就直接拿；没弹就点顶栏「登录」/评论区。
    // 抖音的登录框挂在 isTrusted 事件上：el.click() 打不开，必须发真实鼠标事件。
    const attempt = async () => {
      let qr = await tryOnce()
      if (qr) return { qr }
      let snap = null
      try { snap = await this.snapshot() } catch {}
      if (snap && snap.captcha) return { captcha: true }
      for (const js of [JS_LOGIN_BTN_PT, JS_COMMENT_BOX_PT]) {
        let pt = null
        try { pt = await this.cdp.eval(js) } catch {}
        if (!pt || typeof pt.x !== 'number') continue
        await this.clickPoint(pt.x, pt.y)
        await sleep(2600)
        qr = await tryOnce()
        if (qr) return { qr }
      }
      // 再等一等：有的机器上二维码是异步渲染的
      await sleep(1500)
      qr = await tryOnce()
      return { qr }
    }

    // 1) 当前页（通常是作品页）：直接试；空白页就别白等一轮了，直接去 /follow
    let startSnap = null
    try { startSnap = await this.snapshot() } catch {}
    const blank = !startSnap || !/^https?:/i.test(String(startSnap.url || ''))
    let r = blank ? { qr: null } : await attempt()
    if (r.qr) return { ok: true, qr: r.qr.qr }

    // 2) 没有作品页 / 被验证码拦了 → 去 `/follow`。
    //    `/follow` 是「登录后即可关注」的落地页，登录框自己会弹出来。
    //    2026-12-14 实测：无头 + 未登录时 `/`、`/jingxuan`、`/video/<id>` 都可能弹验证码，
    //    `/follow` 是干净的 —— 扫码不再依赖作品页，也就不会被「先开一条视频」卡住。
    let before = null
    try { before = await this.snapshot() } catch {}
    const onFollow = /\/follow(?:$|[?#])/.test(String(before?.url || ''))
    if (!onFollow) {
      await this.cdp.send('Page.navigate', { url: 'https://www.douyin.com/follow' })
      // 等登录框 / 二维码渲染（页面跳转中 eval 可能失败，tryOnce 已经吞掉）
      for (let i = 0; i < 12; i += 1) {
        await sleep(1000)
        const q = await tryOnce()
        if (q) return { ok: true, qr: q.qr }
        let s = null
        try { s = await this.snapshot() } catch {}
        if (s && s.captcha) break
      }
      r = await attempt()
      if (r.qr) return { ok: true, qr: r.qr.qr }
    }

    let snap = null
    try { snap = await this.snapshot() } catch {}
    if (snap && snap.captcha) return { ok: false, captcha: true, error: '被抖音的人机验证拦住了：等一分钟再点扫码，或先打开一条作品' }
    return { ok: false, error: '没找到二维码（可能已经登录，或登录框没弹出来）' }
  }

  async clickPoint(x, y) {
    if (!this.cdp) return
    await this.cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', clickCount: 0 })
    await this.cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 })
    await sleep(70)
    await this.cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 })
  }

  async cookies() {
    if (!this.cdp) return []
    try {
      const r = await this.cdp.send('Network.getCookies', { urls: ['https://www.douyin.com', 'https://www.douyin.com/'] })
      return (r && r.cookies) || []
    } catch { return [] }
  }

  async loginState() {
    if (!this.cdp) return { ok: false, loggedIn: false, alive: false }
    const cs = await this.cookies()
    const names = cs.map((c) => c.name)
    // 抖音的登录态标志：sessionid 系列（httpOnly，JS 读不到，但 CDP 能读）
    const loggedIn = names.some((n) => /^sessionid/.test(n))
    return {
      ok: true, alive: true, loggedIn,
      cookieCount: names.length,
      marks: names.filter((n) => /session|sid|uid_tt|passport/.test(n)).slice(0, 8),
    }
  }

  async stop() {
    await this.cast(false)
    if (this.pageId) { try { await httpJson(this.port, 'GET', '/json/close/' + this.pageId) } catch {} }
    if (this.cdp) { this.cdp.close(); this.cdp = null }
    this.pageId = ''
    this.frames = []
    this.frameSeq = 0
    this.casting = false
  }

  /** 彻底关掉浏览器（退出插件 / 长时间没人用） */
  async shutdown() {
    await this.stop()
    try {
      const list = await httpJson(this.port, 'GET', '/json/list')
      for (const t of Array.isArray(list) ? list : []) {
        if (t.type === 'page') { try { await httpJson(this.port, 'GET', '/json/close/' + t.id) } catch {} }
      }
      const ver = await portAlive(this.port)
      if (ver && ver.webSocketDebuggerUrl) {
        const ws = await Cdp.connect(ver.webSocketDebuggerUrl)
        await ws.send('Browser.close').catch(() => {})
        ws.close()
      }
    } catch {}
    // 1.33.19：等调试端口真的消失再返回。以前 Browser.close 一发出就返回，调用方立刻用同一个
    // profile/端口再拉一个窗口；新进程会把命令交给还没退干净的老进程，窗口弹一下就被带走 → 看起来「闪退」。
    for (let i = 0; i < 60; i += 1) {
      await sleep(100)
      if (!(await portAlive(this.port))) break
    }
    this.launched = false
  }
}

export { parseAwemeId }
