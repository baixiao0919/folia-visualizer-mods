# Folia 歌词样式模组：文字PV / 提示词

这个仓库是 Folia（桌面版）两个社区模组的源码，提交到 [folium-compound](https://github.com/chthollyphile/folium-compound) 审查收录。

| 目录 | 模组 id | 版本 | 说明 |
| --- | --- | --- | --- |
| `visualizer-kinetic/` | `visualizer-kinetic` | 1.0.3 | 「文字PV」：JIZURA 引擎的整页编辑台 |
| `visualizer-prompt/` | `visualizer-prompt` | 1.0.3 | 「提示词」：逐词打字加残影的歌词样式 |

## 更新记录

- 1.0.3（文字PV）：修「编辑台改完没自动存到这首歌、回播放页不生效」。编辑台按 `source:id` 存、渲染页按 `歌名|歌手` 取，广播在键校验处被丢掉。改为双键存写 + 歌词正文兜底匹配，关台后强制重放存盘工程，注入失败自动重试。Folia 0.8.2 实机验证。

- 1.0.3（提示词）：右下角 ⏎ 键帽往右让位、右侧留白加宽到与左侧一致，键帽不再压住最后一段下划线。Folia 0.8.2 实机验证。

- 1.0.2（提示词）：修「字和横线不居中」。下划线改为按字身实际墨迹宽度绘制，两侧留白对称；字的位置不再多减一次纹理 padding。Folia 0.8.2 实机逐词实测，左右留白从 `0~3 / 10~14 px` 变为 `4~5 / 4~6 px`。

## 安装

把模组目录打成 zip（顶层一个 `<模组 id>/` 文件夹），拖进 Folia 的「设置 → 模组」面板即可安装；也可以装收录后的市场版本。
装好后在「设置 → 模组」里逐个确认启用，再在歌词样式里选「文字PV」或「提示词」。

- 文字PV：歌词样式面板右侧会出现「文字PV 操作台」按钮，点开是全屏编辑台，可以改字排、风格与时间轴；工程按歌曲自动保存，回到播放页即生效。
- 提示词：装好即用，样式参数（字号、行距、镜头推近幅度等）在样式设置面板里调。

两个模组都不需要账号，也不联网：文字PV 的编辑台整页内置在模组里，提示词的 Pixi 运行时打在 `stage/stage.js` 里。

## 第三方

- 「文字PV」内置 [JIZURA](https://852wa.github.io/JIZURA/)（© 2026 hakoniwa，MIT）引擎与页面，来源与许可见 `visualizer-kinetic/THIRD_PARTY_NOTICES.md`。
- 「提示词」的渲染产物里含 PixiJS v8（MIT），见 `visualizer-prompt/THIRD_PARTY_NOTICES.md`。

## 许可证

MIT，见 `LICENSE`。两个模组目录里的第三方组件按各自的许可证使用。
