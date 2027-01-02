<p align="center">
  <img src="https://gcore.jsdelivr.net/gh/baixiao0919/folia-visualizer-mods@99799c371ad5df3a55b809ad038c521856e17ef1/assets/hero-4new.jpg" alt="Folia 新四件：歌词卡 / 打拍 / 电台主播 / 跟唱打分" width="100%">
</p>

<p align="center">
  <img src="https://img.shields.io/badge/kinetic-1.2.2-e05d44?labelColor=555555" height="22" alt="kinetic 1.2.2">
  <img src="https://img.shields.io/badge/prompt-1.0.12-e05d44?labelColor=555555" height="22" alt="prompt 1.0.12">
  <img src="https://img.shields.io/badge/kugou--mv--cinema-1.2.6-e05d44?labelColor=555555" height="22" alt="kugou-mv-cinema 1.2.6">
  <img src="https://img.shields.io/badge/mv--export--button-1.1.0-e05d44?labelColor=555555" height="22" alt="mv-export-button 1.1.0">
  <img src="https://img.shields.io/badge/export--shrink-1.1.1-e05d44?labelColor=555555" height="22" alt="export-shrink 1.1.1">
  <img src="https://img.shields.io/badge/lyric--card-1.0.1-e05d44?labelColor=555555" height="22" alt="lyric-card 1.0.1">
  <img src="https://img.shields.io/badge/beat--tap-1.1.1-e05d44?labelColor=555555" height="22" alt="beat-tap 1.1.1">
  <img src="https://img.shields.io/badge/radio--host-1.5.2-e05d44?labelColor=555555" height="22" alt="radio-host 1.5.2">
  <img src="https://img.shields.io/badge/sing--score-1.0.1-e05d44?labelColor=555555" height="22" alt="sing-score 1.0.1">
  <img src="https://img.shields.io/badge/auto--fullscreen-1.0.0-e05d44?labelColor=555555" height="22" alt="auto-fullscreen 1.0.0">
  <img src="https://img.shields.io/badge/loop--range-1.0.2-e05d44?labelColor=555555" height="22" alt="loop-range 1.0.2">
  <img src="https://img.shields.io/badge/intro--skip-1.0.0-e05d44?labelColor=555555" height="22" alt="intro-skip 1.0.0">
  <img src="https://gcore.jsdelivr.net/gh/baixiao0919/folia-visualizer-mods@main/assets/badges/folia.png" height="22" alt="Folia >= 0.8.0">
  <img src="https://gcore.jsdelivr.net/gh/baixiao0919/folia-visualizer-mods@main/assets/badges/folium.png" height="22" alt="Folium 2.5">
  <img src="https://gcore.jsdelivr.net/gh/baixiao0919/folia-visualizer-mods@main/assets/badges/license.png" height="22" alt="MIT">
</p>

十二个模组。文字PV 把 JIZURA 的整页编辑台搬进 Folia，播放页点一下就换一版画面；提示词把逐词打字、残影飞出、镜头推近做成一张极简的歌词卡片；MV 影院在进度条右侧加一枚按钮，点开就是这首歌的全窗 MV；MV 下载在播放条底部胶囊里放一枚通用导出键，任意歌词动画都能按当前画面导 MP4；导出瘦身盯住妙控窗的导出目录，录完落稳就自动压体积，画面不糊。新加的四件都在播放器面板的图标行里：歌词卡一键出分享图、打拍跟拍点打分、电台主播换歌即报幕、跟唱打分用麦克风给跟唱指数。另有三件只管播放本身、不占播放器界面：启动即全屏、A-B 循环、跳过片头。各自独立安装、独立启用、独立卸载。

源码同时提交到 [folium-compound](https://github.com/chthollyphile/folium-compound) 审查收录。

<table width="100%">
  <tr>
    <th align="left" width="220">模组</th>
    <th align="left">一句话</th>
  </tr>
  <tr>
    <td><b>文字PV</b><br><code>visualizer-kinetic</code></td>
    <td>逐字排版的整页 PV 编辑台，十二套风格；引擎升到 JIZURA 0.14.1，演出部件 1,717 个。样式设置面板里点「一键生成」就能按上次的勾选重出一版，走带条上还有一枚「一键导出」：点一下按当前设置直接导 MP4，按钮上走 1%→100%，第一次弹一次保存框、之后沿用上次目录。取不到当前歌曲的音频地址时会明确提示，不静默导无声片。</td>
  </tr>
  <tr>
    <td><b>提示词</b><br><code>visualizer-prompt</code></td>
    <td>一句一个小窗，逐词打字划下划线，唱到的词带残影飞出去，镜头跟着推近。</td>
  </tr>
  <tr>
    <td><b>MV 影院</b><br><code>kugou-mv-cinema</code></td>
    <td>进度条右侧多一枚「MV」，点开就地全屏看这首歌的 MV：画面铺满整窗，比例可切铺满 / 拉伸 / 适应，画质按平台可用档位自动降级，底部「换源」可在酷狗 / 网易云 / QQ 音乐 / B站之间换一支。B站这条带真实弹幕（滚动 / 顶部 / 底部、区域、透明度、字号、速度可调）、赞 / 币 / 收藏真实计数，按住「赞」1 秒是一键三连。影院开着时宿主音乐一直压着，退出才接着放。</td>
  </tr>
  <tr>
    <td><b>MV 下载</b><br><code>mv-export-button</code></td>
    <td>播放条底部胶囊里一枚通用下载键：任意歌词动画都能按当前画面导 MP4。七种比例：16:9、9:16 竖屏、4:3、3:4 竖屏、1:1、4:5 竖屏、21:9；1080P / 1440P / 4K × 30 / 60，受宿主导出上限 3840×2160 限制，9:16 最高 1080P，3:4 / 4:5 / 21:9 最高 1440P，不可用档位置灰。可按歌词句截取，范围默认当前句、也可选整首（整首第一次点会二次确认，长歌在宿主里逐帧截取会很慢）；导出期间按钮转圈并禁用，进度由 Folia 自己的导出状态显示。设置里只保留 ffmpeg 路径与默认比例；成品固定写入 Folia 默认的 Folia Exports 目录，不写任意路径。文字PV 激活时自动隐藏、让出位置。只做桌面端，本机 ffmpeg 合音。</td>
  </tr>
  <tr>
    <td><b>导出瘦身</b><br><code>export-shrink</code></td>
    <td>妙控窗「导出视频」录完、文件落稳后自动压一遍体积：只减体积，画面不变糊。实测落盘后 3.5 秒开始压，右下角浮卡显示百分比、进度条、已用与剩余时间，压完变绿弹一句结果。默认 libx264 CRF 18 重编画面、音频原样 copy，编完一次解码同时算 SSIM 与 PSNR，低于 0.98 或 45 dB 整份作废、原片分毫不动（1440p30 录制片 63.2 MB → 37.3 MB，省 41%，SSIM 0.9917 / PSNR 48.5 dB）；另有无损重封装，只换容器。新导出永远排在历史片前面。桌面端。</td>
  </tr>
  <tr>
    <td><b>歌词卡</b><br><code>lyric-card</code></td>
    <td>播放器面板多一个「歌词卡」标签：当前歌词排进一张图，三种画布 1080×1440 / 1080×1080 / 1920×1080，背景可选封面虚化或主题渐变，底部频段条读当前播放的频谱，右下署名默认 <code>baixiao</code>。点「保存 PNG」写进 <code>图片\Folia 歌词卡</code> 并直接定位到文件。封面由主进程下载转 data URL 回传，canvas 不会被跨域污染；歌词开头的「歌名 - 歌手」制作信息行自动跳过；断行中文按字、西文按词，不会把单词劈成两半。</td>
  </tr>
  <tr>
    <td><b>打拍</b><br><code>beat-tap</code></td>
    <td>上下左右四条轨，箭头拍点往下落，落到判定线时按对应方向键（或 A / S / W / D）判定，也可以直接点画面上的那条轨。像舞团那样一排彩色键帽就压在判定线下，按对了亮、按空了只弹个浅涟漪。重拍是带金边的大箭头。关键是方向键 —— 空格留给宿主播放 / 暂停。完美 ±60 ms 记 100 分、不错 ±120 ms 记 70、勉强 ±200 ms 记 40，连击累加、漏拍断连，歌尾结算准确率 / 最高连击 / 总分。面板底部一枚按钮可切回 1.0 的单键玩法（按 <b>J</b>，所有拍点按最近距离判定）。拍点直接读宿主已存的分析结果，模组不跑推理、零额外开销；最高分按歌曲存在模组自己的数据里。</td>
  </tr>
  <tr>
    <td><b>电台主播</b><br><code>radio-host</code></td>
    <td>换歌时像真电台那样念一段旁白：先读这首歌的歌词，认出场景、从词里挑一句原样念给你听，最后报歌名歌手，念的同时弹字幕。念的时候音乐按比例压下去（压到当前音量的几成可调），念完渐变抬回，350 ms 下、600 ms 上。声音只有一条路——小米 MiMo 神经语音：四款预置音色之外，还能写一段音色描述现造一把嗓子，再用一句「导演笔记」把腔调定成深夜电台女声；填了智谱 GLM 密钥（flash 免费额度），每首换歌都会真的去问「这首歌是怎么来的」，八种角度轮着写、带禁词与出口重复复查，问不到就退回两百多句内置语料，最近说过的句子不再说。没填密钥就只出字幕，不拿机械嗓子顶。从暂停接着放不算换歌。</td>
  </tr>
  <tr>
    <td><b>跟唱打分</b><br><code>sing-score</code></td>
    <td>拿麦克风给一段跟唱打 0–100 分：实时显示音名与频率（如 <code>G#3 · 204Hz</code>）、音高折线、当前歌词行与音量。自相关估基频 80–1000 Hz 并做抛物线插值细化；开始时先量 1.2 秒环境噪声定阈值，不同麦克风增益不用手调。判分三项加权：出声率 0.5 / 跟句率 0.3 / 稳定度 0.2——<b>不打音准</b>，模组拿不到旋律曲线，硬判就是编。最高分按歌曲存在模组数据里。外放会把音乐当成你在唱，必须戴耳机。</td>
  </tr>
  <tr>
    <td><b>启动即全屏</b><br><code>auto-fullscreen</code></td>
    <td>打开 Folia 就自动满屏：底下那条 Windows 任务栏、顶上那排窗口按钮都不再挡着画面。走的是宿主自己的全屏按钮，不改窗口设置、不联网；启动后只动作一次，自己退出全屏不会被顶回去。也可以在命令面板里随时切换（<code>auto-fullscreen-toggle</code> / <code>auto-fullscreen-enter</code>），设置里可关掉「启动时自动进」。</td>
  </tr>
  <tr>
    <td><b>A-B 循环</b><br><code>loop-range</code></td>
    <td>掐一段反复听：标好 A、B，播到 B 自动回 A，可设遍数自动停。练歌、跟唱、学外语、听 solo、调视觉效果都能用。区间按曲目记在本机，只调宿主的 seek，不改音频、不联网。按钮在播放条底部胶囊里，浮窗钉住不散，× 或 Esc 才关。</td>
  </tr>
  <tr>
    <td><b>跳过片头</b><br><code>intro-skip</code></td>
    <td>片头自动跳过 15 秒、片尾剩不到 N 秒提前切下一首、长音频记住上次听到哪儿下次接着放。三件事都只调宿主的 seek / next：不改音频文件、不跑音频分析、不联网。秒数与开关在「设置 → 模组 → 跳过片头」里调。</td>
  </tr>
</table>

文字PV 与提示词都不需要账号。文字PV 的编辑台整页内置在模组里，提示词的 Pixi 运行时打在 `stage/stage.js` 里；歌词、主题四色与字体由 Folia 推入。唯一的网络请求是向 `cdn.jsdmirror.cn` 取 Folia 同款衬线字体（Noto Serif SC）垫底。字体上两者走两条路：文字PV 1.1.0 起不再自带字体系统，直接跟随 Folia 的主题字体；提示词仍可在样式设置里自己选一份本机字体文件。MV 下载同样不需要账号，导出只在本机完成。三件播放侧的（启动即全屏、A-B 循环、跳过片头）完全离线，只调宿主自己的接口。

MV 影院按「换源」在各平台之间切换：酷狗、网易云、QQ 音乐走各自的公开网页端，B站走公开接口，并在本机起一个只放行 `*.bilivideo.com` 的小代理补 Referer。QQ / B站高清需要登录，登录只在模组自己开的窗口里扫码，凭证只落本机模组数据、不上传、不记日志；B站的赞 / 币 / 收藏 / 发弹幕只在你亲手点按钮时发生。不下载、不自动评论。

## 预览

<table>
  <tr>
    <td align="center" width="33%">
      <a href="visualizer-kinetic"><img src="https://gcore.jsdelivr.net/gh/baixiao0919/folia-visualizer-mods@main/visualizer-kinetic/preview.jpg" width="340" alt="文字PV"></a><br>
      <sub><b>文字PV</b> · <code>visualizer-kinetic</code><br>红色主题下的整页大字</sub>
    </td>
    <td align="center" width="33%">
      <a href="visualizer-prompt"><img src="https://gcore.jsdelivr.net/gh/baixiao0919/folia-visualizer-mods@main/visualizer-prompt/preview.jpg" width="340" alt="提示词"></a><br>
      <sub><b>提示词</b> · <code>visualizer-prompt</code><br>黑底星空里的逐词小窗</sub>
    </td>
    <td align="center" width="33%">
      <a href="kugou-mv-cinema"><img src="https://gcore.jsdelivr.net/gh/baixiao0919/folia-visualizer-mods@main/kugou-mv-cinema/preview.jpg" width="340" alt="MV 影院"></a><br>
      <sub><b>MV 影院</b> · <code>kugou-mv-cinema</code><br>全窗铺满的 MV，底部是换源、比例与画质</sub>
    </td>
  </tr>
</table>

<p align="center">
  <a href="mv-export-button"><img src="https://gcore.jsdelivr.net/gh/baixiao0919/folia-visualizer-mods@main/mv-export-button/preview.jpg" width="720" alt="MV 下载"></a><br>
  <sub><b>MV 下载</b> · <code>mv-export-button</code><br>播放条底部胶囊里的下载键与导出浮窗</sub>
</p>

<p align="center">
  <a href="export-shrink"><img src="https://gcore.jsdelivr.net/gh/baixiao0919/folia-visualizer-mods@main/export-shrink/preview.jpg" width="720" alt="导出瘦身"></a><br>
  <sub><b>导出瘦身</b> · <code>export-shrink</code><br>妙控窗导出完成后自动压缩，右下角浮卡显示进度</sub>
</p>

预览都是 Folia 实机运行截图（1280×720），就是各目录下的 `preview.jpg`。

<p align="center">
  <img src="https://gcore.jsdelivr.net/gh/baixiao0919/folia-visualizer-mods@99799c371ad5df3a55b809ad038c521856e17ef1/assets/hero-4new.jpg" width="100%" alt="新四件">
</p>

<table>
  <tr>
    <td align="center" width="50%">
      <a href="lyric-card"><img src="https://gcore.jsdelivr.net/gh/baixiao0919/folia-visualizer-mods@99799c371ad5df3a55b809ad038c521856e17ef1/lyric-card/preview.jpg" width="440" alt="歌词卡"></a><br>
      <sub><b>歌词卡</b> · <code>lyric-card</code><br>歌词排进竖版画布，右下署名，点一下存 PNG</sub>
    </td>
    <td align="center" width="50%">
      <a href="beat-tap"><img src="https://gcore.jsdelivr.net/gh/baixiao0919/folia-visualizer-mods@80d35c6f1e356f8a554901cb020fd9dc5e406ccd/beat-tap/preview.jpg" width="440" alt="打拍"></a><br>
      <sub><b>打拍</b> · <code>beat-tap</code><br>上下左右四轨下落，方向键踩拍，键帽就在判定线下</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <a href="radio-host"><img src="https://gcore.jsdelivr.net/gh/baixiao0919/folia-visualizer-mods@main/radio-host/preview.jpg" width="440" alt="电台主播"></a><br>
      <sub><b>电台主播</b> · <code>radio-host</code><br>换歌即报幕，说着话音乐自己压下去</sub>
    </td>
    <td align="center" width="50%">
      <a href="sing-score"><img src="https://gcore.jsdelivr.net/gh/baixiao0919/folia-visualizer-mods@99799c371ad5df3a55b809ad038c521856e17ef1/sing-score/preview.jpg" width="440" alt="跟唱打分"></a><br>
      <sub><b>跟唱打分</b> · <code>sing-score</code><br>读到 G#3 · 204Hz，音高折线与跟唱指数同屏</sub>
    </td>
  </tr>
</table>

## 三件播放侧的

<table>
  <tr>
    <td align="center" width="33%">
      <a href="auto-fullscreen"><img src="https://gcore.jsdelivr.net/gh/baixiao0919/folia-visualizer-mods@main/auto-fullscreen/preview.jpg" width="300" alt="启动即全屏"></a><br>
      <sub><b>启动即全屏</b> · <code>auto-fullscreen</code><br>设置页里的开关与两条命令</sub>
    </td>
    <td align="center" width="33%">
      <a href="loop-range"><img src="https://gcore.jsdelivr.net/gh/baixiao0919/folia-visualizer-mods@main/loop-range/preview.jpg" width="300" alt="A-B 循环"></a><br>
      <sub><b>A-B 循环</b> · <code>loop-range</code><br>标好 A / B 与遍数，循环播放</sub>
    </td>
    <td align="center" width="33%">
      <a href="intro-skip"><img src="https://gcore.jsdelivr.net/gh/baixiao0919/folia-visualizer-mods@main/intro-skip/preview.jpg" width="300" alt="跳过片头"></a><br>
      <sub><b>跳过片头</b> · <code>intro-skip</code><br>片头秒数、片尾提前切与续播开关</sub>
    </td>
  </tr>
</table>

## 安装

仓库不发 Release，版本用 tag 标记（`visualizer-kinetic-v*` / `visualizer-prompt-v*` / `kugou-mv-cinema-v*` / `mv-export-button-v*` / `export-shrink-v*` / `lyric-card-v*` / `beat-tap-v*` / `radio-host-v*` / `sing-score-v*` / `auto-fullscreen-v*` / `loop-range-v*` / `intro-skip-v*`，具体号看上方徽章），代码以 `main` 为准。

1. 拿包：市场收录通过后，在 Folia「设置 → 模组 → 市场」里直接装；收录前用页面右上「Code → Download ZIP」取整仓。
2. 装进去：把 `mod.json` 所在的整个目录复制到 `%APPDATA%\Folia\mods\`，或把打包好的 zip 直接拖进「设置 → 模组」面板。
3. 在「设置 → 模组」里逐个确认启用（内容摘要变了会要求确认一次）。
4. 播放页 → 歌词样式，选「文字PV」或「提示词」；MV 影院走播放页进度条右侧的「MV」按钮；MV 下载走播放条底部胶囊的下载键，导出前在模组设置里填一次 ffmpeg 路径、选默认比例。

## 用法

- **文字PV**：歌词样式面板里点「文字PV 操作台」是全屏编辑台，可以改字排、风格与时间轴，工程按歌曲自动保存，回到播放页即生效。面板里还有「一键生成」，不进操作台也能按上次的勾选项重新生成；播放条「播放MV」右边也注册了一枚同样的按钮，收起时一起收起。切到其它样式（如「提示词」）时播放条那一枚自动隐藏，切回来再出现。
- **提示词**：装好即用，字号、行距、镜头推近幅度等参数在样式设置面板里调。
- **MV 影院**：把鼠标移到走带条上，右侧「MV」按钮即出现（命令面板「看这首歌的 MV」同效）。进去点画面播放 / 暂停，←/→ 快退快进 5 秒，空格播放暂停，Esc 退出；鼠标不动 3 秒控件自动收起。底部胶囊切比例（铺满 / 拉伸 / 适应，记忆），右边那颗切画质。搜错了点「换源」：顶部一排平台（酷狗 / 网易云 / QQ 音乐 / B站），下面是同一首歌的候选，点一支就地换过去。B站高清与弹幕设置在弹幕条与画质菜单里。
- **MV 下载**：把鼠标移到走带条上，底部胶囊右侧出现下载键。点开选画面比例、分辨率和帧率；竖屏比例会标「竖屏」，能选到哪一档按宿主导出上限置灰。范围默认当前句，也可「从当前位置开始」或按「第几句到第几句」截取；整首导出会提示长歌较慢。浮窗是钉住的，鼠标移进去不会消失，按 × / Esc / 选分辨率才关。导出期间按钮转圈并禁用，进度由 Folia 自己的导出状态显示。文字PV 激活时这枚键自动隐藏，用文字PV 自己的下载键即可。

- **新四件的入口**：都挂在播放器面板的图标行里——返回播放器 → 展开歌曲卡片 → 卡片底部图标行，从左往右依次是歌词卡（<code>image</code>）、打拍（<code>drum</code>）、跟唱（<code>mic</code>）；电台主播不进图标行，装好启用后自动生效，参数在「设置 → 模组 → 电台主播」里调。
- **歌词卡**：切到「歌词卡」标签，选画布尺寸与背景，点「保存 PNG」。没有歌词时出「纯音乐，请欣赏」。
- **打拍**：切到「打拍」标签，开播后箭头拍点沿四条轨下落，落线时按 <b>↑ ↓ ← →</b>（或 <b>W A S D</b>）；懒得分轨就直接点画面上对应那条轨。这块开着时方向键只算判定，不会把歌快进 / 后退。想换回单键玩法，点面板底部那枚模式按钮，之后按 <b>J</b> 判定。想重来点画面右上角的重新开始。
- **跟唱打分**：切到「跟唱」标签，点「开始跟唱」，先静 1.2 秒让它量一次环境噪声，然后跟着唱；点「结束并结算」出分数。戴耳机，别外放。

## 歌词字体

**文字PV（1.1.0 起）**：模组不再带自己的字体系统——不选文件、不读宿主存储、不调安卓壳的原生接口。歌词字体一律跟随 Folia 的主题字体：在「设置 → 外观 / 主题」里换字体，播放页的文字跟着换。主题是衬线时用内置的 `Folia Noto Serif SC`，其余用主题给的具体族名；本机缺字时回落 `system-ui / Noto Sans CJK SC`。这是按模组市场维护者与 Folia Lite 作者的意见改的：字体归宿主管，模组只负责渲染。

**提示词**：样式设置面板里有「歌词字体」，可以选一份本机字体文件（`.ttf` / `.otf` / `.woff2`，上限 24 MB），模组把它存进自己的 `folium.storage`（键 `lyrics_font_file`，只记授权句柄、文件名与大小），下次进播放页自动还原。不选就跟随主题字体。两个模组都不去读 Folia 的私有歌词库（宿主那套「上传字体」在它自己的 IndexedDB 里，模组拿不到，也不该拿）。

衬线的兜底仍是 Folia 主程序同款 `Folia Noto Serif SC`，需要联网时从 `cdn.jsdmirror.cn` 取；提示词里选了字体文件就以选中的为准，不再请求它。MV 影院不涉及歌词字体。

## 目录

```
visualizer-kinetic/    文字PV：client.mjs 接入宿主，editorPage* 是整页编辑台，jizura/ 是引擎
visualizer-prompt/     提示词：client.mjs 注册样式，stage/ 是预构建的 Pixi 运行时
kugou-mv-cinema/       MV 影院：client.mjs 是全屏层，index.cjs 走主进程取四家片源与 B站弹幕 / 互动
mv-export-button/      MV 下载：client.mjs 是播放条按钮与浮窗，index.cjs 走主进程取音频、调 ffmpeg 合 MP4
export-shrink/         导出瘦身：client.mjs 是右下角浮卡与进度，index.cjs 盯导出目录、调 ffmpeg 压缩并校验 SSIM / PSNR
lyric-card/            歌词卡：client.mjs 注册面板标签与 canvas 出图，index.cjs 走主进程取封面、写 PNG 到「图片」目录
beat-tap/              打拍：client.mjs 注册面板标签，读宿主已存的拍点画四轨下落箭头并判分
radio-host/            电台主播：client.mjs 监听换歌，算场景挑词、调 MiMo 出声、调 GLM 讲来处，按比例闪避
sing-score/            跟唱打分：client.mjs 取麦克风、估基频、算跟唱指数
auto-fullscreen/       启动即全屏：client.mjs 启动后找宿主自己的全屏按钮点一次，只动作一次
loop-range/            A-B 循环：client.mjs 是播放条按钮与浮窗，按曲目记区间、到 B 回 A
intro-skip/            跳过片头：client.mjs 监听播放位置，跳片头 / 提前切歌 / 长音频续播
assets/                hero-4new.jpg 新四件头图、hero-3mods.jpg 旧头图、badges/ 徽章
```

## 第三方与许可

- 「文字PV」内置 [JIZURA](https://852wa.github.io/JIZURA/)（© 2026 hakoniwa，MIT）引擎与页面，来源与许可见 `visualizer-kinetic/THIRD_PARTY_NOTICES.md`。
- 「提示词」的渲染产物里含 PixiJS v8（MIT），见 `visualizer-prompt/THIRD_PARTY_NOTICES.md`。
- 「MV 影院」不含第三方库；片源来自酷狗 / 网易云 / QQ 音乐 / B站的公开网页端，版权归各平台与原版权方，模组只读调用、不缓存、不转存。
- 「MV 下载」不含第三方库；调用本机已有的 ffmpeg 合音，画面与音频都只留在本机。
- 「歌词卡」「打拍」「跟唱打分」不含第三方库：打分用 Web Audio 自己做自相关估频，画面全是 canvas 手绘。电台主播不含第三方库代码，语音走小米 MiMo 的公开接口、讲来处走智谱 GLM 的公开接口，密钥只进系统凭据库，不进仓库、不进模组数据文件。
- 「启动即全屏」「A-B 循环」「跳过片头」不含第三方库，也不联网：只调宿主自己的全屏按钮与 seek / next，设置与区间存在宿主本地。

- 桥接与接入代码以 MIT 发布，见 `LICENSE`。

## 图片

README 里的图都指向 jsDelivr 镜像（`gcore.jsdelivr.net`）；新四件的图按提交号固定版本，避免 CDN 缓存给旧图。`raw.githubusercontent.com` 在部分网络下不可达，直接用相对路径会显示不出来。图仍以仓库里的原文件为准。

## 免责声明

这几个模组是个人自用的第三方插件，不是 Folia 官方产物，与上游作者无从属关系；按 MIT「按原样提供」，使用与安装风险自负。仓库里不含账号、密钥或内网信息：MV 影院的登录凭证只写进宿主凭证库 `api.secrets`，不进仓库也不进模组的明文数据文件。除了向 CDN 拉取 Folia 同款衬线字体（与主程序同一来源）之外，MV 影院只向所选平台的公开网页端发歌名与歌手以搜索 MV，不发起其他网络请求。MV 下载只做桌面端，不打包 ffmpeg，导出只写入系统标准用户文件夹。跟唱打分只在你点「开始跟唱」时申请麦克风，音频在页面内实时算完即弃，不录音、不落盘、不上传；电台主播只在你填了密钥时，把歌名、歌手与引用的那句词发给语音与文本服务，不填就只用内置语料和字幕，一个请求都不发。



