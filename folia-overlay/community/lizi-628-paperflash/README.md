# LIZI 628 纸页快闪

LIZI 形态「纸页快闪」的 Folium 搬运版：原版 HTML / WebGL 原样运行在沙箱 iframe 里，Folia 把歌词时钟、逐行歌词、音频频段和节拍喂给它。

- 模组 id：`lizi-628-paperflash`
- 版本：1.2.1
- 作者：furry-maimai-fork（https://github.com/furry-maimai-fork）
- 权限：无。纯渲染端，不联网、不读写宿主数据。
- 入口：`client.mjs` + `stage.mjs`（原版形态 HTML），注册歌词样式 `stage`。
- 依赖：Folium 1，Folia `>= 0.8.0`。
- 背景：去掉形态自己的黑底（`mix-blend-mode: screen`），叠在 Folia 的背景上。

> **授权**：LIZI 作者（woshi32s）已在 QQ 群明确同意：可以把 LIZI 形态做成 Folia 的插件/模组并在 GitHub 公开，标注来源即可；并已同意上架 Folia 官方模组市场。原版形态代码来自 https://github.com/woshi32s/liziair ，本模组保留来源与作者标注。

## 1.2.1 背景加速

- 背景正文行从每 1.8 秒换一批改为每 **0.2 秒**换一批，文字翻得更快。
- 中心词那一行仍然不动。

## 1.2.0 布局

- 回到原版的「正文」布局：中心词嵌在报纸正文里，只比正文字号大约 18%，四周保留正文。
- 背景正文行每 0.2 秒随机更换约一半，中心词那一行不动。
- 帧率约 38fps（1280×720）。

## 1.1.0 优化

- **帧率**：原版内部固定 1440×900、DPR 最高 2，并每帧做虚化 / 运动模糊 / 胶片 / 颗粒，实测约 1fps；现在 DPR 固定 1、关闭虚化/运动模糊/颗粒、页数 5→2，帧率约 60fps。
- **中心词**：改成大词条模式，中心始终显示当前分词（逐词切换），不再整句一换。
- **逐词时间**：中心词现在用 Folia line.words 的真实逐词时间，不再按整行均分。
- **背景独立轮换**：背景报纸页不再跟中心词/整句同步，改为每 1.6 秒自己换一页，文字一直在变，中心词保持稳定。

## 安装

把模组文件夹 `lizi-628-paperflash`（`mod.json` 所在的那一层）整个放进 Folia 的用户模组目录 `mods/`（Windows：`%APPDATA%\Folia\mods\`）。重载后在「设置 → 模组」里启用，再到歌词样式 / 歌词动画里选择「纸页快闪」。

## 来源与许可

| 来源 | 作者 / 维护者 | 许可证 | 地址 |
| --- | --- | --- | --- |
| LIZI / liziair 形态「纸页快闪」（`public/stages/628-...`，原版代码） | woshi32s | 未声明 LICENSE；作者授权公开使用（见上方授权说明） | https://github.com/woshi32s/liziair |
| 本模组：Folium 搬运与宿主桥接 | furry-maimai-fork | AGPL-3.0 | https://github.com/furry-maimai-fork |

本模组整体以 **GNU Affero General Public License v3.0** 发布，许可证全文见 [LICENSE](LICENSE)。

Copyright (C) 2026 furry-maimai-fork。
