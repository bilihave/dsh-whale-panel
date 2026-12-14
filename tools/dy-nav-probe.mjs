/** 探针：从作品页里真点一下左侧导航「推荐」，能不能进信息流而不弹验证码？ */
import { DouyinCdp } from '../douyincdp.js'
const dy = new DouyinCdp({ profile: 'D:\\plugins\\.tools\\dy-nav-profile', port: 9349 })
const log = (...a) => console.log(...a)
try {
  await dy.ensure()
  const r = await dy.open('https://www.douyin.com/video/7718793669511367971')
  log('[1] 作品页 ok =', !r.error)

  const pt = await dy.cdp.eval(`(() => {
    const els = [...document.querySelectorAll('a,div,span,li')].filter((el) => {
      if ((el.innerText || '').trim() !== '推荐') return false
      const b = el.getBoundingClientRect()
      return b.width > 0 && b.height > 0 && b.left < 200 // 左侧导航
    })
    if (!els.length) return null
    const b = els[0].getBoundingClientRect()
    return { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) }
  })()`)
  log('[2] 推荐按钮位置：', JSON.stringify(pt))
  if (pt) {
    await dy.clickPoint(pt.x, pt.y)
    await new Promise((res) => setTimeout(res, 8000))
    const s = await dy.snapshot()
    log('[3] 点完：', JSON.stringify({ url: s?.url, title: String(s?.title || '').slice(0, 30), captcha: s?.captcha, video: s?.video }))
  }
  await dy.shutdown()
  process.exit(0)
} catch (e) {
  console.error('失败:', e?.message || e)
  try { await dy.shutdown() } catch {}
  process.exit(1)
}
