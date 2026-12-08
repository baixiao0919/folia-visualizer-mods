/**
 * kugou-mv-cinema — 客户端入口（渲染进程，ESM）
 *
 * 一个按钮 + 一个全屏层，全部自绘，不碰宿主任何 DOM 结构：
 *
 *   · 进度条右侧 26px 的 MV 按钮，是唯一的常驻 UI；
 *   · 点了才去搜、才建 video 元素，退出就把视频源卸掉（不留后台流量）；
 *   · 全屏层挂在公开的 app.overlay 槽位，interactive 留 false，
 *     由自己的根节点开 pointer-events，关掉时 display:none，绝不吃点击；
 *   · 打开时暂停 Folia 的音乐，退出时接着放下去。
 *
 * 酷狗 MV 是单文件 mp4（带音轨），所以不需要 bili 那套 video/audio 双流校漂移，
 * 一个 <video> 就是全部。
 */

const label = (zh, en) => ({ 'zh-CN': zh, en });

/* ------------------------------------------------------------------ *
 * 图标
 * ------------------------------------------------------------------ */

const ICON_MV = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="5" width="20" height="14" rx="3"/><path d="M10 10.2v3.6l3.4-1.8z" fill="currentColor" stroke="none"/></svg>`;

const ICON_CLOSE = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>`;

const ICON_PLAY = `<svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.4v13.2c0 .7.8 1.1 1.4.7l10-6.6c.5-.4.5-1.1 0-1.4l-10-6.6C8.8 4.3 8 4.7 8 5.4z"/></svg>`;

const ICON_PAUSE = `<svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><rect x="6.5" y="5" width="4" height="14" rx="1.4"/><rect x="13.5" y="5" width="4" height="14" rx="1.4"/></svg>`;

const ICON_VOLUME = `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9.5h3.2L12 5.6v12.8L7.2 14.5H4z"/><path d="M15.6 9.2a4 4 0 010 5.6"/><path d="M18 6.6a7.6 7.6 0 010 10.8"/></svg>`;

const ICON_MUTED = `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9.5h3.2L12 5.6v12.8L7.2 14.5H4z"/><path d="M16.5 9.5l4.5 5M21 9.5l-4.5 5"/></svg>`;

const ICON_SWITCH = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 8.5h12.5"/><path d="M13.5 5.5l3 3-3 3"/><path d="M20 15.5H7.5"/><path d="M10.5 12.5l-3 3 3 3"/></svg>`;

/* ------------------------------------------------------------------ *
 * 样式（全部作用在自己这棵树上）
 * ------------------------------------------------------------------ */

const CSS = `
.kg-root{position:absolute;inset:0;box-sizing:border-box;background:#000;color:#fff;
  font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Helvetica Neue",Arial,sans-serif;
  pointer-events:auto;display:none;opacity:0;transition:opacity .2s ease;overflow:hidden;user-select:none}
.kg-root[data-open="1"]{display:block}
.kg-root[data-shown="1"]{opacity:1}
.kg-root *{box-sizing:border-box}

.kg-stage{position:absolute;inset:0;overflow:hidden;background:#000}
/* 片源若是 2.35:1 电影幅（酷狗 1080P 常见），像素里自带上下黑边；
   加载后由 autoFit 量出黑边占比，用 --kg-zoom 等比放大裁掉，真正做到填满 */
.kg-video{position:absolute;left:50%;top:50%;width:100%;height:100%;
  transform:translate(-50%,-50%) scale(var(--kg-zoom,1));
  object-fit:cover;background:#000;display:block}
/* 比例三档：铺满（等比放大裁边）/ 拉伸（不裁画面，拉满整屏）/ 适应（完整显示） */
.kg-stage[data-aspect="fit"] .kg-video{transform:translate(-50%,-50%);object-fit:contain}
.kg-stage[data-aspect="stretch"] .kg-video{
  width:100%;height:calc(100% * var(--kg-zoom,1));
  transform:translate(-50%,-50%);object-fit:fill}
.kg-root[data-ui="0"] .kg-top,.kg-root[data-ui="0"] .kg-bottom{opacity:0;pointer-events:none}
.kg-root[data-ui="0"]{cursor:none}

.kg-top{position:absolute;top:0;left:0;right:0;display:flex;align-items:flex-start;gap:13px;
  padding:20px 24px 44px;background:linear-gradient(to bottom,rgba(0,0,0,.66),rgba(0,0,0,.26) 62%,rgba(0,0,0,0));
  transition:opacity .26s ease}
.kg-meta{min-width:0;flex:1;padding-top:2px}
.kg-title{font-size:16px;font-weight:600;line-height:1.35;letter-spacing:.01em;
  text-shadow:0 1px 10px rgba(0,0,0,.55);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.kg-sub{display:flex;align-items:center;gap:8px;margin-top:6px;font-size:12px;color:rgba(255,255,255,.64);
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.kg-chip{flex:none;font-size:10px;font-weight:700;letter-spacing:.07em;padding:2px 6px;border-radius:5px;
  background:rgba(80,160,255,.18);color:#a9cfff;border:1px solid rgba(80,160,255,.3)}
.kg-chip.plain{background:rgba(255,255,255,.1);color:rgba(255,255,255,.72);border-color:rgba(255,255,255,.14)}

.kg-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;border:1px solid rgba(255,255,255,.12);
  background:rgba(255,255,255,.09);color:#fff;border-radius:9px;padding:0;cursor:pointer;
  backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);transition:background .16s,transform .12s,border-color .16s;
  font:inherit;font-size:12px}
.kg-btn:hover{background:rgba(255,255,255,.19);border-color:rgba(255,255,255,.24)}
.kg-btn:active{transform:scale(.95)}
.kg-btn[disabled]{opacity:.4;cursor:default}
.kg-btn.round{width:36px;height:36px;border-radius:50%;flex:none}
.kg-btn.square{width:34px;height:34px;border-radius:10px;flex:none}
.kg-btn.tall{height:30px;padding:0 11px;border-radius:8px}
.kg-btn.active{background:rgba(80,160,255,.2);border-color:rgba(80,160,255,.42);color:#bcd9ff}

.kg-bottom{position:absolute;left:0;right:0;bottom:0;padding:44px 22px 18px;
  background:linear-gradient(to top,rgba(0,0,0,.82),rgba(0,0,0,.42) 58%,rgba(0,0,0,0));
  transition:opacity .26s ease}
.kg-bar-row{display:flex;align-items:center;gap:12px}
.kg-bar-row .kg-bar-wrap{flex:1;padding:10px 2px}
.kg-bar-wrap{padding:12px 4px 8px;cursor:pointer}
.kg-bar{position:relative;height:4px;border-radius:2px;background:rgba(255,255,255,.18);transition:height .12s}
.kg-bar-wrap:hover .kg-bar{height:6px}
.kg-fill{position:absolute;left:0;top:0;bottom:0;width:0;border-radius:2px;background:#4aa3ff}
.kg-knob{position:absolute;top:50%;left:0;width:12px;height:12px;border-radius:50%;background:#fff;
  transform:translate(-50%,-50%) scale(.7);box-shadow:0 1px 5px rgba(0,0,0,.5);transition:transform .12s}
.kg-bar-wrap:hover .kg-knob{transform:translate(-50%,-50%) scale(1)}

.kg-row{display:flex;align-items:center;gap:12px}
.kg-time{font-size:12px;color:rgba(255,255,255,.62);font-variant-numeric:tabular-nums;letter-spacing:.02em;flex:none}
.kg-spacer{flex:1}
.kg-vol{display:flex;align-items:center;gap:8px}
.kg-vol-bar{position:relative;width:76px;height:4px;border-radius:2px;background:rgba(255,255,255,.18);cursor:pointer}
.kg-vol-fill{position:absolute;left:0;top:0;bottom:0;border-radius:2px;background:rgba(255,255,255,.72)}
.kg-select{appearance:none;border:1px solid rgba(255,255,255,.12);background:rgba(255,255,255,.09);
  color:#fff;font:inherit;font-size:12px;border-radius:8px;height:30px;padding:0 24px 0 10px;cursor:pointer;
  backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px)}
.kg-select option{background:#141414;color:#fff}
.kg-select:hover{background:rgba(255,255,255,.19)}

.kg-pill{position:relative;display:inline-flex;align-items:center;gap:7px;height:34px;padding:0 15px;border-radius:17px;
  border:1px solid rgba(255,255,255,.13);background:rgba(255,255,255,.1);color:#fff;font-size:13px;line-height:1;
  cursor:pointer;backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);transition:background .16s,border-color .16s;flex:none}
.kg-pill:hover{background:rgba(255,255,255,.2);border-color:rgba(255,255,255,.26)}
.kg-pill:active{transform:scale(.97)}
.kg-pill svg{opacity:.85;flex:none}
.kg-pill-select{padding-right:30px}
.kg-pill-text{font-variant-numeric:tabular-nums;letter-spacing:.02em}
.kg-pill-chev{position:absolute;right:12px;top:50%;width:9px;height:9px;margin-top:-6px;opacity:.7;pointer-events:none}
.kg-pill .kg-select{position:absolute;inset:0;width:100%;height:100%;opacity:0;border:0;padding:0;background:transparent;border-radius:17px}

/* 画面比例 */
.kg-aspect{cursor:pointer;user-select:none}
.kg-aspect-menu{position:absolute;right:0;bottom:calc(100% + 10px);min-width:132px;display:none;flex-direction:column;gap:2px;
  padding:6px;border-radius:14px;border:1px solid rgba(255,255,255,.12);background:rgba(20,20,22,.94);
  box-shadow:0 14px 36px rgba(0,0,0,.5)}
.kg-aspect[data-open="1"] .kg-aspect-menu{display:flex}
.kg-aspect-item{display:flex;align-items:center;justify-content:space-between;gap:14px;padding:8px 11px;border-radius:10px;
  font:inherit;font-size:13px;line-height:1.2;color:rgba(255,255,255,.74);background:none;border:0;cursor:pointer;
  text-align:left;white-space:nowrap}
.kg-aspect-item:hover{background:rgba(255,255,255,.1);color:#fff}
.kg-aspect-item[data-active="1"]{background:rgba(255,255,255,.15);color:#fff}
.kg-aspect-tick{font-size:11px;opacity:0}
.kg-aspect-item[data-active="1"] .kg-aspect-tick{opacity:.9}

.kg-loading{position:absolute;inset:0;display:none;align-items:center;justify-content:center;flex-direction:column;gap:14px;
  background:rgba(0,0,0,.55);font-size:13px;color:rgba(255,255,255,.78);z-index:3}
.kg-loading[data-on="1"]{display:flex}
.kg-spin{width:26px;height:26px;border-radius:50%;border:2px solid rgba(255,255,255,.16);
  border-top-color:#4aa3ff;animation:kg-spin .8s linear infinite}
@keyframes kg-spin{to{transform:rotate(360deg)}}

.kg-drawer{position:absolute;top:0;right:0;bottom:0;width:340px;max-width:78vw;background:rgba(16,16,18,.94);
  border-left:1px solid rgba(255,255,255,.08);backdrop-filter:blur(18px);-webkit-backdrop-filter:blur(18px);
  transform:translateX(100%);transition:transform .24s ease;display:flex;flex-direction:column;z-index:4}
.kg-drawer[data-open="1"]{transform:translateX(0)}
.kg-drawer-head{display:flex;align-items:center;justify-content:space-between;padding:42px 16px 12px;
  font-size:13px;color:rgba(255,255,255,.8);border-bottom:1px solid rgba(255,255,255,.07)}
.kg-drawer-list{flex:1;overflow-y:auto;padding:8px}
.kg-drawer-list::-webkit-scrollbar{width:8px}
.kg-drawer-list::-webkit-scrollbar-thumb{background:rgba(255,255,255,.16);border-radius:4px}
.kg-item{display:flex;gap:10px;align-items:center;padding:8px;border-radius:10px;cursor:pointer}
.kg-item:hover{background:rgba(255,255,255,.07)}
.kg-item[data-active="1"]{background:rgba(80,160,255,.16)}
.kg-item-cover{width:74px;height:42px;border-radius:6px;object-fit:cover;background:#222;flex:none}
.kg-item-meta{min-width:0;flex:1}
.kg-item-title{font-size:12.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.kg-item-sub{font-size:11px;color:rgba(255,255,255,.5);margin-top:3px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.kg-empty{padding:26px 16px;font-size:12px;color:rgba(255,255,255,.5);line-height:1.7}
`;

/* ------------------------------------------------------------------ *
 * 小工具
 * ------------------------------------------------------------------ */

function fmtTime(sec) {
  const value = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(value / 3600);
  const m = Math.floor((value % 3600) / 60);
  const s = value % 60;
  const mm = h ? String(m).padStart(2, '0') : String(m);
  return `${h ? `${h}:` : ''}${mm}:${String(s).padStart(2, '0')}`;
}

const norm = (text) =>
  String(text || '')
    .toLowerCase()
    .replace(/[\s·・\-_/（）()【】\[\]「」《》]/g, '');

export default function activate(folium) {
  /* ---------------------------------------------------------------- *
   * 状态
   * ---------------------------------------------------------------- */

  const state = {
    open: false,
    loading: false,
    song: null,
    mv: null,
    streams: [],
    level: 0,
    candidates: [],
    drawerOpen: false,
    pausedHost: false,
    volume: 1,
    muted: false,
    aspect: 'fill',
    zoom: 1,
    uiVisible: true,
  };

  const ASPECTS = [
    { id: 'fill', label: '铺满', tip: '等比放大填满整屏，多出来的边缘会被裁掉' },
    { id: 'stretch', label: '拉伸', tip: '拉满整屏，画面一点不裁，比例会略变形' },
    { id: 'fit', label: '适应', tip: '整幅画面完整显示，可能留黑边' },
  ];

  let hideTimer = 0;
  let hostGuard = 0;
  let seekDragging = false;
  let disposed = false;

  /* ---------------------------------------------------------------- *
   * 宿主读取
   * ---------------------------------------------------------------- */

  function playbackState() {
    try {
      const playback = folium.playback;
      if (!playback || typeof playback.getState !== 'function') return null;
      const value = playback.getState();
      return value && typeof value === 'object' ? value : null;
    } catch {
      return null;
    }
  }

  // 只用公开 API：folium.playback.getState() 的 song。
  // 不再碰 folium.internals（Folium 2 起移除，1.x 也会报“用了旧写法”）。
  function currentSong() {
    const live = playbackState();
    const song = (live && live.song) || null;
    if (!song) return null;

    const title = String(song.title || song.name || '').trim();
    if (!title) return null;

    const artists = Array.isArray(song.artists) ? song.artists : [];
    const artist =
      artists
        .map((item) => (typeof item === 'string' ? item : item && (item.name || item.title)) || '')
        .filter(Boolean)
        .join(' / ') ||
      String(song.artist || '').trim();

    let durationSec = 0;
    const ms = Number(song.durationMs || 0);
    const sec = Number(song.duration || 0);
    if (ms > 0) durationSec = ms / 1000;
    else if (sec > 0) durationSec = sec;

    return {
      title,
      artist,
      durationSec,
      key: `${norm(title)}|${norm(artist)}`,
    };
  }

  function hostIsPlaying() {
    const value = playbackState();
    return Boolean(value && String(value.state) === 'playing');
  }

  function pauseHost() {
    state.pausedHost = false;
    if (!hostIsPlaying()) return;
    try {
      folium.playback.pause();
      state.pausedHost = true;
    } catch {
      state.pausedHost = false;
    }
  }

  function resumeHost() {
    if (!state.pausedHost) return;
    state.pausedHost = false;
    try {
      folium.playback.play();
    } catch {
      /* 恢复不了就算了，用户按一下播放键一样 */
    }
  }

  /* 影院开着的时候宿主音乐必须一直停着：
     空格可能被宿主快捷键接走、视频暂停时宿主也可能自己恢复，
     所以除了事件里压一次，还要低频兜底检查，退出时才放开。 */
  function guardHost(force = false) {
    if (!state.open) return;
    if (!force && !hostIsPlaying()) return;
    try {
      folium.playback.pause();
      state.pausedHost = true;
    } catch {
      /* ignore */
    }
  }

  function startHostGuard() {
    stopHostGuard();
    hostGuard = setInterval(() => guardHost(), 800);
  }

  function stopHostGuard() {
    if (hostGuard) {
      clearInterval(hostGuard);
      hostGuard = 0;
    }
  }

  /* ---------------------------------------------------------------- *
   * DOM
   * ---------------------------------------------------------------- */

  const root = document.createElement('div');
  root.className = 'kg-root';
  root.setAttribute('data-open', '0');

  const style = document.createElement('style');
  style.textContent = CSS;
  root.appendChild(style);

  const stage = document.createElement('div');
  stage.className = 'kg-stage';
  const video = document.createElement('video');
  video.className = 'kg-video';
  video.playsInline = true;
  video.preload = 'auto';
  stage.appendChild(video);
  root.appendChild(stage);

  // 顶部
  const top = document.createElement('div');
  top.className = 'kg-top';

  const meta = document.createElement('div');
  meta.className = 'kg-meta';
  const titleEl = document.createElement('div');
  titleEl.className = 'kg-title';
  const sub = document.createElement('div');
  sub.className = 'kg-sub';
  const singerEl = document.createElement('span');
  singerEl.className = 'kg-singer';
  const chipQuality = document.createElement('span');
  chipQuality.className = 'kg-chip';
  const chipSource = document.createElement('span');
  chipSource.className = 'kg-chip plain';
  chipSource.textContent = '酷狗';
  sub.append(singerEl, chipQuality, chipSource);
  meta.append(titleEl, sub);

  const actions = document.createElement('div');
  actions.style.cssText = 'display:flex;gap:12px;flex:none;padding-top:1px';
  const switchBtn = document.createElement('button');
  switchBtn.type = 'button';
  switchBtn.className = 'kg-pill';
  switchBtn.title = '换一支 MV';
  switchBtn.innerHTML = `${ICON_SWITCH}<span>换源</span>`;
  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'kg-btn square';
  closeBtn.title = '退出影院（Esc）';
  closeBtn.innerHTML = ICON_CLOSE;
  actions.append(closeBtn);
  top.append(meta, actions);
  root.appendChild(top);

  // 底部
  const bottom = document.createElement('div');
  bottom.className = 'kg-bottom';

  const barWrap = document.createElement('div');
  barWrap.className = 'kg-bar-wrap';
  const bar = document.createElement('div');
  bar.className = 'kg-bar';
  const fill = document.createElement('div');
  fill.className = 'kg-fill';
  const knob = document.createElement('div');
  knob.className = 'kg-knob';
  bar.append(fill, knob);
  barWrap.appendChild(bar);

  // 进度行：左当前时间 · 进度条 · 右总时长
  const barRow = document.createElement('div');
  barRow.className = 'kg-bar-row';
  const timeCur = document.createElement('span');
  timeCur.className = 'kg-time';
  timeCur.textContent = '0:00';
  const timeDur = document.createElement('span');
  timeDur.className = 'kg-time';
  timeDur.textContent = '0:00';
  barRow.append(timeCur, barWrap, timeDur);

  // 动作行：左 播放 + 音量 · 右 换源 + 画质
  const row = document.createElement('div');
  row.className = 'kg-row';

  const playBtn = document.createElement('button');
  playBtn.type = 'button';
  playBtn.className = 'kg-btn round';
  playBtn.title = '播放/暂停（空格）';
  playBtn.innerHTML = ICON_PLAY;

  const spacer = document.createElement('div');
  spacer.className = 'kg-spacer';

  const volWrap = document.createElement('div');
  volWrap.className = 'kg-vol';
  const muteBtn = document.createElement('button');
  muteBtn.type = 'button';
  muteBtn.className = 'kg-btn square';
  muteBtn.title = '静音';
  muteBtn.innerHTML = ICON_VOLUME;
  const volBar = document.createElement('div');
  volBar.className = 'kg-vol-bar';
  const volFill = document.createElement('div');
  volFill.className = 'kg-vol-fill';
  volFill.style.width = '100%';
  volBar.appendChild(volFill);
  volWrap.append(muteBtn, volBar);

  const qualityPill = document.createElement('div');
  qualityPill.className = 'kg-pill kg-pill-select';
  qualityPill.title = '画质';
  const qualityText = document.createElement('span');
  qualityText.className = 'kg-pill-text';
  qualityText.textContent = '画质';
  const chev = document.createElement('span');
  chev.className = 'kg-pill-chev';
  chev.innerHTML = `<svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" style="width:9px;height:9px"><path d="M5 9l7 7 7-7"/></svg>`;
  const select = document.createElement('select');
  select.className = 'kg-select';
  select.title = '画质';
  qualityPill.append(qualityText, chev, select);

  // 画面比例
  const aspectBtn = document.createElement('div');
  aspectBtn.className = 'kg-pill kg-aspect kg-pill-select';
  aspectBtn.title = '画面比例';
  aspectBtn.tabIndex = 0;
  const aspectText = document.createElement('span');
  aspectText.className = 'kg-pill-text';
  aspectText.textContent = '铺满';
  const aspectChev = chev.cloneNode(true);
  const aspectMenu = document.createElement('div');
  aspectMenu.className = 'kg-aspect-menu';
  const aspectItems = ASPECTS.map((item) => {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = 'kg-aspect-item';
    el.dataset.aspect = item.id;
    el.title = item.tip;
    const label = document.createElement('span');
    label.textContent = item.label;
    const tick = document.createElement('span');
    tick.className = 'kg-aspect-tick';
    tick.textContent = '✓';
    el.append(label, tick);
    el.addEventListener('click', (event) => {
      event.stopPropagation();
      closeAspectMenu();
      setAspect(item.id);
    });
    aspectMenu.append(el);
    return el;
  });
  aspectBtn.append(aspectText, aspectChev, aspectMenu);
  aspectBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    const wasOpen = aspectBtn.dataset.open === '1';
    closeAspectMenu();
    if (!wasOpen) {
      aspectBtn.dataset.open = '1';
      showUi();
    }
  });
  root.addEventListener(
    'pointerdown',
    (event) => {
      if (!aspectBtn.contains(event.target)) closeAspectMenu();
    },
    true
  );

  row.append(playBtn, volWrap, spacer, switchBtn, aspectBtn, qualityPill);
  bottom.append(barRow, row);
  root.appendChild(bottom);

  // 加载层
  const loadingBox = document.createElement('div');
  loadingBox.className = 'kg-loading';
  const spin = document.createElement('div');
  spin.className = 'kg-spin';
  const loadingText = document.createElement('div');
  loadingText.textContent = '正在找这支 MV…';
  loadingBox.append(spin, loadingText);
  root.appendChild(loadingBox);

  // 换源抽屉
  const drawer = document.createElement('div');
  drawer.className = 'kg-drawer';
  const drawerHead = document.createElement('div');
  drawerHead.className = 'kg-drawer-head';
  const drawerTitle = document.createElement('span');
  drawerTitle.textContent = '换一支 MV';
  const drawerClose = document.createElement('button');
  drawerClose.type = 'button';
  drawerClose.className = 'kg-btn square';
  drawerClose.innerHTML = ICON_CLOSE;
  drawerHead.append(drawerTitle, drawerClose);
  const drawerList = document.createElement('div');
  drawerList.className = 'kg-drawer-list';
  drawer.append(drawerHead, drawerList);
  root.appendChild(drawer);

  /* ---------------------------------------------------------------- *
   * 画面比例
   * ---------------------------------------------------------------- */

  function closeAspectMenu() {
    aspectBtn.dataset.open = '0';
  }

  function applyAspect() {
    stage.dataset.aspect = state.aspect;
    stage.style.setProperty('--kg-zoom', String(state.zoom || 1));
    const current = ASPECTS.find((item) => item.id === state.aspect);
    aspectText.textContent = current ? current.label : '铺满';
    aspectItems.forEach((el) => {
      el.dataset.active = el.dataset.aspect === state.aspect ? '1' : '0';
    });
  }

  function setAspect(id, remember = true) {
    if (!ASPECTS.some((item) => item.id === id)) return;
    state.aspect = id;
    applyAspect();
    if (remember) Promise.resolve(folium.storage.set('aspect', id)).catch(() => {});
    showUi();
  }

  function loadAspect() {
    Promise.resolve(folium.storage.get('aspect'))
      .then((value) => {
        if (!value || !ASPECTS.some((item) => item.id === value)) return;
        state.aspect = value;
        applyAspect();
      })
      .catch(() => {});
  }

  applyAspect();

  /* ---------------------------------------------------------------- *
   * 音量
   * ---------------------------------------------------------------- */

  const VOLUME_KEY = 'volume';

  function applyVolume() {
    video.volume = state.muted ? 0 : state.volume;
    muteBtn.innerHTML = state.muted || state.volume <= 0.001 ? ICON_MUTED : ICON_VOLUME;
    volFill.style.width = `${(state.muted ? 0 : state.volume) * 100}%`;
  }

  function loadVolume() {
    Promise.resolve(folium.storage.get(VOLUME_KEY))
      .then((value) => {
        if (value === null || value === undefined || value === '') return;
        const n = Number(value);
        if (Number.isFinite(n) && n >= 0 && n <= 1) {
          state.volume = n;
          applyVolume();
        }
      })
      .catch(() => {});
  }

  function saveVolume() {
    Promise.resolve(folium.storage.set(VOLUME_KEY, state.volume)).catch(() => {});
  }

  /* ---------------------------------------------------------------- *
   * 进度条
   * ---------------------------------------------------------------- */

  function duration() {
    return Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
  }

  function renderProgress() {
    const total = duration();
    const current = Number(video.currentTime) || 0;
    const ratio = total > 0 ? Math.min(1, current / total) : 0;
    fill.style.width = `${ratio * 100}%`;
    knob.style.left = `${ratio * 100}%`;
    timeCur.textContent = fmtTime(current);
    timeDur.textContent = fmtTime(total);
  }

  function seekToRatio(ratio) {
    const total = duration();
    if (total <= 0) return;
    video.currentTime = Math.max(0, Math.min(total - 0.05, total * Math.max(0, Math.min(1, ratio))));
    renderProgress();
  }

  function ratioFromEvent(event) {
    const rect = bar.getBoundingClientRect();
    if (!rect.width) return 0;
    return (event.clientX - rect.left) / rect.width;
  }

  barWrap.addEventListener('pointerdown', (event) => {
    seekDragging = true;
    barWrap.setPointerCapture(event.pointerId);
    seekToRatio(ratioFromEvent(event));
  });
  barWrap.addEventListener('pointermove', (event) => {
    if (!seekDragging) return;
    seekToRatio(ratioFromEvent(event));
  });
  barWrap.addEventListener('pointerup', (event) => {
    seekDragging = false;
    try {
      barWrap.releasePointerCapture(event.pointerId);
    } catch {
      /* ignore */
    }
  });
  barWrap.addEventListener('pointercancel', () => {
    seekDragging = false;
  });

  /* ---------------------------------------------------------------- *
   * 音量交互
   * ---------------------------------------------------------------- */

  let volDragging = false;

  function volFromEvent(event) {
    const rect = volBar.getBoundingClientRect();
    if (!rect.width) return state.volume;
    return Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
  }

  volBar.addEventListener('pointerdown', (event) => {
    volDragging = true;
    volBar.setPointerCapture(event.pointerId);
    state.volume = volFromEvent(event);
    state.muted = false;
    applyVolume();
    saveVolume();
  });
  volBar.addEventListener('pointermove', (event) => {
    if (!volDragging) return;
    state.volume = volFromEvent(event);
    state.muted = false;
    applyVolume();
  });
  volBar.addEventListener('pointerup', (event) => {
    volDragging = false;
    try {
      volBar.releasePointerCapture(event.pointerId);
    } catch {
      /* ignore */
    }
    saveVolume();
  });

  muteBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    state.muted = !state.muted;
    applyVolume();
  });

  /* ---------------------------------------------------------------- *
   * 播放控制
   * ---------------------------------------------------------------- */

  function syncPlayIcon() {
    playBtn.innerHTML = video.paused ? ICON_PLAY : ICON_PAUSE;
  }

  function togglePlay() {
    if (!state.open) return;
    if (video.paused) {
      const attempt = video.play();
      if (attempt && typeof attempt.catch === 'function') {
        attempt.catch(() => {
          // 链接过期（酷狗直链带时间戳）：重新取一次流，保持进度
          reResolve();
        });
      }
    } else {
      video.pause();
    }
    showUi();
  }

  playBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    togglePlay();
  });

  video.addEventListener('click', () => togglePlay());
  video.addEventListener('play', () => {
    syncPlayIcon();
    guardHost();
  });
  video.addEventListener('pause', () => {
    syncPlayIcon();
    guardHost();
  });
  video.addEventListener('timeupdate', renderProgress);
  video.addEventListener('loadedmetadata', renderProgress);
  video.addEventListener('error', () => {
    if (state.loading) return;
    if (!state.open) return;
    // 流断了（大概率是临时直链过期）→ 自动重取一次
    loadingText.textContent = '链接过期了，正在重新取流…';
    reResolve();
  });

  /* ---------------------------------------------------------------- *
   * 控件显隐
   * ---------------------------------------------------------------- */

  function showUi() {
    state.uiVisible = true;
    root.setAttribute('data-ui', '1');
    if (hideTimer) clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      if (!state.open) return;
      if (state.drawerOpen) return;
      if (video.paused) return;
      if (seekDragging || volDragging) return;
      state.uiVisible = false;
      root.setAttribute('data-ui', '0');
    }, 3000);
  }

  root.addEventListener('mousemove', () => {
    if (!state.open) return;
    if (!state.uiVisible) {
      // 已经隐藏时，只在竖条区域立刻显示；画面中间先晃一下就出来
      showUi();
      return;
    }
    showUi();
  });

  /* ---------------------------------------------------------------- *
   * 画质
   * ---------------------------------------------------------------- */

  function levelLabel(level) {
    return ({ 1: '360P', 2: '480P', 3: '720P', 4: '1080P', 5: '2K' })[level] || `${level}P`;
  }

  function renderSelect() {
    select.innerHTML = '';
    for (const stream of state.streams) {
      const option = document.createElement('option');
      option.value = String(stream.level);
      option.textContent = stream.label || levelLabel(stream.level);
      select.appendChild(option);
    }
    select.value = String(state.level);
    select.disabled = state.streams.length <= 1;
  }

  function pickStream(level) {
    const stream =
      state.streams.find((item) => item.level === Number(level)) ||
      state.streams[state.streams.length - 1];
    return stream || null;
  }

  /* 量片源自带的上下黑边，返回需要的放大倍数（1 = 无黑边，不放大） */
  function measureLetterbox() {
    if (!video.videoWidth || !video.videoHeight) return 0;
    try {
      const W = 128;
      const H = 72;
      const canvas = document.createElement('canvas');
      canvas.width = W;
      canvas.height = H;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(video, 0, 0, W, H);
      const data = ctx.getImageData(0, 0, W, H).data;
      const blackRow = (y) => {
        let peak = 0;
        for (let x = 0; x < W; x += 1) {
          const i = (y * W + x) * 4;
          const lum = Math.max(data[i], data[i + 1], data[i + 2]);
          if (lum > peak) peak = lum;
        }
        return peak <= 12;
      };
      let top = 0;
      while (top < H - 1 && blackRow(top)) top += 1;
      let bottom = H - 1;
      while (bottom > 0 && blackRow(bottom)) bottom -= 1;
      const ratio = (bottom - top + 1) / H;
      if (ratio >= 0.97) return 1;
      if (ratio <= 0.4) return 0;
      return Math.min(1 / ratio, 2.2);
    } catch {
      return 0;
    }
  }

  function autoFit() {
    const wait = () => {
      if (video.paused || !Number.isFinite(video.currentTime) || video.currentTime < 0.4) {
        setTimeout(wait, 400);
        return;
      }
      const zooms = [];
      const go = (i) => {
        const zoom = measureLetterbox();
        if (zoom) zooms.push(zoom);
        if (i < 2) {
          setTimeout(() => go(i + 1), 500);
          return;
        }
        if (!zooms.length) return;
        zooms.sort((a, b) => a - b);
        const picked = zooms[Math.floor(zooms.length / 2)];
        state.zoom = Math.min(picked, 1.36);
        applyAspect();
      };
      go(0);
    };
    setTimeout(wait, 400);
  }

  function applyStream(level, keepTime = true, autoPlay = null) {
    const stream = pickStream(level);
    if (!stream) return;
    const keep = keepTime && Number.isFinite(video.currentTime) ? video.currentTime : 0;
    const wasPlaying = autoPlay === null ? !video.paused : Boolean(autoPlay);

    state.level = stream.level;
    video.src = stream.url;
    video.load();
    const qualityLabel = stream.label || levelLabel(stream.level);
    chipQuality.textContent = qualityLabel;
    qualityText.textContent = qualityLabel;
    renderSelect();

    const onReady = () => {
      video.removeEventListener('loadedmetadata', onReady);
      if (keep > 0) {
        try {
          video.currentTime = Math.min(keep, (video.duration || keep) - 0.2);
        } catch {
          /* ignore */
        }
      }
      if (wasPlaying) {
        const attempt = video.play();
        if (attempt && typeof attempt.catch === 'function') attempt.catch(() => {});
      }
      renderProgress();
      autoFit();
    };
    video.addEventListener('loadedmetadata', onReady);
  }

  select.addEventListener('change', () => {
    applyStream(Number(select.value));
    showUi();
  });

  /* ---------------------------------------------------------------- *
   * 换源抽屉
   * ---------------------------------------------------------------- */

  function renderCandidates() {
    drawerList.innerHTML = '';
    if (!state.candidates.length) {
      const empty = document.createElement('div');
      empty.className = 'kg-empty';
      empty.textContent = '没有搜到别的 MV 了。';
      drawerList.appendChild(empty);
      return;
    }
    for (const item of state.candidates) {
      const rowEl = document.createElement('div');
      rowEl.className = 'kg-item';
      if (state.mv && state.mv.hash === item.hash) rowEl.setAttribute('data-active', '1');

      const cover = document.createElement('img');
      cover.className = 'kg-item-cover';
      cover.loading = 'lazy';
      cover.alt = '';
      if (item.cover) cover.src = item.cover;
      const metaEl = document.createElement('div');
      metaEl.className = 'kg-item-meta';
      const nameEl = document.createElement('div');
      nameEl.className = 'kg-item-title';
      nameEl.textContent = item.name || '（无标题）';
      const subEl = document.createElement('div');
      subEl.className = 'kg-item-sub';
      subEl.textContent = [item.singer, fmtTime(item.durationSec)].filter(Boolean).join(' · ');
      metaEl.append(nameEl, subEl);
      rowEl.append(cover, metaEl);

      rowEl.addEventListener('click', () => {
        state.candidates = state.candidates;
        switchTo(item);
      });
      drawerList.appendChild(rowEl);
    }
  }

  function openDrawer() {
    state.drawerOpen = true;
    drawer.setAttribute('data-open', '1');
    root.setAttribute('data-ui', '1');
    renderCandidates();
  }

  function closeDrawer() {
    state.drawerOpen = false;
    drawer.setAttribute('data-open', '0');
    showUi();
  }

  switchBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    if (state.drawerOpen) closeDrawer();
    else openDrawer();
  });
  drawerClose.addEventListener('click', (event) => {
    event.stopPropagation();
    closeDrawer();
  });

  /* ---------------------------------------------------------------- *
   * 开合
   * ---------------------------------------------------------------- */

  function setLoading(on, text) {
    state.loading = Boolean(on);
    loadingBox.setAttribute('data-on', on ? '1' : '0');
    if (text) loadingText.textContent = text;
  }

  function applyMv(payload) {
    state.mv = payload.mv || null;
    state.streams = Array.isArray(payload.streams) ? payload.streams : [];
    titleEl.textContent = (state.mv && state.mv.name) || 'MV';
    singerEl.textContent = (state.mv && state.mv.singer) || '';
    if (Array.isArray(payload.candidates) && payload.candidates.length) {
      state.candidates = payload.candidates;
    }
    if (!state.streams.length) {
      setLoading(false);
      loadingBox.setAttribute('data-on', '1');
      loadingText.textContent = '这支 MV 没有可用画质';
      return;
    }
    // 默认挑最高档；实测 1080P 免费档最常见，2K 偶尔有
    const best = state.streams[state.streams.length - 1];
    applyStream(best.level, false, true);
    setLoading(false);
    state.uiVisible = true;
    root.setAttribute('data-ui', '1');
    showUi();
  }

  async function resolveCurrentSong() {
    const song = currentSong();
    if (!song) {
      setLoading(false);
      loadingText.textContent = '现在没有正在播放的歌';
      loadingBox.setAttribute('data-on', '1');
      return;
    }
    state.song = song;
    titleEl.textContent = song.title;
    singerEl.textContent = song.artist;
    chipQuality.textContent = '';
    setLoading(true, `正在找《${song.title}》的 MV…`);

    let result;
    try {
      result = await folium.rpc.call('resolveBySong', {
        title: song.title,
        artist: song.artist,
        durationSec: song.durationSec,
      });
    } catch (err) {
      setLoading(false);
      loadingText.textContent = `搜不到：${String((err && err.message) || err)}`;
      loadingBox.setAttribute('data-on', '1');
      return;
    }
    if (!result || !result.ok) {
      setLoading(false);
      loadingText.textContent = (result && result.error) || '没找到这支 MV';
      loadingBox.setAttribute('data-on', '1');
      return;
    }
    applyMv(result);
  }

  async function reResolve() {
    if (!state.open || state.loading) return;
    if (!state.mv || !state.mv.hash) {
      await resolveCurrentSong();
      return;
    }
    setLoading(true, '正在重新取流…');
    try {
      const result = await folium.rpc.call('resolveByHash', { hash: state.mv.hash });
      if (result && result.ok) {
        const keep = Number(video.currentTime) || 0;
        state.streams = result.streams;
        const target = state.streams.some((s) => s.level === state.level) ? state.level : state.streams[state.streams.length - 1].level;
        state.level = target;
        const stream = pickStream(target);
        video.src = stream.url;
        video.load();
        video.addEventListener('loadedmetadata', function once() {
          video.removeEventListener('loadedmetadata', once);
          if (keep > 0) video.currentTime = Math.min(keep, (video.duration || keep) - 0.2);
          const attempt = video.play();
          if (attempt && typeof attempt.catch === 'function') attempt.catch(() => {});
          renderProgress();
        });
      } else {
        loadingText.textContent = (result && result.error) || '重新取流失败';
        loadingBox.setAttribute('data-on', '1');
      }
    } catch (err) {
      loadingText.textContent = `重新取流失败：${String((err && err.message) || err)}`;
      loadingBox.setAttribute('data-on', '1');
    } finally {
      setLoading(false);
    }
  }

  async function switchTo(candidate) {
    setLoading(true, `正在切到《${candidate.name}》…`);
    try {
      const result = await folium.rpc.call('resolveByHash', { hash: candidate.hash });
      if (!result || !result.ok) {
        setLoading(false);
        loadingText.textContent = (result && result.error) || '切不过去';
        loadingBox.setAttribute('data-on', '1');
        return;
      }
      state.level = 0;
      closeDrawer();
      applyMv(result);
    } catch (err) {
      setLoading(false);
      loadingText.textContent = String((err && err.message) || err);
      loadingBox.setAttribute('data-on', '1');
    }
  }

  function open() {
    if (!currentSong()) return;
    state.open = true;
    root.setAttribute('data-open', '1');
    requestAnimationFrame(() => root.setAttribute('data-shown', '1'));
    pauseHost();
    applyVolume();
    loadAspect();
    startHostGuard();
    resolveCurrentSong();
  }

  function close(resume = true) {
    state.open = false;
    if (hideTimer) {
      clearTimeout(hideTimer);
      hideTimer = 0;
    }
    closeDrawer();
    closeAspectMenu();
    stopHostGuard();
    try {
      video.pause();
    } catch {
      /* ignore */
    }
    // 卸流：不留后台下载
    video.removeAttribute('src');
    video.load();
    root.setAttribute('data-shown', '0');
    root.setAttribute('data-open', '0');
    setLoading(false);
    state.mv = null;
    state.streams = [];
    state.level = 0;
    if (resume) resumeHost();
  }

  closeBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    close(true);
  });

  /* ---------------------------------------------------------------- *
   * 键盘
   * ---------------------------------------------------------------- */

  function onKeyDown(event) {
    if (!state.open) return;
    const key = event.key;
    if (key === 'Escape') {
      event.preventDefault();
      if (state.drawerOpen) closeDrawer();
      else close(true);
      return;
    }
    if (state.drawerOpen) return;
    if (key === ' ') {
      event.preventDefault();
      togglePlay();
      return;
    }
    if (key === 'ArrowLeft' || key === 'ArrowRight') {
      event.preventDefault();
      const delta = key === 'ArrowLeft' ? -5 : 5;
      const total = duration();
      if (total > 0) {
        video.currentTime = Math.max(0, Math.min(total - 0.1, video.currentTime + delta));
        renderProgress();
        showUi();
      }
    }
  }

  document.addEventListener('keydown', onKeyDown);

  /* ---------------------------------------------------------------- *
   * 注册
   * ---------------------------------------------------------------- */

  const disposeButton = folium.registries.progressButtons.register({
    id: 'open-kugou-cinema',
    slot: 'progress.trailing',
    order: 380,
    hideWhenCollapsed: true,
    mount(container, ctx) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.title = '看这首歌的 MV（酷狗）';
      btn.setAttribute('aria-label', '看这首歌的 MV');

      let color = 'inherit';
      try {
        const colors = ctx && typeof ctx.getColors === 'function' ? ctx.getColors() : null;
        if (colors && colors.text) color = colors.text;
      } catch {
        /* 老宿主没有 getColors */
      }

      btn.style.cssText =
        'display:flex;align-items:center;justify-content:center;width:26px;height:26px;border:0;' +
        'background:transparent;border-radius:7px;padding:0;cursor:pointer;flex:none;' +
        `color:${color};transition:background .15s,opacity .15s;`;
      btn.innerHTML = ICON_MV;

      btn.addEventListener('mouseenter', () => {
        btn.style.background = 'rgba(127,127,127,.16)';
      });
      btn.addEventListener('mouseleave', () => {
        btn.style.background = 'transparent';
      });

      let gone = false;
      const sync = () => {
        if (gone) return;
        const song = currentSong();
        btn.style.opacity = song ? '1' : '.35';
        btn.style.cursor = song ? 'pointer' : 'default';
      };

      btn.addEventListener('click', (event) => {
        event.stopPropagation();
        open();
      });

      const offs = [];
      try {
        if (folium.events && typeof folium.events.on === 'function') {
          offs.push(folium.events.on('playback.songChanged', sync));
        }
      } catch {
        /* 没有事件总线就算了，按钮照样能点 */
      }

      sync();
      container.appendChild(btn);

      return () => {
        gone = true;
        for (const off of offs) {
          try {
            if (typeof off === 'function') off();
            else if (off && typeof off.unsubscribe === 'function') off.unsubscribe();
          } catch {
            /* ignore */
          }
        }
        btn.remove();
      };
    },
  });

  const disposeLayer = folium.registries.stageLayers.register({
    id: 'kugou-cinema',
    slot: 'app.overlay',
    order: 940,
    interactive: false,
    mount(container) {
      container.appendChild(root);
      return () => {
        close(false);
        root.remove();
      };
    },
  });

  const disposeCommands = [
    folium.registries.commands.register({
      id: 'open-kugou-cinema',
      label: label('看这首歌的 MV', 'Watch this song’s MV'),
      keywords: ['mv', 'kugou', '酷狗', '视频', '全屏', 'cinema'],
      run() {
        const song = currentSong();
        if (!song) return '现在没有正在播放的歌';
        open();
        return `正在找《${song.title}》的 MV`;
      },
    }),
  ];

  /* ---------------------------------------------------------------- *
   * 跟着宿主走
   * ---------------------------------------------------------------- */

  const unsubscribers = [];
  function subscribe(name, handler) {
    try {
      if (!folium.events || typeof folium.events.on !== 'function') return;
      unsubscribers.push(folium.events.on(name, handler));
    } catch {
      /* ignore */
    }
  }

  subscribe('playback.songChanged', ({ song }) => {
    if (!state.open) return;
    if (!song) {
      close(false);
      return;
    }
    const next = currentSong();
    if (!next) return;
    if (state.song && state.song.key === next.key) return;
    state.song = next;
    resolveCurrentSong();
  });

  subscribe('playback.stateChanged', ({ state: next }) => {
    // 影院开着时，宿主一旦自己动起来就压回去，别两边一起响
    if (!state.open) return;
    if (!next || String(next) !== 'playing') return;
    guardHost(true);
  });

  loadVolume();
  applyVolume();
  renderProgress();

  /* ---------------------------------------------------------------- *
   * 退出
   * ---------------------------------------------------------------- */

  return () => {
    disposed = true;
    document.removeEventListener('keydown', onKeyDown);
    if (hideTimer) clearTimeout(hideTimer);
    stopHostGuard();
    for (const off of unsubscribers) {
      try {
        if (typeof off === 'function') off();
        else if (off && typeof off.unsubscribe === 'function') off.unsubscribe();
      } catch {
        /* ignore */
      }
    }
    for (const handle of disposeCommands) {
      try {
        if (typeof handle === 'function') handle();
        else if (handle && typeof handle.unregister === 'function') handle.unregister();
      } catch {
        /* ignore */
      }
    }
    try {
      if (typeof disposeLayer === 'function') disposeLayer();
      else if (disposeLayer && disposeLayer.unregister) disposeLayer.unregister();
      if (typeof disposeButton === 'function') disposeButton();
      else if (disposeButton && disposeButton.unregister) disposeButton.unregister();
    } catch {
      /* ignore */
    }
    if (disposed) {
      try {
        video.pause();
      } catch {
        /* ignore */
      }
    }
  };
}
