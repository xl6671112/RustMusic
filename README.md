# RustMusic 公开版

成品官网：[www.声卡.com](https://www.声卡.com)

播放器、AI 伴奏、Studio One 控制、Folia / JIZURA / PV Tool OBS 歌词、系统字体选择、独立歌词窗口、Spout 输出和官网前端。支持 Folia 社区歌词模组与汽水、波点音乐。Windows 构建需要 Node.js 26.1.0、Rust、MSVC C++ 构建工具和 WebView2。

## 构建

```powershell
git -c core.autocrlf=false submodule update --init
npm ci
npm ci --prefix folia-overlay
npm ci --prefix pv-overlay
npm run build
cd src-tauri
cargo build --release --features custom-protocol
```

## 上游项目与许可

主要引用项目的链接、源码位置、固定提交与许可证见 [引用项目与来源](docs/UPSTREAM-PROJECTS.md)。完整依赖和作者信息见 [开源署名清单](src/openSourceNotices.json)。

构建会在固定的 Folia 子模块上校验并应用 `patches/` 下的 Folia 补丁，保留原版光晕动画并支持独立选色，以及复用和释放歌词渲染资源。补丁可重复应用，无需更换子模块来源。

- 播放器框架来自 [LingyunStudio/RustMusic](https://github.com/LingyunStudio/RustMusic)。
- 歌词渲染器来自 [folia-ce/folia-web](https://github.com/folia-ce/folia-web)，源码固定在 Git 子模块所记录的提交。
- JIZURA 渲染器和效果组合来自 [852wa/JIZURA](https://github.com/852wa/JIZURA)，固定来源和构建方式见 [集成说明](jizura-overlay/README.md)，保留原始 MIT 许可。
- PV Tool 的 18 种歌词风格来自 [VTB-LINK/pv-tool](https://github.com/VTB-LINK/pv-tool)，完整来源、原始 AGPL-3.0 许可、NOTICE 和修改记录见 [集成说明](pv-overlay/README.md)及 [来源记录](pv-overlay/provenance.json)。PixiJS 与 jieba-wasm 依赖的许可证一并保留。
- Spout 输出使用静态集成的 [Spout2 DirectX SDK](src-tauri/vendor/spout2/README.md)，固定来源、原始版权和许可随源码保留。
- 音乐平台桥使用固定版本的 API 库和 Node.js，源码、锁定依赖、许可及构建方法见 [平台桥说明](music-platforms/README.md)。构建生成运行资源，发布仓库不包含运行程序二进制文件。
- 社区歌词保留在 [folia-overlay/community](folia-overlay/community)，每个模组的 `market-provenance.json` 记录作者、来源、版本和原始包校验值；保留上游代码、资源及随附许可。移植中的资源内嵌处理记录在 [同步脚本](scripts/sync-folia-community.mjs)。
- 依赖项目和作者信息见 [开源署名](src/openSourceNotices.json)。

公开版源码使用 [AGPL-3.0](LICENSE)，保留 [RustMusic 上游 Apache-2.0 许可](docs/RustMusic-Upstream-Apache-2.0-LICENSE.txt)和 [Folia AGPL-3.0 许可](docs/Folia-AGPL-3.0-LICENSE.txt)。

如需分发、二改，请遵循 [AGPL-3.0 license](https://github.com/xl6671112/RustMusic#AGPL-3.0-1-ov-file) 的规则。

## 歌词包与社区

歌词包入口在 **设置 → 网页歌词**，支持单文件 HTML 模板和 Folia 预设。**设置 → 模组市场** 支持下载社区歌词或导入原始 ZIP 包。在 Folia 的全局设置里可以打开原版背景。官网前端依赖线上账号与歌词社区 API。
