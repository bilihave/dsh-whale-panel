/**
 * 「本地素材 → 评论草稿」组件（抖音用，也可给其它平台用）
 *
 * 为什么不直连抖音：实测三条只读入口全被 Argus 拦（分享页只返回混淆 JS、
 * 老接口返回 0 字节、web detail 403 Uifid Not Found）。所以改成
 * **你给它看视频的画面，它只负责写评论** —— 不碰任何平台接口，零风控。
 *
 * 三条硬规则（对应 主人 的要求）：
 *   1. 不刷评论区：只写一条，不读、不模仿别人的评论；
 *   2. 广告/带货一律不出评论：标题或画面描述命中广告词就拒绝，并说明命中了什么；
 *   3. 输出只有评论正文，不含 @、链接、话题标签、自我暴露。
 */

/** 广告/带货/引流识别闸：命中就整条拒绝，宁可不写也不替人打广告 */
const AD_PATTERNS = [
  ['带货引流', /小黄车|购物车|橱窗|下单|链接在|评论区链接|点击链接|复制口令|口令|优惠券|领券|秒杀|限时|仅需|到手价|特价|团购|拼单/],
  ['招商加盟', /招商|加盟|代理|分销|带货合作|商务合作|找我合作|v我|加v|加微|私信我/],
  ['诱导互动', /点关注|双击|求点赞|转发抽奖|抽奖|福利|免费领|领取|关注我/],
  ['直播间', /直播间|正在直播|进入直播|开播|上架/],
]

function detectAd({ title = '', vision = '' } = {}) {
  const text = `${title} ${vision}`
  for (const [field, re] of AD_PATTERNS) {
    const m = re.exec(text)
    if (m) return { blocked: true, field, hit: m[0] }
  }
  return { blocked: false }
}

/** 组装给模型的消息：图片 + 极简上下文，明确「只写一条、没有评论区可参考」 */
function buildClipMessages({ title = '', vision = '', hint = '', images = [] }) {
  const lines = [
    '这是一条短视频的几个关键画面（截图）。',
    title ? `标题：${title}` : '',
    hint ? `我补充的：${hint}` : '',
    vision ? `画面文字描述（另一次识别的结果，可参考）：${vision}` : '',
    '',
    '任务：看完画面之后，替这个账号写**一条**评论。',
    '注意：如果「我补充的」里附了热评，它们只用来帮你理解视频/观众关注点——不要照抄，也不要模仿任何人的说法，就写你自己看完的第一反应。',
    '如果画面里明显是广告、带货、招商或诱导关注，就只输出一行：AD_SKIP',
  ].filter((x) => x !== '').join('\n')

  const content = [{ type: 'text', text: lines }]
  for (const img of images) {
    // img = { mime, dataUrl }
    content.push({ type: 'image', image: img.dataUrl })
  }
  return [{ role: 'user', content }]
}

/** 从模型输出里判广告跳过 & 清洗正文 */
function postProcess(raw) {
  const t = String(raw || '').trim()
  if (/^AD_SKIP/i.test(t)) return { skipped: true, text: '' }
  const text = t.replace(/^["“'']|["”'']$/g, '').replace(/\s+/g, ' ').trim()
  return { skipped: false, text: text.slice(0, 90) }
}

export { AD_PATTERNS, detectAd, buildClipMessages, postProcess }
