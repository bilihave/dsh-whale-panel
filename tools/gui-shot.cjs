#!/usr/bin/env node
/**
 * 给真实 GUI 拍两张图：面板收起→点开→切到抖音。
 *   node tools/gui-shot.cjs --url=http://127.0.0.1:53389 --out=D:\plugins\.tools\gui
 */
'use strict'
const fs = require('node:fs')
const path = require('node:path')
const { launch, newPage, Cdp, sleep } = require('./cdp-lib.cjs')

const args = process.argv.slice(2)
const opt = (n, d) => {
  const hit = args.find((a) => a.startsWith('--' + n + '='))
  return hit ? hit.slice(n.length + 3) : d
}
const PORT = Number(opt('port', '9336'))
const URL_IN = opt('url', 'http://127.0.0.1:53389')
const OUT = opt('out', 'D:\\plugins\\.tools\\gui')
const PROFILE = opt('profile', 'D:\\plugins\\.tools\\gui-profile')

const log = (...a) => console.log(...a)

const PT_OF_TEXT = (text) => `(() => {
  const els = [...document.querySelectorAll('button,div,span,a')]
    .filter(el => (el.innerText || '').trim() === ${JSON.stringify(text)} && el.getBoundingClientRect().width > 0)
  if (!els.length) return null
  const r = els[0].getBoundingClientRect()
  return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), n: els.length }
})()`

const PT_OF_FAB = `(() => {
  const els = [...document.querySelectorAll('button')].filter(b => (b.innerText || '').trim() === '鲸')
  if (!els.length) return null
  const r = els[0].getBoundingClientRect()
  return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }
})()`

async function clickAt(cdp, pt) {
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pt.x, y: pt.y, button: 'none', clickCount: 0 })
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pt.x, y: pt.y, button: 'left', clickCount: 1 })
  await sleep(60)
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pt.x, y: pt.y, button: 'left', clickCount: 1 })
}

async function shot(cdp, name) {
  const s = await cdp.send('Page.captureScreenshot', { format: 'png' })
  const file = path.join(OUT, name)
  fs.writeFileSync(file, Buffer.from(s.data, 'base64'))
  log('   截图', file, (fs.statSync(file).size / 1024).toFixed(1) + ' KB')
  return file
}

;(async () => {
  fs.mkdirSync(OUT, { recursive: true })
  const { version } = await launch({ port: PORT, profile: PROFILE, headed: false, windowSize: '1440,900' })
  log('[1] Edge', version, 'port', PORT)

  const page = await newPage(PORT, URL_IN)
  const cdp = await Cdp.connect(page.webSocketDebuggerUrl)
  await cdp.send('Page.enable')
  await cdp.send('Runtime.enable')
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })

  log('[2] 打开', URL_IN)
  await cdp.send('Page.navigate', { url: URL_IN })
  await sleep(9000)

  const info = await cdp.eval(`({ href: location.href, title: document.title, body: ((document.body && document.body.innerText) || '').replace(/\\s+/g,' ').slice(0, 160), hasFab: [...document.querySelectorAll('button')].some(b => (b.innerText||'').trim() === '鲸') })`)
  log('[3] 页面：', JSON.stringify(info))
  if (!info || !info.hasFab) {
    log('    没找到「鲸」小图标，先截一张看看到底是什么')
    await shot(cdp, '00-raw.png')
    await cdp.send('Page.close').catch(() => {})
    process.exit(2)
  }

  const fab = await cdp.eval(PT_OF_FAB)
  log('[4] 点开面板', JSON.stringify(fab))
  await clickAt(cdp, fab)
  await sleep(2500)
  await shot(cdp, '01-bili.png')

  const dy = await cdp.eval(PT_OF_TEXT('抖音'))
  log('[5] 找抖音切换键', JSON.stringify(dy))
  if (dy) {
    await clickAt(cdp, dy)
    await sleep(2000)
    await shot(cdp, '02-douyin.png')
  }

  await cdp.send('Page.close').catch(() => {})
  log('[6] 完成')
  process.exit(0)
})().catch((e) => {
  console.error('失败:', e.message)
  process.exit(1)
})
