/**
 * 抖音登录框排查：让会话自己点「登录」，再把 DOM 里能当二维码的东西全列出来。
 *   node tools/dy-debug.mjs
 */
import fs from 'node:fs/promises'
import { DouyinCdp } from '../douyincdp.js'

const dy = new DouyinCdp({ profile: 'D:\\plugins\\.tools\\dy-test-profile', port: 9345 })
const log = (...a) => console.log(...a)

const DUMP = `(() => {
  const body = (document.body && document.body.innerText) || ''
  const items = []
  for (const el of document.querySelectorAll('img, canvas')) {
    const r = el.getBoundingClientRect()
    if (r.width < 40) continue
    items.push({
      tag: el.tagName, w: Math.round(r.width), h: Math.round(r.height),
      x: Math.round(r.x), y: Math.round(r.y),
      src: String(el.currentSrc || el.src || '').slice(0, 44),
      cls: String(el.className || '').slice(0, 40),
    })
  }
  const logins = [...document.querySelectorAll('*')]
    .filter((el) => (el.innerText || '').trim() === '登录' && el.getBoundingClientRect().width > 0)
    .map((el) => ({ tag: el.tagName, cls: String(el.className || '').slice(0, 44), w: Math.round(el.getBoundingClientRect().width) }))
  return {
    url: location.href, title: document.title,
    bodyLen: body.length, text: body.replace(/\\s+/g, ' ').slice(0, 260),
    loginBtns: logins.slice(0, 6),
    items: items.slice(0, 18),
  }
})()`

try {
  await dy.ensure()
  await dy.open('https://www.douyin.com/video/7718793669511367971')
  log('[1] 打开完成')

  let d = await dy.cdp.eval(DUMP)
  log('[2] 点登录前：body=', d.bodyLen, ' loginBtns=', JSON.stringify(d.loginBtns))
  log('    items=', JSON.stringify(d.items.slice(0, 8)))

  const clicked = await dy.cdp.eval(`(() => {
    const els = [...document.querySelectorAll('*')].filter(el => (el.innerText || '').trim() === '登录' && el.getBoundingClientRect().width > 0)
    for (const el of els) {
      const r = el.getBoundingClientRect()
      // 右上角那颗按钮优先
      if (r.top < 120 && r.left > window.innerWidth * 0.6) { el.click(); return { ok: true, how: 'topright', x: Math.round(r.x), y: Math.round(r.y) } }
    }
    if (els[0]) { els[0].click(); return { ok: true, how: 'first' } }
    return { ok: false }
  })()`)
  log('[3] 点击结果：', JSON.stringify(clicked))

  await new Promise((r) => setTimeout(r, 3500))
  d = await dy.cdp.eval(DUMP)
  log('[4] 点登录后：bodyLen=', d.bodyLen)
  log('    text=', d.text)
  log('    items=', JSON.stringify(d.items, null, 1).slice(0, 1800))

  const shot = await dy.cdp.send('Page.captureScreenshot', { format: 'png' })
  await fs.writeFile('D:\\plugins\\.tools\\dy-login.png', Buffer.from(shot.data, 'base64'))
  log('[5] 截图 D:\\plugins\\.tools\\dy-login.png')

  await dy.shutdown()
  process.exit(0)
} catch (e) {
  console.error('失败:', e?.message || e)
  try { await dy.shutdown() } catch {}
  process.exit(1)
}
