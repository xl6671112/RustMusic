# 文字PV（visualizer-kinetic）

把 [JIZURA](https://852wa.github.io/JIZURA/) 那套「文字 PV」搬进 Folia 的歌词样式：黑底、衬线中文、逐字亮起，十二套风格（noir / crimson / caution / magenta / paper / hud / mint / specimen / transit / blueprint / rouge / mono）。

## 用法

1. 装好模组，在「设置 → 模组」里确认启用。
2. 歌词样式里选「文字PV」。
3. 想改字排、风格、时间轴：打开样式设置面板，右侧有「文字PV 操作台」按钮，点了会拉起整页编辑台。

编辑台里能看到当前这首歌的歌词、已经存下的工程，以及 123 个镜头的时间轴；左上角的返回钮和 Esc 都能关掉，回到播放页立刻按新工程渲染。

## 工程存哪

编辑台每 500 ms 把工程快照交给宿主，按歌曲（`source:id`，没有就退回 `歌名|歌手`）存进模组的 `folium.storage`，同时通过 `BroadcastChannel` 广播给正在渲染的页面，所以改完不用重新加载。

## 已知限制

- 编辑台是原版 JIZURA 页面，里面「导出 MP4 / PNG 序列 / 保存工程到文件」和「上传字体文件」依赖浏览器的 File System 接口，本模组没有把这套接口桥进 Folia，所以这几个按钮不写文件。工程本身会自动存进 Folia。
- 打开编辑台时只停了舞台的渲染循环，没有暂停播放器的音频。

## 权限

`playback.control`：编辑台要把当前播放进度喂给页面，也要把页面里的播放 / 暂停 / 跳转 / 音量写回宿主。

## 第三方

- JIZURA 引擎与编辑台页面：© 2026 hakoniwa，MIT，<https://852wa.github.io/JIZURA/>，原样内置在 `jizura/` 与 `editorPageHtml.mjs`。
- 编辑台页面里内嵌的 `mp4-muxer` v5.2.2：© 2023 Vanilagy，MIT。
- 字体子集来自 Google Fonts，SIL OFL 1.1。

完整来源与许可见 `THIRD_PARTY_NOTICES.md`。

许可证：MIT。
