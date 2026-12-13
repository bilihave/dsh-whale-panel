#!/usr/bin/env node
/**
 * 把 render-probe 导出的静态 HTML 拍成 PNG（无头 Edge）。
 *   node tools/panel-shot.cjs --html=D:\x.html --out=D:\x.png [--w=520] [--h=1200]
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
const HTML = opt('html', '')
const OUT = opt('out', '')
const W = Number(opt('w', '520'))
const H = Number(opt('h', '1200'))
const PORT = Number(opt('port', '9337'))

if (!HTML || !OUT) {
  console.error('用法：node tools/panel-shot.cjs --html=... --out=...')
  process.exit(1)
}

;(async () => {
  const { version } = await launch({ port: PORT, profile: 'D:\\plugins\\.tools\\shot-profile', headed: false })
  console.log('[1] Edge', version)
  const page = await newPage(PORT, 'about:blank')
  const cdp = await Cdp.connect(page.webSocketDebuggerUrl)
  await cdp.send('Page.enable')
  await cdp.send('Runtime.enable')
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 2, mobile: false })
  const url = 'file:///' + path.resolve(HTML).replace(/\\/g, '/')
  await cdp.send('Page.navigate', { url })
  await sleep(1200)
  const h = await cdp.eval('Math.min(document.documentElement.scrollHeight, 4000)')
  const realH = Math.min(Number(h) || H, 4000)
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: W, height: realH, deviceScaleFactor: 2, mobile: false })
  await sleep(400)
  // `--clip=x,y,w,h --scale=4`：只截一小块并放大，用来核对小控件（标题栏那种）
  const clipArg = opt('clip', '')
  let shotParams = { format: 'png', captureBeyondViewport: true }
  if (clipArg) {
    const [cx, cy, cw, ch] = clipArg.split(',').map(Number)
    shotParams = {
      format: 'png',
      clip: { x: cx, y: cy, width: cw, height: ch, scale: Number(opt('scale', '4')) },
    }
  }
  const s = await cdp.send('Page.captureScreenshot', shotParams)
  fs.mkdirSync(path.dirname(path.resolve(OUT)), { recursive: true })
  fs.writeFileSync(OUT, Buffer.from(s.data, 'base64'))
  console.log('[2]', OUT, (fs.statSync(OUT).size / 1024).toFixed(1) + ' KB', `(${W}x${realH} @2x)`)
  await cdp.send('Page.close').catch(() => {})
  process.exit(0)
})().catch((e) => {
  console.error('失败:', e.message)
  process.exit(1)
})
