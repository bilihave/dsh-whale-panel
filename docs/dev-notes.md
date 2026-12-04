# 开发笔记（踩过的坑）

> 从 README 搬出来的：对改代码的人有用，对只想装插件的人是噪音。
> 每条都是真踩出来的，不是抄的清单。

## 宿主 / 插件机制

1. **`shell.overlay` 是点击穿透的**，卡片必须显式 `pointerEvents: 'auto'`，否则按钮点不动。
2. 宿主 0.2.x 的兼容闸门按 peer 范围比对；本地包走 `link:`，改完代码要
   `set_plugin enabled:false` → `true`（或 `remove_bundle` + `install_bundle`）才会加载新的 Host 模块。
3. `remove_bundle` 偶尔返回 `not-removable`（`changed:false`），但实际已经移除了 ——
   以 `list_bundles` 里还在不在为准。
4. **Windows 上 PowerShell 5.1 发中文 JSON 会把字符变成 `????`**，测接口一律用 node 的 `fetch`。
5. 用 `--app` 起的独立浏览器窗口在 Windows 上没有原生圆角/阴影，和这套玻璃拟态不搭，已放弃该方案。

## 前端

6. 配色只用一个色相（蓝）+ 中性 + 一个琥珀警示，避免杂色。
7. **槽位占位 `active: false` = 组件渲染抛错了**。用 Node 桩（模拟 `h` / hooks）直接跑组件、
   遍历元素树定位，比反复重载插件快一个数量级 —— 见 `tools/render-probe.cjs`。
8. **返回元素的辅助函数不能再用 `h()` 包**：`h(SomeComponent, props)` 是组件引用，
   `h(numField(...))` 是把「元素」当标签类型丢给 React，直接白屏。grep
   `h\(\s*[a-z][A-Za-z0-9_]*\(` 能一次扫出这一整类写法。
9. 受控输入别用「onChange → 存盘 → 把服务端 state 灌回来」，会吃字/重复字。
   正确姿势：本地 `edits` 缓冲 + 存盘**不**回写整份 state + 只把刚改的字段乐观合并。

## 状态与并发

10. **单文件 JSON 状态必须原子写**：非原子写 + 读失败回落默认值 = 并发下静默清空数据。
    正确姿势：tmp → rename，只有 `ENOENT` 才回落默认值，失败时**先删 tmp 再重试**
    （Windows 上目标被占用时 rename 会失败，不删就会留一堆含明文 cookie 的临时文件）。
11. 进程内互斥锁（内存变量）比文件锁靠谱；文件锁在崩溃后没人清。
12. 连播的「间隔」要能自己恢复：任何一轮结束时都要在 `finally` 里落盘 `nextRunAt`，
    否则一次异常就永久卡死。

## B站 接口

13. `accept-language` 头会让写接口稳定返回 `-111 CSRF 校验失败` —— 手写 headers 时**不要带它**。
14. cookie 值必须原样存（别 `decodeURIComponent`，`SESSDATA` 里的 `%2C` 是它的一部分）。
15. 未登录/匿名时字幕列表基本是空的（`x/player/wbi/v2`），弹幕（`x/v1/dm/list.so`）一直可用。
16. `space/wbi/arc/search` 常被 `-799 / -352` 限频；`fav/folder/created/list` 返 `-400`；
    `dynamic/feed/space` 返 `412`。这几条都别硬依赖。
17. 弹幕接口**封顶 1200 条**：判断「多久没新弹幕」时不能用「最后一条弹幕的时间戳」当参照，
    长视频会被误判成静默几百秒。要用已看进度（`watchPosition`）当参照。

## 探针 / 自检

18. **探针只探到 2 个节点，先看是不是「默认收起」了**。面板 1.29.0 起开机默认 `open=false`，
    收起态本来就只有一个圆钮；这时候探针报 2 个节点是**对的**，不是渲染挂了。
    要体检面板本体加 `--open`（探针会把第一个布尔 `useState` 强制成 `true`）。
    两者都跑才完整：不带参数验「开机默认收起」，带 `--open` 验「展开后不崩」。
19. **评论相关改动，别只看模型输出**。要核三处：日志里有没有 `先读了 N 条评论（该视频共 M 条）`
    （说明宽抓取真跑通）、材料块④里是不是高赞/新评论混排、正文有没有命中隐私闸。
    只改提示词不改取材，模型会拿标题空泛抒情，看着"顺"但答非所问。
20. **页签是字符串型 state，`--open` 那种「强制第一个布尔为 true」的技巧对它无效**。
    要探某个页签得从 localStorage 预置 `dsh-whale-panel:tab`（客户端本来就是这么恢复的），
    所以探针支持 `--tab=learn|run|monitor|notes`。草稿区在**运行页**，不在留言页——
    我第一次探错了页签，白找了半天「没有草稿」。
21. **中文不能走命令行传给探针**。`--grep=贴合视频内容` 会经 PowerShell 5.1 的 GBK 变成乱码，
    看起来像"界面里没有这段文案"。改成 `--dump=路径` 导出 UTF-8 文件再查，或把参数写进
    JSON 文件用 `@file` 传（`whale-probe.cjs` 支持 `@body.json`）。
22. **两套分必须同源**。`contentFit`（评论↔内容）和 `fitScore`（内容↔主人画像）共用一张权重表和
    同一个 sigmoid；谁要是私自调了其中一处的权重，两个功能的分值口径就悄悄分叉了。
    要调就一起调，并在 `docs/case-study-fit-score.md` 里同步改数据。
