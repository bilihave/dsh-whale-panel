/**
 * 宿主侧抖音会话自测（直接跑插件里那份 douyincdp.js，不经过 DSH）
 *   node tools/dy-test.mjs [--headed] [--url=...] [--keep]
 */
import { DouyinCdp } from '../douyincdp.js'

const args = process.argv.slice(2)
const opt = (n, d) => {
  const hit = args.find((a) => a.startsWith('--' + n + '='))
  return hit ? hit.slice(n.length + 3) : d
}
const URL_IN = opt('url', 'https://www.douyin.com/video/7718793669511367971')
const KEEP = args.includes('--keep')
const log = (...a) => console.log(...a)

const dy = new DouyinCdp({ profile: 'D:\\plugins\\.tools\\dy-test-profile', port: 9345 })

try {
  log('[1] ensure …')
  await dy.ensure()
  log('    version =', dy.version, ' casting =', dy.casting)

  log('[2] open', URL_IN)
  const r = await dy.open(URL_IN)
  log('    awemeId =', r.awemeId)
  log('    title   =', r.snap?.title)
  log('    author  =', r.snap?.author)
  log('    video   =', JSON.stringify(r.snap?.video))
  log('    loginModal =', r.snap?.loginModal, ' captcha =', r.snap?.captcha)

  await new Promise((res) => setTimeout(res, 2500))

  log('[3] snapshot 再看一次（进度应该往前走了）')
  const s2 = await dy.snapshot()
  log('    t =', s2?.video?.t, '/', s2?.video?.d, ' paused =', s2?.video?.paused)

  log('[4] frame（screencast）')
  const f1 = await dy.frame(0)
  log('    seq =', f1.seq, ' fresh =', f1.fresh, ' bytes =', f1.dataUrl ? Math.round(f1.dataUrl.length / 1024) + 'KB' : '-')
  await new Promise((res) => setTimeout(res, 1200))
  const f2 = await dy.frame(f1.seq)
  log('    第二次 seq =', f2.seq, ' fresh =', f2.fresh)

  log('[5] loginState')
  log('   ', JSON.stringify(await dy.loginState()))

  log('[6] loginQr')
  const qr = await dy.loginQr()
  log('    ok =', qr.ok, ' 长度 =', qr.qr ? Math.round(qr.qr.length / 1024) + 'KB' : '-', ' err =', qr.error || '')
  if (qr.qr) log('    前缀 =', qr.qr.slice(0, 40))
  const qrOut = opt('qrout', '')
  if (qr.qr && qrOut) {
    const fs = await import('node:fs/promises')
    await fs.writeFile(qrOut, Buffer.from(qr.qr.split(',')[1], 'base64'))
    log('    已存', qrOut)
  }

  log('[7] pause / play 各一次')
  const p = await dy.play(false)
  log('    paused =', p?.video?.paused)
  const q = await dy.play(true)
  log('    paused =', q?.video?.paused)

  if (!KEEP) {
    await dy.shutdown()
    log('[8] 已关闭浏览器')
  } else {
    log('[8] --keep：留着')
  }
  process.exit(0)
} catch (e) {
  console.error('失败:', e?.message || e)
  try { await dy.shutdown() } catch {}
  process.exit(1)
}
