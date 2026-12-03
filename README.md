<p align="center">
  <img src="assets/hero.jpg" alt="Folia × 文字PV / 提示词" width="100%">
</p>

# Folia 歌词样式模组（文字PV / 提示词）

两个模组，两种完全不同的歌词语言。一个把 JIZURA 的整页编辑台搬进 Folia，播放页点一下就换一版画面；一个把逐词打字、残影飞出、镜头推近做成一张极简的歌词卡片。各自独立安装、独立启用、独立卸载。

源码同时提交到 [folium-compound](https://github.com/chthollyphile/folium-compound) 审查收录（`#263` 文字PV / `#264` 提示词）。

| 模组 | 目录 | 版本 | 一句话 |
| --- | --- | --- | --- |
| 文字PV | [`visualizer-kinetic`](visualizer-kinetic) | 1.0.19 | 逐字排版的整页 PV 编辑台，十二套风格；播放页面板与走带条各有一枚「一键生成」 |
| 提示词 | [`visualizer-prompt`](visualizer-prompt) | 1.0.8 | 一句一个小窗，逐词打字划下划线，唱到的词带残影飞出去，镜头跟着推近 |

两个模组都不需要账号、不联网。文字PV 的编辑台整页内置在模组里，提示词的 Pixi 运行时打在 `stage/stage.js` 里；歌词、主题四色与字体由 Folia 推入。

## 预览

<table>
  <tr>
    <td align="center" width="50%">
      <a href="visualizer-kinetic"><img src="visualizer-kinetic/preview.jpg" width="520" alt="文字PV"></a><br>
      <sub><b>文字PV</b> · <code>visualizer-kinetic</code> 1.0.19<br>红色主题下的整页大字，右侧是播放页设置面板</sub>
    </td>
    <td align="center" width="50%">
      <a href="visualizer-prompt"><img src="visualizer-prompt/preview.jpg" width="520" alt="提示词"></a><br>
      <sub><b>提示词</b> · <code>visualizer-prompt</code> 1.0.8<br>黑底星空里的逐词小窗，带字数计数与镜头推近</sub>
    </td>
  </tr>
</table>

预览都是 Folia 0.8.2 实机运行截图（1280×720），就是各目录下的 `preview.jpg`。

## 下载

最新发布：[文字PV 1.0.19 / 提示词 1.0.8](https://github.com/baixiao0919/folia-visualizer-mods/releases/latest)

- 文字PV：[visualizer-kinetic.zip](https://github.com/baixiao0919/folia-visualizer-mods/releases/download/visualizer-kinetic-v1.0.19/visualizer-kinetic.zip)（1.4 MB）
- 提示词：[visualizer-prompt.zip](https://github.com/baixiao0919/folia-visualizer-mods/releases/download/visualizer-prompt-v1.0.8/visualizer-prompt.zip)（0.3 MB）

## 安装

1. 拖 zip 进 Folia「设置 → 模组」面板，或把整个模组目录（`mod.json` 所在目录）复制到：
   - Windows：`%APPDATA%\Folia\mods\`
2. 在「设置 → 模组」里逐个确认启用（内容摘要变了会要求确认一次）。
3. 播放页 → 歌词样式，选「文字PV」或「提示词」。

市场收录通过后也可以直接在「设置 → 模组 → 市场」里装。

## 用法

- **文字PV**：歌词样式面板右侧会出现「文字PV 操作台」，点开是全屏编辑台，可以改字排、风格与时间轴，工程按歌曲自动保存，回到播放页即生效。播放页面板「歌词样式 / 文字PV」那一行和底部走带条「播放MV」右边各有一枚独立小按钮，不进操作台也能按上次的勾选项重新生成。
- **提示词**：装好即用，字号、行距、镜头推近幅度等参数在样式设置面板里调；上传的自定义字体按原字形渲染。

## 更新记录

- 1.0.19 / 1.0.8：换预览图——两张都取实际播放页。1280×720 JPEG。模组代码与清单字段都没动。

- 1.0.18 / 1.0.7：清单升到 `"folium": 2`，补上 `repository`（源码仓库）与 `bugs`（反馈入口），Folium 2.1 的应用与市场能直接显示它们；`folia` 兼容范围仍是 `>=0.8.0`。模组代码一行未动——v2 只多给模组 `sources` / `i18n` 两个 API，纯渲染模组不声明 `sources` 就不走来源那套，宿主 0.8.2 同时读 v1 与 v2 清单，行为与 1.0.16 / 1.0.5 一致。

- 1.0.17 / 1.0.6：清单补 `folia` 兼容范围（`>=0.8.0`；两个模组都用到 0.8.0 起的 registries 接口）。只改 `mod.json`，模组代码一行未动。

- 1.0.16（文字PV）：修面板那枚小按钮的悬停。以前底色/字色是拿「标准」算出来的值写进行内样式：行内盖掉 `:hover`（自己不变亮）；刷新坐标时若指针正压在「标准」上，还会把它的悬停亮色抄成常态，看着像两颗一起亮。现在只抄面板的 `--st-fill / --st-fill2 / --st-t1 / --st-t2` 变量，配色与悬停交给同一套 class。实测：常态两枚都是底 7% / 字 62%；悬停哪一枚，另一枚不动。

- 1.0.15（文字PV）：面板那枚「一键生成」的「慢半拍」拆成两个原因修掉。① 面板点开才挂 DOM，之前靠 40ms 定时器发现，行画出来了按钮才跟上——改用 `MutationObserver`，行一插入当帧摆位。② 面板淡入时透明祖先低于阈值，刚摆好的按钮被自己收回——改成面板停稳（透明度到过 0.9）后才启用 0.55 的淡出门槛。实测同一帧出现，关闭 200ms 内收干净。

- 1.0.14（文字PV）：走带条那枚改成和「播放MV」同一套接入——注册进 `folium.registries.progressButtons`（`progress.trailing`、`order 390`、`hideWhenCollapsed`），由宿主随进度条挂载/卸载，不再 rAF 轮询贴节点。实测条展开那一帧（42 ms）三枚同时出现。

- 1.0.13（文字PV）：面板那枚与名称按钮分开（右侧留 40px，不再和「标准」共用一个悬停框）；面板收起或切样式时沿祖先查 `display/visibility/opacity` 并判视口交集，不留残留。走带条那枚照「播放MV」：透明底、7px 圆角、hover 才浮 `rgba(127,127,127,.16)`；脱流定位在 MV 与「单曲循环」之间，槽宽仍 26，MV 与时间坐标不动。

- 1.0.10（文字PV）：播放页右下面板「歌词样式 / 文字PV」行加一枚「一键生成」，点它在后台跑一次生成（沿用上次记住的 7 个勾选项），快照归库并广播给渲染页，不打开浮层、不压 history、不暂停舞台。按钮挂 body 上按行坐标定位，不往 React 行里塞节点（实测塞节点会白屏）。

- 1.0.9（文字PV）：编辑台右侧 7 个勾选项记住上次选择（`localStorage` 的 `jizura.prefs.toggles`），重开按上次恢复。

- 1.0.8 / 1.0.5（字体）：渲染页在独立 iframe / 舞台里看不到宿主 `@font-face`，上传的自定义字体必然回落默认字。改为按 `lyrics_uploaded_font` 从 Folia 缓存库取字节，`FontFace` 注册后再推整份；族名兼容 `FoliaUploadedLyricsFont_` 前缀、字体标签、原文件名三种写法。

- 1.0.7 / 1.0.4（字体）：把 Folia 主体用的 `Folia Noto Serif SC` 挂进渲染页与舞台——手机系统没有思源宋体/宋体，选「衬线」原本会静默回落成无衬线。

- 1.0.6 / 1.0.5（文字PV）：触屏去掉右上「返回」胶囊，改成左右两缘内划（28px 起手、64px 触发），系统返回走 history；全面屏按 safe-area 让出手势条；桌面 Esc 不变。

- 1.0.4（文字PV）：编辑台返回只留 Esc，去掉左上角箭头钮；外层窗口与页面内部双挂捕获监听，焦点在编辑台里也能关。

- 1.0.3（文字PV）：修「编辑台改完没存到这首歌」。编辑台按 `source:id` 存、渲染页按 `歌名|歌手` 取，广播在键校验处被丢掉——改为双键存写 + 歌词正文兜底匹配，关台强制重放存盘工程，注入失败自动重试。

- 1.0.3 / 1.0.2（提示词）：⏎ 键帽右移让位，不再压住最后一段下划线；下划线改按字身实际墨迹宽度绘制，左右留白对称（`0~3 / 10~14 px` → `4~5 / 4~6 px`）。

## 目录

```
visualizer-kinetic/    文字PV：client.mjs 接入宿主，editorPage* 是整页编辑台，jizura/ 是引擎
visualizer-prompt/     提示词：client.mjs 注册样式，stage/ 是预构建的 Pixi 运行时
assets/                hero.jpg（本页头图）
docs/screenshots/      早期截图存档
```

## 第三方与许可

- 「文字PV」内置 [JIZURA](https://852wa.github.io/JIZURA/)（© 2026 hakoniwa，MIT）引擎与页面，来源与许可见 `visualizer-kinetic/THIRD_PARTY_NOTICES.md`。
- 「提示词」的渲染产物里含 PixiJS v8（MIT），见 `visualizer-prompt/THIRD_PARTY_NOTICES.md`。
- 桥接与接入代码以 MIT 发布，见 `LICENSE`。

## 免责声明

这两个模组是个人自用的第三方插件，不是 Folia 官方产物，与上游作者无从属关系；按 MIT「按原样提供」，使用与安装风险自负。模组不含账号、密钥或内网信息；除了向 CDN 拉取 Folia 同款衬线字体（与主程序同一来源）之外，不发起其他网络请求。
