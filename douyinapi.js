/**
 * 抖音「只读」候选接口（v1.33.17）
 *
 * 借鉴 NEWJO123/dsh-douyin-scroll 的刷抖音思路：先拉推荐流 + 热榜的**元数据**
 * （文案 / 作者 / 时长 / 赞评藏转），用纯代码硬筛 + 互动比值排序，挑出值得点开的，
 * 再交给浏览器去「看画面」（画面/进度仍走 douyincdp 的 CDP，不下载视频）。
 *
 * 2026-12-15 实测：带上浏览器里的登录 Cookie + 普通 UA 直接请求
 *   /aweme/v1/web/tab/feed/   （推荐流，3 页）
 *   /aweme/v1/web/hot/search/list/（热榜）
 * 返回 200、status_code=0，**不需要 a_bogus**（评论/通知那些才要）。
 * 只读，不点赞、不评论、不发私信。
 */

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36'

export const DY_COMMON = 'device_platform=webapp&aid=6383&channel=channel_pc_web&pc_client_type=1' +
  '&version_code=190500&version_name=19.5.0&cookie_enabled=true' +
  '&screen_width=1920&screen_height=1080&browser_language=zh-CN' +
  '&browser_platform=Win32&browser_name=Chrome&browser_version=141.0.0.0' +
  '&engine_name=Blink&engine_version=141.0.0.0&os_name=Windows&os_version=10' +
  '&platform=PC&downlink=10&effective_type=4g&round_trip_time=50'

/** 硬筛阈值（纯代码，0 token） */
export const DY_HARD_FILTER = {
  minDurMs: 12000,   // <12s 多数是模板/广告
  minDescLen: 12,    // 文案太短…
  minComments: 3,    // …且评论少 → 两个同时成立才丢
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0 }

/** 递归找所有「有 aweme_id + desc/statistics」的对象（接口形态多变，别死盯顶层键） */
export function walkAwemes(obj, bag = new Map()) {
  if (Array.isArray(obj)) {
    for (const v of obj) walkAwemes(v, bag)
  } else if (obj && typeof obj === 'object') {
    if (obj.aweme_id && (typeof obj.desc === 'string' || obj.statistics)) {
      if (!bag.has(String(obj.aweme_id))) bag.set(String(obj.aweme_id), obj)
    } else {
      for (const v of Object.values(obj)) walkAwemes(v, bag)
    }
  }
  return bag
}

/** 把一条 aweme 裁成「证据包」里的候选（只留需要的字段，不带 cookie / 原始大对象） */
export function toCandidate(a, nowMs = Date.now()) {
  const desc = String(a.desc || '').trim()
  const dur = num(a.duration || (a.video && a.video.duration) || 0)
  const st = a.statistics || {}
  const digg = num(st.digg_count)
  const comment = num(st.comment_count)
  const collect = num(st.collect_count)
  const share = num(st.share_count)
  const ct = num(a.create_time)
  const ageH = ct ? Math.max(0, (nowMs / 1000 - ct) / 3600) : null
  const ratio = digg > 0 ? comment / digg : 0
  // 互动结构：收藏值钱（教程/攻略）、转发想给别人看、评论引发讨论
  let score = digg + comment * 2 + collect * 3 + share * 2
  if (ratio >= 0.02 && ratio <= 0.25) score *= 1.25 // 评论/点赞比落在「有话说」区间
  if (ageH != null && ageH <= 72) score *= 1.15       // 新鲜
  return {
    id: String(a.aweme_id),
    desc: desc.slice(0, 160),
    author: String((a.author && a.author.nickname) || ''),
    durationS: dur ? Math.round(dur / 100) / 10 : null,
    digg, comment, collect, share,
    commentRatio: Number(ratio.toFixed(4)),
    ageH: ageH == null ? null : Math.round(ageH * 10) / 10,
    score: Math.round(score),
    url: 'https://www.douyin.com/video/' + a.aweme_id,
  }
}

/**
 * 采集候选：推荐流 3 页 + 热榜，硬筛 + 排序
 * @param {string} cookie 浏览器里的抖音 Cookie 请求头（只在本函数内用，别打日志）
 */
export async function fetchDouyinCandidates(cookie, { pages = 3, limit = 12, nowMs = Date.now() } = {}) {
  if (!cookie) {
    return { ok: false, error: '还没有登录抖音（没有 Cookie）：先扫码登录，再开始刷', items: [], meta: [], dropped: {}, total: 0 }
  }
  const headers = {
    'user-agent': UA,
    cookie,
    accept: 'application/json, text/plain, */*',
    'accept-language': 'zh-CN,zh;q=0.9',
    referer: 'https://www.douyin.com/',
    origin: 'https://www.douyin.com',
  }
  const get = async (path) => {
    const r = await fetch('https://www.douyin.com' + path, { headers, signal: AbortSignal.timeout(15000) })
    if (!r.ok) throw new Error('HTTP ' + r.status)
    return await r.json()
  }

  const bag = new Map()
  const meta = []
  for (let i = 1; i <= pages; i += 1) {
    try {
      const j = await get(`/aweme/v1/web/tab/feed/?${DY_COMMON}&count=20&refresh_index=${i}`)
      const before = bag.size
      walkAwemes(j, bag)
      meta.push({ src: `feed#${i}`, new: bag.size - before, status: j && j.status_code })
    } catch (e) {
      meta.push({ src: `feed#${i}`, new: 0, error: String((e && e.message) || e) })
    }
    await sleep(1200)
  }
  try {
    const j = await get(`/aweme/v1/web/hot/search/list/?${DY_COMMON}&detail_list=1`)
    const before = bag.size
    walkAwemes(j, bag)
    meta.push({ src: 'hot-search', new: bag.size - before, status: j && j.status_code })
  } catch (e) {
    meta.push({ src: 'hot-search', new: 0, error: String((e && e.message) || e) })
  }

  const dropped = { no_desc: 0, too_short_video: 0, short_and_quiet: 0 }
  const rows = []
  for (const a of bag.values()) {
    const desc = String(a.desc || '').trim()
    if (!desc) { dropped.no_desc += 1; continue }
    const dur = num(a.duration || (a.video && a.video.duration) || 0)
    if (dur && dur < DY_HARD_FILTER.minDurMs) { dropped.too_short_video += 1; continue }
    const c = num((a.statistics && a.statistics.comment_count))
    if (desc.length < DY_HARD_FILTER.minDescLen && c < DY_HARD_FILTER.minComments) {
      dropped.short_and_quiet += 1
      continue
    }
    rows.push(toCandidate(a, nowMs))
  }
  rows.sort((x, y) => y.score - x.score)
  return {
    ok: true,
    items: rows.slice(0, Math.max(1, limit)),
    meta,
    dropped,
    total: rows.length,
  }
}
