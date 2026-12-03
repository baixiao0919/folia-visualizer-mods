<p align="center">
  <img src="assets/hero.jpg" alt="Folia × 文字PV / 提示词" width="100%">
</p>

# Folia 歌词样式模组（文字PV / 提示词）

<p align="center">
  <img src="assets/badges/kinetic-version.png" height="22" alt="kinetic 1.0.23">
  <img src="assets/badges/prompt-version.png" height="22" alt="prompt 1.0.8">
  <img src="assets/badges/folia.png" height="22" alt="Folia >= 0.8.0">
  <img src="assets/badges/folium.png" height="22" alt="Folium 2.1">
  <img src="assets/badges/license.png" height="22" alt="MIT">
</p>

两个模组，两种完全不同的歌词语言。一个把 JIZURA 的整页编辑台搬进 Folia，播放页点一下就换一版画面；一个把逐词打字、残影飞出、镜头推近做成一张极简的歌词卡片。各自独立安装、独立启用、独立卸载。

源码同时提交到 [folium-compound](https://github.com/chthollyphile/folium-compound) 审查收录。

<table width="100%">
  <tr>
    <th align="left" width="220">模组</th>
    <th align="left">一句话</th>
  </tr>
  <tr>
    <td><b>文字PV</b><br><code>visualizer-kinetic</code></td>
    <td>逐字排版的整页 PV 编辑台，十二套风格；播放页面板与走带条各有一枚「一键生成」（面板上那枚按平台分形：桌面是 28px 图标，手机是跟「拆词」同形的胶囊）。</td>
  </tr>
  <tr>
    <td><b>提示词</b><br><code>visualizer-prompt</code></td>
    <td>一句一个小窗，逐词打字划下划线，唱到的词带残影飞出去，镜头跟着推近。</td>
  </tr>
</table>

两个模组都不需要账号、不联网。文字PV 的编辑台整页内置在模组里，提示词的 Pixi 运行时打在 `stage/stage.js` 里；歌词、主题四色与字体由 Folia 推入。

## 预览

<table>
  <tr>
    <td align="center" width="50%">
      <a href="visualizer-kinetic"><img src="visualizer-kinetic/preview.jpg" width="520" alt="文字PV"></a><br>
      <sub><b>文字PV</b> · <code>visualizer-kinetic</code><br>红色主题下的整页大字，右侧是播放页设置面板</sub>
    </td>
    <td align="center" width="50%">
      <a href="visualizer-prompt"><img src="visualizer-prompt/preview.jpg" width="520" alt="提示词"></a><br>
      <sub><b>提示词</b> · <code>visualizer-prompt</code><br>黑底星空里的逐词小窗，带字数计数与镜头推近</sub>
    </td>
  </tr>
</table>

预览都是 Folia 0.8.2 实机运行截图（1280×720），就是各目录下的 `preview.jpg`。

## 安装

仓库不发 Release，版本用 tag 标记（`visualizer-kinetic-v*` / `visualizer-prompt-v*`，具体号看上方徽章），代码以 `main` 为准。

1. 拿包：市场收录通过后，在 Folia「设置 → 模组 → 市场」里直接装；收录前用页面右上「Code → Download ZIP」取整仓。
2. 装进去：把 `mod.json` 所在的整个目录复制到 `%APPDATA%\Folia\mods\`，或把打包好的 zip 直接拖进「设置 → 模组」面板。
3. 在「设置 → 模组」里逐个确认启用（内容摘要变了会要求确认一次）。
4. 播放页 → 歌词样式，选「文字PV」或「提示词」。

## 用法

- **文字PV**：歌词样式面板右侧会出现「文字PV 操作台」，点开是全屏编辑台，可以改字排、风格与时间轴，工程按歌曲自动保存，回到播放页即生效。播放页面板「歌词样式 / 文字PV」那一行和底部走带条「播放MV」右边各有一枚独立小按钮，不进操作台也能按上次的勾选项重新生成。面板那一枚是嵌进这一排的：桌面端是 28px 小图标，插在右侧「标准」前面；安卓端跟「拆词」同形的带字胶囊，贴在它左边。切到其它样式（如「提示词」）时当场收起，切回来当场回来。
- **提示词**：装好即用，字号、行距、镜头推近幅度等参数在样式设置面板里调；上传的自定义字体按原字形渲染。

## 目录

```
visualizer-kinetic/    文字PV：client.mjs 接入宿主，editorPage* 是整页编辑台，jizura/ 是引擎
visualizer-prompt/     提示词：client.mjs 注册样式，stage/ 是预构建的 Pixi 运行时
assets/                hero.jpg 头图、badges/ 徽章
```

## 第三方与许可

- 「文字PV」内置 [JIZURA](https://852wa.github.io/JIZURA/)（© 2026 hakoniwa，MIT）引擎与页面，来源与许可见 `visualizer-kinetic/THIRD_PARTY_NOTICES.md`。
- 「提示词」的渲染产物里含 PixiJS v8（MIT），见 `visualizer-prompt/THIRD_PARTY_NOTICES.md`。
- 桥接与接入代码以 MIT 发布，见 `LICENSE`。

## 免责声明

这两个模组是个人自用的第三方插件，不是 Folia 官方产物，与上游作者无从属关系；按 MIT「按原样提供」，使用与安装风险自负。模组不含账号、密钥或内网信息；除了向 CDN 拉取 Folia 同款衬线字体（与主程序同一来源）之外，不发起其他网络请求。
