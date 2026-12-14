/** 探针：/jingxuan 落地页里有没有直接的 /video/ 链接能当入口？ */
import { DouyinCdp } from '../douyincdp.js'
const dy = new DouyinCdp({ profile: 'D:\\plugins\\.tools\\dy-seed-profile', port: 9348 })
const log = (...a) => console.log(...a)
try {
  await dy.ensure()
  await dy.cdp.send('Page.navigate', { url: 'https://www.douyin.com/jingxuan' })
  await new Promise((r) => setTimeout(r, 5000))
  const res = await dy.cdp.eval(`(() => {
    const out = []
    const seen = new Set()
    for (const a of document.querySelectorAll('a[href*="/video/"]')) {
      const m = /\\/video\\/(\\d{15,22})/.exec(a.getAttribute('href') || '')
      if (!m || seen.has(m[1])) continue
      seen.add(m[1])
      out.push(m[1])
    }
    return { n: out.length, ids: out.slice(0, 6) }
  })()`)
  log('精选页 /video/ 链接：', JSON.stringify(res))
  await dy.shutdown()
  process.exit(0)
} catch (e) {
  console.error('失败:', e?.message || e)
  try { await dy.shutdown() } catch {}
  process.exit(1)
}
