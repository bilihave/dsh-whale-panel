#!/usr/bin/env node
/**
 * 抖音只读组件的独立探针：不依赖插件宿主、不登录、不发任何写操作。
 *
 * 用法：
 *   node tools/douyin-probe.cjs "7.94 复制打开抖音，看看【xxx】 https://v.douyin.com/xxxx/"
 *   node tools/douyin-probe.cjs https://www.douyin.com/video/7450000000000000000
 *   node tools/douyin-probe.cjs 7450000000000000000
 *
 * 注意：包是 "type": "module"，douyin.js 是 ESM，所以这里用动态 import()。
 */
const path = require('path')
const { pathToFileURL } = require('url')

const input = process.argv.slice(2).join(' ').trim()
if (!input) {
  console.log('用法：node tools/douyin-probe.cjs <分享文本 | 链接 | 视频ID>')
  process.exit(1)
}

;(async () => {
  const mod = await import(pathToFileURL(path.join(__dirname, '..', 'douyin.js')).href)
  const { fetchDouyinVideo, parseAwemeId } = mod

  // 解析自测：先把 ID 抠出来看看，再交给抓取
  console.log('输入：' + input.slice(0, 120))
  console.log('先解析出的 ID：' + (parseAwemeId(input) || '（没有，等走短链）'))

  const t = Date.now()
  const r = await fetchDouyinVideo(input)
  console.log('耗时：' + ((Date.now() - t) / 1000).toFixed(1) + 's')
  if (!r.ok) {
    console.log('✗ 失败：' + r.error)
    if (r.debug) console.log('  调试：' + JSON.stringify(r.debug).slice(0, 400))
    process.exit(2)
  }
  console.log('✓ 解析成功（来源：' + r.source + '）')
  const v = r.video
  console.log('  标题：' + v.title)
  console.log('  作者：' + v.author + (v.authorId ? '  (' + v.authorId + ')' : ''))
  console.log('  时长：' + v.duration + ' 秒   点赞 ' + v.digg + '   评论 ' + v.commentCount + '   分享 ' + v.shareCount)
  console.log('  话题：' + (v.tags.join(' / ') || '（无）'))
  console.log('  封面：' + (v.cover ? v.cover.slice(0, 80) + '…' : '（无）'))
  console.log('  链接：' + v.url)
})().catch((e) => {
  console.log('✗ 抛异常：' + (e?.message || e))
  process.exit(3)
})
