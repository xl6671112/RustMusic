# 引用项目与来源

本清单记录 RustMusic 1.2.1 集成的主要上游项目。各项目保留原作者、版权声明和许可证；修改及固定来源以相应目录中的记录为准。

| 项目 | 使用位置与来源记录 | 原始许可 |
| --- | --- | --- |
| [RustMusic](https://github.com/LingyunStudio/RustMusic) | 播放器上游；[原始许可](RustMusic-Upstream-Apache-2.0-LICENSE.txt) | Apache-2.0 |
| [Folia Web](https://github.com/folia-ce/folia-web) | 歌词渲染器；[固定源码子模块](../_third_party/folia-web)，提交 `095e7f84738e1a366be2dc0fec3960cbac1793dd`；[本地补丁](../patches/folia-glow-colors.patch) | AGPL-3.0 |
| [JIZURA](https://github.com/852wa/JIZURA) | 歌词效果；[完整集成源码与说明](../jizura-overlay/README.md)，提交 `4c8278cef161b38b132055e7b5efa112a5d41790` | MIT |
| [PV Tool](https://github.com/VTB-LINK/pv-tool) | 18 种歌词风格；[完整集成源码与说明](../pv-overlay/README.md)、[修改与来源记录](../pv-overlay/provenance.json)，提交 `62b2c2beb03d201710d089a296f784e30b0ce2ca` | AGPL-3.0-only |
| [Spout2](https://github.com/leadedge/Spout2) | 歌词纹理输出；[所用 DirectX SDK 源码与固定来源](../src-tauri/vendor/spout2/README.md) | [BSD 许可及版权声明](../src-tauri/vendor/spout2/LICENSE) |
| [PixiJS](https://github.com/pixijs/pixijs) | PV Tool 图形渲染依赖，版本由 [锁文件](../pv-overlay/package-lock.json)固定 | [MIT](../pv-overlay/LICENSE.PixiJS) |
| [jieba-wasm](https://github.com/fengkx/jieba-wasm) | PV Tool 分词依赖，版本由 [锁文件](../pv-overlay/package-lock.json)固定 | [MIT](../pv-overlay/LICENSE.jieba-wasm) |
| [Signalsmith Stretch](https://github.com/Signalsmith-Audio/signalsmith-stretch) | [音高与时间伸缩库源码](../src-tauri/vendor/signalsmith-stretch) | MIT |
| [Signalsmith Linear](https://github.com/Signalsmith-Audio/linear) | [Signalsmith 数值运算依赖源码](../src-tauri/vendor/signalsmith-stretch/signalsmith-linear) | MIT |
| [MinHook](https://github.com/TsudaKageyu/minhook) | [随附组件信息及许可声明](../src/openSourceNotices.json) | BSD-2-Clause，含随附第三方条款 |
| [navidrome-lyrics-plugin](https://github.com/J0R6IT0/navidrome-lyrics-plugin) | [QQ QRC 歌词解码来源及修改记录](../src-tauri/src/qrc.rs) | MIT |
| [FFmpeg](https://ffmpeg.org/) | 音频解码工具；所用构建及许可见随附工具记录 | 以随附构建配置及许可为准 |

完整的依赖名称、版本、作者、来源链接和许可声明见 [开源署名清单](../src/openSourceNotices.json)。构建依赖分别固定在 [Cargo.lock](../src-tauri/Cargo.lock)、[package-lock.json](../package-lock.json)、[Folia 锁文件](../folia-overlay/package-lock.json)和 [PV Tool 锁文件](../pv-overlay/package-lock.json)。

Folia 源码使用 Git 子模块保存，克隆后运行 `git -c core.autocrlf=false submodule update --init` 获取固定提交。JIZURA 与 PV Tool 的上游源码、许可证和集成修改均保存在本仓库对应目录中。

## Folia optional extension host

The source in [folia-extension-host](../folia-extension-host/README.md) reuses the pinned Folia Electron mod system. Its Electron, electron-store and fflate dependencies are pinned in its package-lock.json. The component is optional and preserves upstream permission prompts and major-version checks. Static compatibility audits are available in [audits](../folia-extension-host/audits/README.md); catalog availability does not guarantee that every module workflow is supported.
