/**
 * 探针：作品页右侧的「推荐视频」列表长什么样？能不能点进去当下一条？
 *   node tools/dy-next-probe.mjs
 */
import { DouyinCdp } from '../douyincdp.js'

const dy = new DouyinCdp({
  profile: process.env.DY_PROBE_PROFILE || 'D:\\plugins\\.tools\\dy-next-profile',
  port: Number(process.env.DY_PROBE_PORT || '9347'),
})
const log = (...a) => console.log(...a)

const dumpLinks = `(() => {
  const seen = new Set()
  const out = []
  for (const a of document.querySelectorAll('a[href*="/video/"]')) {
    const m = /\\/video\\/(\\d{15,22})/.exec(a.getAttribute('href') || '')
    if (!m || seen.has(m[1])) continue
    const r = a.getBoundingClientRect()
    if (r.width < 40 || r.height < 40) continue
    const box = a.closest('li, div')
    const t = ((box && box.innerText) || a.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 60)
    seen.add(m[1])
    out.push({ id: m[1], w: Math.round(r.width), h: Math.round(r.height), y: Math.round(r.y), t })
  }
  return { count: out.length, list: out.slice(0, 12) }
})()`

try {
  await dy.ensure()
  log('[1] 打开一个作品页')
  const r = await dy.open('https://www.douyin.com/video/7718793669511367971')
  log('    ok =', !r.error, ' title =', String(r.snap?.title || '').slice(0, 26))

  await new Promise((res) => setTimeout(res, 3000))
  const links = await dy.cdp.eval(dumpLinks)
  log('[2] 页面里的 /video/ 链接：', links.count)
  for (const x of links.list) log(`    ${x.id}  ${x.w}x${x.h}@${x.y}  ${x.t}`)

  const nextId = links.list.find((x) => x.id !== '7718793669511367971')?.id
  if (!nextId) {
    log('[3] 没有可用的下一个链接')
  } else {
    log('[3] 直接打开下一个：', nextId)
    const r2 = await dy.open(`https://www.douyin.com/video/${nextId}`)
    log('    ok =', !r2.error, ' title =', String(r2.snap?.title || '').slice(0, 26), ' err =', r2.error || '')
    await new Promise((res) => setTimeout(res, 2000))
    const s2 = await dy.snapshot()
    log('    播放中：', JSON.stringify(s2?.video))
  }

  await dy.shutdown()
  process.exit(0)
} catch (e) {
  console.error('失败:', e?.message || e)
  try { await dy.shutdown() } catch {}
  process.exit(1)
}
