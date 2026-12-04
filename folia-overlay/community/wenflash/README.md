# 文闪 Wenflash

Folia / Folium 的「文闪」歌词样式：链式排版 + 逐字入场闪烁。每一句接在上一句末字的位置继续排，镜头跟着正在唱的字走；每个字在唱到的那一刻落位，并可选地闪一下、压一块纯色块、或变成镂空描边。

![文闪](preview.jpg)

- 模组 id：`wenflash`
- 版本：1.1.0
- 作者：furry-maimai-fork（https://github.com/furry-maimai-fork）
- 权限：无。纯渲染端，不联网，不读写宿主数据。
- 入口：`client.mjs`；在 `folium.registries.visualizers` 注册歌词样式 `wenflash`。
- 依赖：Folium 1，Folia `>= 0.8.0`。
- 预览图：`preview.jpg`（16:9，按模组市场要求提供）。

## 功能

- **链式排版**：横排时下一句接上一句末字、继续往右下铺；竖排时每句是一列，列与列向左接。镜头阻尼跟唱字，换句带一次撞击。
- **入场**：逐字缩放 + 随机角度 + 透明度收束；命中闪烁窗口时按亮/暗拍交替（次数、窗口、暗拍亮度可调）。
- **闪烁装饰**：纯色块（概率、颜色）、镂空描边（概率、线宽）都在亮拍出现。
- **关键词着色**：读主题的 `wordColors`（设置 → 歌词 → 关键词配色），重点词用关键词自己的颜色做流动渐变 + 辉光，并可放大；没有配置时可用「自动挑关键词」兜底。
- **画面**：句边标记（四角括号 / 进度刻度 / 扫描线）、背景压暗、颗粒（默认关闭）、暗角、电影黑边、上一句退场闪烁。

## 1.1.0 性能与闪烁

- 去掉每个字的 `will-change`、入场 blur 和每帧 `filter` 写入：之前几十个字形各自成合成层，整窗 UI 会跟着闪。
- 全屏颗粒默认关闭（`grain: 0`），并去掉 `mix-blend-mode: overlay`；暗角从大面积 inset `box-shadow` 换成静态 radial-gradient。
- 关键词辉光从双层 `drop-shadow` 减为单层。
- 闪烁默认从 2 次 / 0.3 秒 / 暗到 0.22 改为 1 次 / 0.18 秒 / 暗到 0.4，频闪更轻。
- 1280×720 harness 实测约 57fps。

## 安装

把模组文件夹 `wenflash`（`mod.json` 所在的那一层）整个放进 Folia 的用户模组目录 `mods/`（Windows：`%APPDATA%\Folia\mods\`）。重载后在「设置 → 模组」里启用，再到歌词样式 / 歌词动画列表里选择「文闪」。

## 来源与许可

| 来源 | 作者 / 维护者 | 许可证 | 地址 |
| --- | --- | --- | --- |
| Zilux2「文闪」播放效果（视觉参照、参数对齐；未复制代码） | KaFuuChino2006 | MIT | https://github.com/KaFuuChino2006/Zilux2 |
| 本模组：Folium 歌词样式重写 | furry-maimai-fork | AGPL-3.0 | https://github.com/furry-maimai-fork/wenflash |

本模组整体以 **GNU Affero General Public License v3.0** 发布，许可证全文见 [LICENSE](LICENSE)。

Copyright (C) 2026 furry-maimai-fork。

## 说明

- 纯渲染端：没有 `main` 入口，不声明任何 permission、`embedOrigins` 或 `experimental`。
- 保留宿主背景（封面 / 用户背景），只叠一层可调的压暗；底部字幕仍由宿主绘制。
- 文本按字素切分，逐字时间来自 `line.words`；关键词颜色走 `folium.lyrics.buildWordColorRanges` 的 UTF-16 区间，和内置样式同一套规则。
