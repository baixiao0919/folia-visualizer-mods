<p align="center">
  <img src="assets/hero.jpg" alt="Folia × 文字PV / 提示词" width="100%">
</p>

# Folia 歌词样式模组（文字PV / 提示词）

<p align="center">
  <img src="assets/badges/kinetic-version.png" height="22" alt="kinetic 1.0.19">
  <img src="assets/badges/prompt-version.png" height="22" alt="prompt 1.0.8">
  <img src="assets/badges/folia.png" height="22" alt="Folia >= 0.8.0">
  <img src="assets/badges/folium.png" height="22" alt="Folium 2.1">
  <img src="assets/badges/license.png" height="22" alt="MIT">
</p>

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

- **1.0.19 / 1.0.8**：换实机预览图，代码与清单未动。
- **1.0.18 / 1.0.7**：清单升 `folium: 2`，补 `repository` / `bugs` 两个入口。
- **1.0.17 / 1.0.6**：清单补 `folia: >=0.8.0` 兼容范围。
- **1.0.16（文字PV）**：修「一键生成」悬停——自己亮，不再跟「标准」一起亮。
- **1.0.15（文字PV）**：面板按钮与行同帧出现，不再闪一下再淡入。
- **1.0.13 – 1.0.14（文字PV）**：走带条那枚改注册进 `progressButtons`，面板那枚与「标准」拆开悬停框。
- **1.0.8 / 1.0.5（字体）**：上传的自定义字体在 iframe / 舞台里按原字形渲染。
- 更早版本（编辑台返回、一键生成记忆、提示词排版等）见 [Releases](https://github.com/baixiao0919/folia-visualizer-mods/releases)。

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
