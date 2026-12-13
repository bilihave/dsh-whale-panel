#!/usr/bin/env node
/**
 * 通用 CDP 快照：连到已在跑的 Edge 调试端口，对当前页截图 + 打印正文/元素线索。
 *   node tools/cdp-snap.cjs --out=D:\x.png [--eval="js表达式"] [--urlMatch=douyin]
 */
'use strict'
const fs = require('node:fs')
const path = require('node:path')
const { Cdp, httpJson } = require('./cdp-lib.cjs')

const args = process.argv.slice(2)
const opt = (n, d) => {
  const h = args.find((a) => a.startsWith('--' + n + '='))
  return h ? h.slice(n.length + 3) : d
}
const PORT = Number(opt('port', '9333'))
const OUT = opt('out', 'D:\\plugins\\.tools\\cdp-snap.png')
const EXPR = opt('eval', '')
const MATCH = opt('urlMatch', '')

;(async () => {
  const l = await httpJson(PORT, 'GET', '/json/list')
  const pages = (l.json || []).filter((x) => x.type === 'page')
  console.log(
    'pages:',
    pages.map((p) => p.url.slice(0, 90)).join(' | '),
  )
  const target = (MATCH && pages.find((p) => p.url.includes(MATCH))) || pages[0]
  if (!target) throw new Error('no page target')
  const cdp = await Cdp.connect(target.webSocketDebuggerUrl)
  await cdp.send('Page.enable')
  await cdp.send('Runtime.enable')

  const info = await cdp.eval(`(() => ({
    href: location.href,
    title: document.title,
    bodyLen: (document.body && document.body.innerText || '').length,
    text: ((document.body && document.body.innerText) || '').replace(/\\s+/g, ' ').slice(0, 700),
    imgs: [...document.querySelectorAll('img,canvas')].slice(0, 12).map(el => {
      const r = el.getBoundingClientRect()
      return { tag: el.tagName, w: Math.round(r.width), h: Math.round(r.height), x: Math.round(r.x), y: Math.round(r.y), src: String(el.currentSrc || el.src || '').slice(0, 40) }
    }),
  }))()`)
  console.log('info:', JSON.stringify(info, null, 1).slice(0, 2200))

  if (EXPR) {
    const v = await cdp.eval(EXPR)
    console.log('eval:', JSON.stringify(v, null, 1).slice(0, 2000))
  }

  const s = await cdp.send('Page.captureScreenshot', { format: 'png' })
  const buf = Buffer.from(s.data, 'base64')
  fs.mkdirSync(path.dirname(OUT), { recursive: true })
  fs.writeFileSync(OUT, buf)
  console.log('shot:', OUT, (buf.length / 1024).toFixed(1) + ' KB')
  cdp.close()
  process.exit(0)
})().catch((e) => {
  console.error('失败:', e.message)
  process.exit(1)
})
