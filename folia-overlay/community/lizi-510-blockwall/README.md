# LIZI 510 积木字墙

LIZI 形态「积木字墙」的 Folium 搬运版：原版 HTML / WebGL 原样运行在沙箱 iframe 里，Folia 把歌词时钟、逐行歌词、音频频段和节拍喂给它。

- 模组 id：`lizi-510-blockwall`
- 版本：1.0.0
- 作者：furry-maimai-fork（https://github.com/furry-maimai-fork）
- 权限：无。纯渲染端，不联网、不读写宿主数据。
- 入口：`client.mjs` + `stage.mjs`（原版形态 HTML），注册歌词样式 `stage`。
- 依赖：Folium 1，Folia `>= 0.8.0`。
- 背景：去掉形态自己的黑底（`mix-blend-mode: screen`），叠在 Folia 的背景上。

> **授权**：LIZI 作者（woshi32s）已在 QQ 群明确同意：可以把 LIZI 形态做成 Folia 的插件/模组并在 GitHub 公开，标注来源即可；并已同意上架 Folia 官方模组市场。原版形态代码来自 https://github.com/woshi32s/liziair ，本模组保留来源与作者标注。

- 默认锁定正面机位、未到的字用暗字常显，所以整面词墙都在，当前句的方块从镜头前飞入。

## 安装

把模组文件夹 `lizi-510-blockwall`（`mod.json` 所在的那一层）整个放进 Folia 的用户模组目录 `mods/`（Windows：`%APPDATA%\Folia\mods\`）。重载后在「设置 → 模组」里启用，再到歌词样式 / 歌词动画里选择「积木字墙」。

## 来源与许可

| 来源 | 作者 / 维护者 | 许可证 | 地址 |
| --- | --- | --- | --- |
| LIZI / liziair 形态「积木字墙」（`public/stages/510-...`，原版代码） | woshi32s | 未声明 LICENSE；作者授权公开使用（见上方授权说明） | https://github.com/woshi32s/liziair |
| 本模组：Folium 搬运与宿主桥接 | furry-maimai-fork | AGPL-3.0 | https://github.com/furry-maimai-fork |

本模组整体以 **GNU Affero General Public License v3.0** 发布，许可证全文见 [LICENSE](LICENSE)。

Copyright (C) 2026 furry-maimai-fork。
