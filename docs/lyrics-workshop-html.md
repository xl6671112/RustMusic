# 单文件 HTML 歌词工坊

在歌词设置中选择 Folia 或 JIZURA 风格，点击风格名称下方的“导出歌词 HTML”按钮。导出的一个 `.html` 文件包含当前效果的可执行代码、设置，以及导入过的字体和图片。分享这个文件即可，无需同时发送文件夹。

从模组市场或 ZIP 安装的 Folia 社区歌词也可导出。文件会内嵌所选模组的完整原始目录，包括相对引用的脚本、HTML、字体和图片；接收方不必另外安装该模组。导入时，播放器校验包与样式的对应关系，只为这份作品释放资源，不会覆盖或全局安装同名模组。需要原生扩展组件的非歌词工具仍通过社区扩展入口安装。

点击“导入歌词风格”旁的“导入 HTML 文件”，作品会加入“我的歌词风格”。预览确认后点击“保存设置”，统一歌词 URL、场景画布、独立窗口及 Spout 会使用这份作品。原版风格仍然保留，导入的作品可以编辑设置、另存、删除或再次导出。

HTML 是歌词作品包。直接用浏览器打开时只显示作品名称、作者和项目来源；导入播放器后，才运行包内原效果的代码，读取当前歌曲的真实歌词与播放进度。不是用另一套 HTML 样式重做歌词。作者可在作品信息中填写 `author` 字段，未填写时显示“未填写”。系统字体的名称会保留，JIZURA 的在线字体使用本机字体回退；若希望别人电脑上也显示相同字体，请先导入可分享的字体文件再导出。

## 修改效果代码

HTML 中 `script#rustmusic-workshop` 是作品信息和素材，`script#rustmusic-effect-0` 等标签是效果代码。效果标签的类型为 `application/x-rustmusic-effect`，播放器加载作品时才激活，`data-rustmusic-type` 保留脚本原始类型。修改效果脚本后重新导入，播放器会运行文件中的代码。只修改作品名称或颜色也可以，不必重新编译播放器。旧版导出的文件仍可导入，再次导出时会转换为作品包。

Folia 的原始效果使用 React/TypeScript，导出文件包含浏览器可以直接执行的编译代码。如需用原始组件开发，可先在源码工程中修改并构建；也可以替换 HTML 中的效果脚本，用原生 JavaScript、Canvas 或 WebGL 创建全新效果。

保留作品信息和播放器桥接脚本，可通过以下接口获取播放状态。替换原效果时，应移除旧效果脚本及其不再使用的根节点，以免两个效果同时运行。

```html
<canvas id="my-lyrics"></canvas>
<script id="rustmusic-effect-0" type="application/x-rustmusic-effect" data-rustmusic-type="text/javascript">
const canvas = document.getElementById('my-lyrics');
const context = canvas.getContext('2d');
let animation;
function draw() {
  const state = RustMusicLyrics.getState();
  canvas.width = innerWidth;
  canvas.height = innerHeight;
  const position = state.positionMs + (state.lyricOffsetMs || 0);
  const current = [...(state.lyrics?.lines || [])]
    .reverse().find(line => line.timeMs !== null && line.timeMs <= position);
  context.font = 'bold 48px sans-serif';
  context.fillStyle = state.settings.foliaAppearance?.primaryColor || '#ffffff';
  context.textAlign = 'center';
  context.fillText(current?.text || '', canvas.width / 2, canvas.height / 2);
  RustMusicLyrics.ready();
  animation = requestAnimationFrame(draw);
}
draw();
RustMusicLyrics.onDispose(() => cancelAnimationFrame(animation));
</script>
```

接口说明：

- `getState()`：当前歌词、曲目、毫秒进度、暂停状态及设置。播放中会按收到的播放器时钟推进进度。
- `subscribe(callback)`：接收新的状态；返回取消订阅函数。
- `asset('/fonts/文件编号.ttf')` 或 `asset('/folia-images/文件编号.png')`：获取内嵌素材地址；同一素材复用地址。
- `ready()`：效果完成首帧后调用，供预览和透明视频导出等待就绪。
- `onDispose(callback)`：页面释放时停止自己的动画、计时器和资源；返回移除回调的函数。

作品在独立的网页环境中运行，只能使用文件内的资源，不能访问播放器账户、磁盘接口或外部网络。请保留导出文件里的项目来源和许可证信息。单文件上限为 64 MB，其中字体和图片沿用模板素材的 32 MB 总量上限。

## AI 导入导出与可调整项

本机 API 首页 `http://127.0.0.1:17844` 提供完整说明。使用播放器中复制的 Bearer API Key，`POST /workshop/export` 发送 JSON `{}` 导出当前作品，或 `{"id":"模板编号"}` 导出已保存模板，响应为 HTML；`POST /workshop/import` 以 `Content-Type: text/html; charset=utf-8` 直接发送文件内容，成功后返回本地模板编号。随后调用 `POST /templates/{id}/apply` 使用。导出与界面使用相同的代码，不会重新制作一套相似效果。

在作品信息 JSON 顶层添加以下 `controls`，导入后播放器会显示默认收起的“作品设置”：

```json
"controls": [
  {"id":"highlight","label":"高亮颜色","type":"color","defaultValue":"#66ffcc"},
  {"id":"spark-size","label":"粒子大小","type":"number","defaultValue":"8","min":1,"max":30,"step":1}
]
```

最多 40 项，id 是小写字母开头的 1–32 位小写字母、数字或连字符，label 最多 32 字。数值上下限之差最多 100000，默认值必须落在范围内。效果可使用 `var(--rustmusic-highlight)` 与 `calc(var(--rustmusic-spark-size) * 1px)`；JavaScript 从 `RustMusicLyrics.getState().settings.customHtmlValues` 读取用户值，未设置时使用声明的默认值。`subscribe` 会收到编辑后的设置。AI 也可通过 `PATCH /settings` 的 `customHtmlValues` 修改这些值；控件及保存值会随 HTML 再次导出。
