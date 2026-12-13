#!/usr/bin/env node
/**
 * 抖音登录：无头 Edge 打开抖音 → 截登录二维码 → 轮询 cookie 等扫码成功。
 * 登录态存在 --user-data-dir 里，之后所有 CDP 任务都不用再扫。
 *
 * 用法：
 *   node tools/cdp-login.cjs                       # 默认 profile，扫完自动退出
 *   node tools/cdp-login.cjs --shotDir=D:\plugins\.tools\qr --timeout=240
 */
'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { sleep, launch, newPage, Cdp } = require('./cdp-lib.cjs')

const args = process.argv.slice(2)
const opt = (n, d) => {
  const h = args.find((a) => a.startsWith('--' + n + '='))
  return h ? h.slice(n.length + 3) : d
}
const PORT = Number(opt('port', '9333'))
const PROFILE = opt('profile', 'D:\\plugins\\.tools\\cdp-profile')
const SHOT_DIR = opt('shotDir', 'D:\\plugins\\.tools\\qr')
const TIMEOUT = Number(opt('timeout', '300')) * 1000
const HOME = opt('url', 'https://www.douyin.com/')

const log = (...a) => console.log(...a)

const QR_FIND = `(() => {
  const out = []
  const txt = (el) => { let p = el; for (let i = 0; i < 4 && p; i++, p = p.parentElement) { const t = (p.innerText || ''); if (t.includes('扫码登录') || t.includes('扫一扫')) return true } return false }
  for (const el of document.querySelectorAll('img, canvas')) {
    const r = el.getBoundingClientRect()
    if (r.width < 140 || r.width > 460) continue
    if (Math.abs(r.width - r.height) > 16) continue
    if (r.top < 0 || r.left < 0) continue
    const src = el.tagName === 'IMG' ? String(el.currentSrc || el.src || '') : 'canvas'
    let score = 0
    if (txt(el)) score += 10
    if (src.startsWith('data:image')) score += 6
    if (el.tagName === 'CANVAS') score += 4
    if (src.includes('qrcode') || src.includes('qr')) score += 5
    out.push({ tag: el.tagName, score, src: src.slice(0, 50), r: [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)] })
  }
  out.sort((a, b) => b.score - a.score || b.r[2] - a.r[2])
  return { found: out.length, best: out[0] || null, all: out.slice(0, 5) }
})()`

const LOGIN_STATE = `(() => {
  const body = (document.body && document.body.innerText) || ''
  const hasLoginModal = /扫码登录|验证码登录|密码登录|登录后免费/.test(body)
  const avatar = document.querySelector('[data-e2e="live-avatar"], img[class*="avatar"]')
  const notLogin = /登录/.test(body) && !hasLoginModal
  return { hasLoginModal, avatar: !!avatar, bodyLen: body.length, head: body.replace(/\\s+/g, ' ').slice(0, 120) }
})()`

async function cookies(cdp) {
  try {
    const r = await cdp.send('Network.getCookies', { urls: ['https://www.douyin.com', 'https://www.douyin.com/'] })
    return (r.cookies || []).map((c) => c.name)
  } catch {
    return []
  }
}

async function main() {
  fs.mkdirSync(SHOT_DIR, { recursive: true })
  const { version, reused } = await launch({ port: PORT, profile: PROFILE, headed: false })
  log(`[1] Edge ${version} port=${PORT}${reused ? '（复用已开实例）' : ''}`)

  const page = await newPage(PORT, HOME)
  const cdp = await Cdp.connect(page.webSocketDebuggerUrl)
  await cdp.send('Page.enable')
  await cdp.send('Runtime.enable')
  await cdp.send('Network.enable')
  cdp.on('Page.javascriptDialogOpening', () => cdp.send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {}))

  log('[2] 打开', HOME)
  await cdp.send('Page.navigate', { url: HOME })
  await sleep(6000)

  // 没有登录弹窗就点一下「登录」
  let qr = await cdp.eval(QR_FIND)
  if (!qr || !qr.best) {
    log('[3] 未发现二维码，尝试点登录按钮')
    await cdp.eval(`(() => {
      const hit = [...document.querySelectorAll('button,div,span,a')]
        .find(el => (el.innerText || '').trim() === '登录' && el.getBoundingClientRect().width > 0)
      if (hit) { hit.click(); return true }
      return false
    })()`)
    await sleep(3000)
    qr = await cdp.eval(QR_FIND)
  }

  let shotIdx = 0
  let shotPath = ''
  let loggedIn = false
  const t0 = Date.now()
  let lastShot = 0
  let okCookies = []

  while (Date.now() - t0 < TIMEOUT) {
    const cs = await cookies(cdp)
    const hasSession = cs.some((n) => /^(sessionid|sessionid_ss|sid_guard|uid_tt)$/.test(n))
    if (hasSession) {
      okCookies = cs.filter((n) => /session|sid|uid/.test(n))
      loggedIn = true
      break
    }

    if (Date.now() - lastShot > 40000) {
      lastShot = Date.now()
      const q = await cdp.eval(QR_FIND)
      if (q && q.best) {
        shotIdx++
        shotPath = path.join(SHOT_DIR, `qr-${shotIdx}.png`)
        try {
          const s = await cdp.send('Page.captureScreenshot', {
            format: 'png',
            clip: { x: q.best.r[0], y: q.best.r[1], width: q.best.r[2], height: q.best.r[3], scale: 4 },
          })
          fs.writeFileSync(shotPath, Buffer.from(s.data, 'base64'))
          log(`[QR] #${shotIdx} ${shotPath} ${q.best.r.join('x')} src=${q.best.src}`)
        } catch (e) {
          log('[QR] 截图失败', e.message)
          shotPath = ''
        }
      } else {
        log('[QR] 当前页面没找到二维码', JSON.stringify(q))
      }
    }
    await sleep(2000)
  }

  if (loggedIn) {
    const st = await cdp.eval(LOGIN_STATE)
    log('[OK] 登录成功，cookie:', okCookies.join(','))
    log('[OK] 页面状态:', JSON.stringify(st))
    const s = await cdp.send('Page.captureScreenshot', { format: 'png' })
    const after = path.join(SHOT_DIR, 'after-login.png')
    fs.writeFileSync(after, Buffer.from(s.data, 'base64'))
    log('[OK] 登录后截图', after)
  } else {
    log('[FAIL] 超时未登录')
  }
  cdp.close()
  process.exit(loggedIn ? 0 : 2)
}

main().catch((e) => {
  console.error('失败:', e.message)
  process.exit(1)
})
