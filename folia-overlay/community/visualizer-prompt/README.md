# 提示词（visualizer-prompt）

一句歌词一个小窗，逐词打字并划下划线，唱到的词带着残影飞出去；镜头跟着唱到的位置推近、横移。

## 用法

装好模组，在「设置 → 模组」里确认启用，然后歌词样式里选「提示词」。字号、行距、镜头推近幅度、残影强度这些都在样式设置面板里调。

渲染沿用 Folia 主程序那套 Pixi 运行时，单独装进一个页面（`stage/stage.js`），由宿主推歌词、主题与时间。

## 已知限制

- `stage/stage.js` 是预构建产物（rolldown，含 Pixi v8），不是从这个仓库里的源码现场构建出来的。
- 舞台页通过 `iframe.srcdoc` 装载，页面里的模块脚本会被 `file://` origin 拦掉，所以运行时打成了 IIFE 单文件。

## 权限

无。模组只做渲染，不读播放状态、不联网。

## 第三方

PixiJS v8（MIT，<https://pixijs.com>），打进 `stage/stage.js`。来源与许可见 `THIRD_PARTY_NOTICES.md`。

许可证：MIT。
