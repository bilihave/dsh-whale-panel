/**
 * 抖音信息流探针：能不能自己一条接一条地刷？
 *   node tools/dy-feed-probe.mjs
 *
 * 测三件事：① /jingxuan 精选页有没有播放器；② 看完一条能不能自动下一条（列表里自动播）；
 * ③ 手动按 ↓ / 滚轮 能不能翻到下一个。
 * 用独立端口 + 独立 profile，绝不碰真实插件的 9344 会话。
 */
import { DouyinCdp } from '../douyincdp.js'

const dy = new DouyinCdp({
  profile: process.env.DY_PROBE_PROFILE || 'D:\\plugins\\.tools\\dy-feed-profile',
  port: Number(process.env.DY_PROBE_PORT || '9346'),
})
const log = (...a) => console.log(...a)
const brief = (s) => (s ? {
  title: String(s.title || '').slice(0, 30), author: s.author,
  url: String(s.url || '').slice(0, 60), v: s.video,
} : null)

try {
  // 先把几个候选信息流地址都试一遍，看哪个真能出播放器
  const CANDIDATES = [
    'https://www.douyin.com/?recommend=1',
    'https://www.douyin.com/jingxuan',
    'https://www.douyin.com/discover',
  ]
  await dy.ensure()
  for (const url of CANDIDATES) {
    await dy.cdp.send('Page.navigate', { url })
    await new Promise((res) => setTimeout(res, 6000))
    const s = await dy.snapshot()
    log(`[cand] ${url}`)
    log('    snap =', JSON.stringify(brief(s)), ' captcha =', s && s.captcha)
  }

  log('[1] 打开精选信息流…')
  const r = await dy.openFeed()
  log('    error =', r.error || '（无）')
  log('    snap =', JSON.stringify(brief(r.snap)))

  log('[2] 等 4 秒，看是不是在自动播')
  await new Promise((res) => setTimeout(res, 4000))
  log('    ', JSON.stringify(brief(await dy.snapshot())))

  log('[3] 试 ↓ 翻下一条')
  const n = await dy.next()
  log('    moved =', n && n.moved, ' how =', n && n.how)
  log('    before =', JSON.stringify(brief(n && n.before)))
  log('    after  =', JSON.stringify(brief(n && n.after)))

  log('[4] 再等 3 秒确认新视频在播')
  await new Promise((res) => setTimeout(res, 3000))
  log('    ', JSON.stringify(brief(await dy.snapshot())))

  await dy.shutdown()
  process.exit(0)
} catch (e) {
  console.error('失败:', e?.message || e)
  try { await dy.shutdown() } catch {}
  process.exit(1)
}
