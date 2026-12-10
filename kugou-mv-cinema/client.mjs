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
.kg-platforms{display:flex;gap:6px;padding:10px 12px 6px;flex:none}
.kg-plat{flex:1;height:30px;border-radius:9px;border:1px solid rgba(255,255,255,.12);background:rgba(255,255,255,.06);
  color:rgba(255,255,255,.66);font:inherit;font-size:12px;line-height:1;cursor:pointer;
  transition:background .16s,color .16s,border-color .16s}
.kg-plat:hover{background:rgba(255,255,255,.13);color:#fff}
.kg-plat[data-on="1"]{background:rgba(80,160,255,.2);border-color:rgba(80,160,255,.5);color:#fff;font-weight:600}
.kg-plat[disabled]{opacity:.36;cursor:not-allowed}
.kg-account{display:flex;align-items:center;gap:8px;padding:0 12px 8px;font-size:11.5px;color:rgba(255,255,255,.55);flex:none}
.kg-account[data-on="0"]{display:none}
.kg-account-state{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.kg-account-state[data-in="1"]{color:#8fd0a8}
.kg-account-btn{height:24px;padding:0 10px;border-radius:7px;border:1px solid rgba(255,255,255,.14);
  background:rgba(255,255,255,.07);color:rgba(255,255,255,.8);font:inherit;font-size:11px;line-height:1;cursor:pointer}
.kg-account-btn:hover{background:rgba(255,255,255,.14);color:#fff}
.kg-drawer-list{flex:1;overflow-y:auto;padding:8px}.kg-drawer-list::-webkit-scrollbar{width:8px}
.kg-drawer-list::-webkit-scrollbar-thumb{background:rgba(255,255,255,.16);border-radius:4px}
.kg-item{display:flex;gap:10px;align-items:center;padding:8px;border-radius:10px;cursor:pointer}
.kg-item:hover{background:rgba(255,255,255,.07)}
.kg-item[data-active="1"]{background:rgba(80,160,255,.16)}
.kg-item-cover{width:74px;height:42px;border-radius:6px;object-fit:cover;background:#222;flex:none}
.kg-item-meta{min-width:0;flex:1}
.kg-item-title{font-size:12.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.kg-item-sub{font-size:11px;color:rgba(255,255,255,.5);margin-top:3px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.kg-empty{padding:26px 16px;font-size:12px;color:rgba(255,255,255,.5);line-height:1.7}
/* 弹幕层：在画面之上、控件之下，永远不吃点击 */
.kg-dm-layer{position:absolute;inset:0;overflow:hidden;pointer-events:none;z-index:2}
.kg-dm{position:absolute;left:100%;white-space:nowrap;will-change:transform;font-weight:600;line-height:1.2;
  text-shadow:0 0 2px rgba(0,0,0,.9),0 1px 4px rgba(0,0,0,.75)}
.kg-dm[data-fixed="1"]{left:50%;transform:translateX(-50%)}
.kg-root[data-dm="0"] .kg-dm-layer{display:none}
.kg-social[data-on="0"]{display:none}
@keyframes kg-dm-roll{from{transform:translateX(0)}to{transform:translateX(calc(-100% - 100vw))}}
@keyframes kg-dm-hold{0%{opacity:0}6%{opacity:1}88%{opacity:1}100%{opacity:0}}

/* 互动条：三连 + 弹幕开关 / 设置 / 在线人数 / 输入框 */
.kg-social{display:flex;align-items:center;gap:10px;margin-bottom:9px}
.kg-triple{display:flex;align-items:center;gap:6px;flex:none}
.kg-tri{display:inline-flex;align-items:center;gap:5px;height:30px;padding:0 10px;border-radius:15px;
  border:1px solid rgba(255,255,255,.12);background:rgba(255,255,255,.08);color:rgba(255,255,255,.82);
  font:inherit;font-size:12px;line-height:1;cursor:pointer;user-select:none;
  backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);transition:background .16s,color .16s,border-color .16s}
.kg-tri:hover{background:rgba(255,255,255,.16);color:#fff}
.kg-tri:active{transform:scale(.96)}
.kg-tri[data-on="1"]{color:#ff9db0;border-color:rgba(255,120,150,.45);background:rgba(255,90,120,.15)}
.kg-tri[data-on="1"] svg{color:#ff7a94}
.kg-tri svg{flex:none;opacity:.9}
.kg-tri-num{font-variant-numeric:tabular-nums;letter-spacing:.01em}
.kg-online{font-size:11.5px;color:rgba(255,255,255,.6);flex:none;white-space:nowrap;font-variant-numeric:tabular-nums}
.kg-dm-input{flex:1;min-width:110px;height:30px;padding:0 12px;border-radius:15px;border:1px solid rgba(255,255,255,.14);
  background:rgba(255,255,255,.08);color:#fff;font:inherit;font-size:12px;outline:none;
  backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px)}
.kg-dm-input::placeholder{color:rgba(255,255,255,.36)}
.kg-dm-input:focus{border-color:rgba(80,160,255,.55);background:rgba(255,255,255,.13)}
.kg-icobtn{display:inline-flex;align-items:center;justify-content:center;width:30px;height:30px;flex:none;
  border-radius:9px;border:1px solid rgba(255,255,255,.12);background:rgba(255,255,255,.08);color:#fff;
  cursor:pointer;transition:background .16s,opacity .16s}
.kg-icobtn:hover{background:rgba(255,255,255,.17)}
.kg-icobtn[data-on="0"]{opacity:.42}

/* 弹幕设置面板（照 B 站那套：类型过滤 / 显示区域 / 不透明度 / 字号 / 速度） */
.kg-dm-panel{position:absolute;right:22px;bottom:126px;width:272px;padding:14px 14px 12px;border-radius:14px;
  border:1px solid rgba(255,255,255,.12);background:rgba(18,18,20,.95);box-shadow:0 16px 40px rgba(0,0,0,.52);
  display:none;flex-direction:column;gap:11px;z-index:6}
.kg-dm-panel[data-open="1"]{display:flex}
.kg-dm-sec{display:flex;align-items:center;gap:6px}
.kg-dm-sec-title{font-size:11.5px;color:rgba(255,255,255,.5);flex:none;width:52px}
.kg-dm-tab{height:24px;padding:0 9px;border-radius:7px;border:1px solid rgba(255,255,255,.13);
  background:rgba(255,255,255,.06);color:rgba(255,255,255,.62);font:inherit;font-size:11px;line-height:1;cursor:pointer}
.kg-dm-tab[data-on="1"]{background:rgba(80,160,255,.2);border-color:rgba(80,160,255,.5);color:#fff}
.kg-dm-range{flex:1;accent-color:#4aa3ff;height:16px;cursor:pointer}
.kg-dm-val{font-size:11px;color:rgba(255,255,255,.55);width:42px;text-align:right;flex:none;
  font-variant-numeric:tabular-nums}

.kg-toast{position:absolute;left:50%;bottom:104px;transform:translate(-50%,8px);padding:7px 15px;border-radius:10px;
  background:rgba(0,0,0,.74);color:#fff;font-size:12.5px;letter-spacing:.02em;opacity:0;pointer-events:none;
  transition:opacity .18s ease,transform .18s ease;z-index:5}
.kg-toast[data-on="1"]{opacity:1;transform:translate(-50%,0)}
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
  /* 宿主能不能用 secret 型设置（Folium 1.7 起）：不能的话登录照样能用，但凭证存不住。 */
  const hostMinor = Number((folium.host && folium.host.folium && folium.host.folium.minor) || 0);
  const canSecretSetting =
    !!(folium.registries && folium.registries.settingsSections) && (hostMinor >= 7 || !!folium.secrets);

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
    candidatesPending: '',
    drawerOpen: false,
    source: 'kugou',
    pausedHost: false,
    volume: 1,
    muted: false,
    aspect: 'fill',
    zoom: 1,
    uiVisible: true,
    biliQualities: [],
    biliQn: 0,
    // B 站弹幕 / 互动
    aid: 0,
    cid: 0,
    stat: null,
    online: 0,
    dmOn: true,
    dmList: [],
    dmIndex: 0,
    dmLast: 0,
    dmCursor: 0,
    dmSettings: {
      area: 25,
      opacity: 80,
      size: 100,
      speed: 80,
      scroll: true,
      top: true,
      bottom: true,
    },
  };

  // 片源：酷狗、网易云、QQ 音乐、B 站
  const SOURCES = [
    { id: 'kugou', label: '酷狗' },
    { id: 'netease', label: '网易云' },
    { id: 'qq', label: 'QQ音乐' },
    { id: 'bili', label: 'B站' },
  ];

  const sourceLabel = (id) => (SOURCES.find((item) => item.id === id) || SOURCES[0]).label;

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

  // 弹幕层：只在 B 站显示，压在画面上面一点，不吃点击
  const dmLayer = document.createElement('div');
  dmLayer.className = 'kg-dm-layer';
  stage.appendChild(dmLayer);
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
  chipSource.textContent = sourceLabel(state.source);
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

  /* ---------------- 互动条（B 站）：赞 / 币 / 藏 + 弹幕开关 / 设置 / 在线 / 输入 ---------------- */

  const ICON_LIKE = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M7 11v8"/><path d="M7 11l3.8-6.4c1.3.2 2.2 1.2 2.2 2.5V11h4.6c1.2 0 2.1 1.1 1.9 2.3l-1.1 5.2c-.2.8-.9 1.5-1.8 1.5H7"/></svg>`;
  const ICON_COIN = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><circle cx="12" cy="12" r="7.6"/><path d="M12 8.4v7.2M9.6 10.6h4.8"/></svg>`;
  const ICON_FAV = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4.6l2.3 4.7 5.2.8-3.8 3.6.9 5.2-4.6-2.5-4.6 2.5.9-5.2-3.8-3.6 5.2-.8z"/></svg>`;
  const ICON_DM = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5.5h16v10.5H10l-4.4 3.4V16H4z"/></svg>`;
  const ICON_SET = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><circle cx="12" cy="12" r="3.1"/><path d="M12 4.2v2.2M12 17.6v2.2M4.2 12h2.2M17.6 12h2.2M6.5 6.5l1.5 1.5M16 16l1.5 1.5M17.5 6.5L16 8M8 16L6.5 17.5"/></svg>`;

  const social = document.createElement('div');
  social.className = 'kg-social';
  social.setAttribute('data-on', '0');

  const tripleWrap = document.createElement('div');
  tripleWrap.className = 'kg-triple';

  const mkTri = (icon, text, title) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'kg-tri';
    btn.title = title;
    btn.innerHTML = `${icon}<span class="kg-tri-num">${text}</span>`;
    const num = btn.querySelector('.kg-tri-num');
    tripleWrap.appendChild(btn);
    return { btn, num };
  };
  const likeTri = mkTri(ICON_LIKE, '赞', '点一下点赞，按住一秒一键三连');
  const coinTri = mkTri(ICON_COIN, '币', '投两枚硬币');
  const favTri = mkTri(ICON_FAV, '收藏', '收藏到默认收藏夹');

  const socialSpacer = document.createElement('div');
  socialSpacer.className = 'kg-spacer';

  const onlineEl = document.createElement('span');
  onlineEl.className = 'kg-online';
  onlineEl.textContent = '';

  const dmInput = document.createElement('input');
  dmInput.className = 'kg-dm-input';
  dmInput.type = 'text';
  dmInput.maxLength = 100;
  dmInput.placeholder = '发个友善的弹幕吧';

  const dmSendBtn = document.createElement('button');
  dmSendBtn.type = 'button';
  dmSendBtn.className = 'kg-icobtn';
  dmSendBtn.title = '发送弹幕（Enter）';
  dmSendBtn.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12l16-7-6 16-2.6-6.4z"/></svg>`;

  const dmToggle = document.createElement('button');
  dmToggle.type = 'button';
  dmToggle.className = 'kg-icobtn';
  dmToggle.title = '弹幕开关';
  dmToggle.innerHTML = ICON_DM;
  dmToggle.setAttribute('data-on', '1');

  const dmSetBtn = document.createElement('button');
  dmSetBtn.type = 'button';
  dmSetBtn.className = 'kg-icobtn';
  dmSetBtn.title = '弹幕设置';
  dmSetBtn.innerHTML = ICON_SET;

  social.append(tripleWrap, socialSpacer, onlineEl, dmInput, dmSendBtn, dmToggle, dmSetBtn);

  bottom.append(social, barRow, row);
  root.appendChild(bottom);

  /* ---------------- 弹幕设置面板 ---------------- */

  const dmPanel = document.createElement('div');
  dmPanel.className = 'kg-dm-panel';
  dmPanel.setAttribute('data-open', '0');

  const dmKinds = [
    { id: 'scroll', label: '滚动' },
    { id: 'top', label: '顶部' },
    { id: 'bottom', label: '底部' },
  ];
  const dmKindRow = document.createElement('div');
  dmKindRow.className = 'kg-dm-sec';
  const dmKindTitle = document.createElement('span');
  dmKindTitle.className = 'kg-dm-sec-title';
  dmKindTitle.textContent = '显示';
  const dmKindBtns = dmKinds.map((kind) => {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = 'kg-dm-tab';
    el.dataset.kind = kind.id;
    el.dataset.on = '1';
    el.textContent = kind.label;
    dmKindRow.appendChild(el);
    return el;
  });
  dmKindRow.prepend(dmKindTitle);

  const mkRange = (label, min, max, step, value, fmt) => {
    const sec = document.createElement('div');
    sec.className = 'kg-dm-sec';
    const name = document.createElement('span');
    name.className = 'kg-dm-sec-title';
    name.textContent = label;
    const range = document.createElement('input');
    range.className = 'kg-dm-range';
    range.type = 'range';
    range.min = String(min);
    range.max = String(max);
    range.step = String(step);
    range.value = String(value);
    const val = document.createElement('span');
    val.className = 'kg-dm-val';
    val.textContent = fmt(Number(value));
    range.addEventListener('input', () => {
      val.textContent = fmt(Number(range.value));
    });
    sec.append(name, range, val);
    dmPanel.appendChild(sec);
    return { range, val, fmt };
  };

  dmPanel.appendChild(dmKindRow);
  const areaCtl = mkRange('显示区域', 25, 100, 5, 25, (v) => `${v}%`);
  const opacityCtl = mkRange('不透明度', 30, 100, 5, 80, (v) => `${v}%`);
  const sizeCtl = mkRange('弹幕字号', 50, 150, 5, 100, (v) => `${v}%`);
  const speedCtl = mkRange('弹幕速度', 30, 200, 5, 80, (v) => (v <= 50 ? '极慢' : v <= 90 ? '适中' : v <= 140 ? '快' : '极快'));


  // 加载层
  const loadingBox = document.createElement('div');
  loadingBox.className = 'kg-loading';
  const spin = document.createElement('div');
  spin.className = 'kg-spin';
  const loadingText = document.createElement('div');
  loadingText.textContent = '正在找这支 MV…';
  loadingBox.append(spin, loadingText);
  root.appendChild(loadingBox);
  root.appendChild(dmPanel);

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

  // 平台行：换源抽屉顶部，一颗平台一格
  const platforms = document.createElement('div');
  platforms.className = 'kg-platforms';
  const platBtns = new Map();
  for (const item of SOURCES) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'kg-plat';
    btn.textContent = item.label;
    if (item.id === state.source) btn.dataset.on = '1';
    if (item.note) {
      btn.disabled = true;
      btn.title = item.note;
    } else {
      btn.addEventListener('click', (event) => {
        event.stopPropagation();
        if (state.source === item.id) return;
        const prev = state.source;
        state.source = item.id;
        for (const [id, el] of platBtns) el.dataset.on = id === item.id ? '1' : '0';
        chipSource.textContent = sourceLabel(item.id);
        paintAccount();
        state.candidates = [];
        state.candidatesPending = sourceLabel(item.id);
        renderCandidates();
        resolveCurrentSong({ fallback: prev, from: item.id });
      });
    }
    platBtns.set(item.id, btn);
    platforms.appendChild(btn);
  }

  // 账号行：QQ 匿名只有 360P / 480P / 720P；B 站登录后才有 4K / 1080P60
  let qqState = { loggedIn: false, nick: '', uin: '', loggingIn: false };
  let qqPoll = 0;
  let biliState = { loggedIn: false, nick: '', vip: false, vipLabel: '', loggingIn: false, expired: false };
  let biliPoll = 0;

  const accountRow = document.createElement('div');
  accountRow.className = 'kg-account';
  accountRow.dataset.on = '0';
  const accountState = document.createElement('span');
  accountState.className = 'kg-account-state';
  const accountBtn = document.createElement('button');
  accountBtn.type = 'button';
  accountBtn.className = 'kg-account-btn';
  accountRow.append(accountState, accountBtn);

  function paintAccount() {
    const src = state.source;
    const mine = src === 'qq' || src === 'bili';
    accountRow.dataset.on = mine ? '1' : '0';
    if (!mine) return;
    if (src === 'qq') {
      accountState.dataset.in = qqState.loggedIn ? '1' : '0';
      if (qqState.loggedIn) {
        accountState.textContent = qqState.nick
          ? `已登录 ${qqState.nick}`
          : qqState.uin
            ? `已登录 ${qqState.uin}`
            : 'QQ 音乐已登录';
      } else if (qqState.loggingIn) accountState.textContent = '等手机 QQ 扫码…';
      else accountState.textContent = '未登录 · 1080P 需会员账号';
      accountBtn.textContent = qqState.loggedIn ? '退出' : '登录';
      return;
    }
    accountState.dataset.in = biliState.loggedIn ? '1' : '0';
    if (biliState.loggedIn) {
      const who = biliState.nick ? `已登录 ${biliState.nick}` : 'B 站已登录';
      accountState.textContent = biliState.vip
        ? `${who} · ${biliState.vipLabel || '大会员'}`
        : `${who} · 非大会员`;
    } else if (biliState.loggingIn) accountState.textContent = '等哔哩哔哩 App 扫码…';
    else if (biliState.expired) accountState.textContent = '登录已过期 · 重新登录解锁 4K / 1080P60';
    else accountState.textContent = '未登录 · 登录后可选 4K / 1080P60';
    accountBtn.textContent = biliState.loggedIn ? '退出' : '登录';
  }

  function stopQQPoll() {
    if (qqPoll) {
      clearInterval(qqPoll);
      qqPoll = 0;
    }
  }

  let qqBadNoticed = false;
  async function refreshQQState() {
    const st = await folium.rpc.call('qqLoginStatus').catch(() => null);
    if (!st) return false;
    if (st.badSecret && !qqBadNoticed) {
      qqBadNoticed = true;
      showToast('设置里粘的 QQ Cookie 没认出来，要写成 qm_keyst=…');
    }
    qqState = {
      loggedIn: Boolean(st.loggedIn),
      nick: String(st.nick || ''),
      uin: String(st.uin || ''),
      loggingIn: Boolean(st.loggingIn),
    };
    paintAccount();
    return qqState.loggedIn;
  }

  async function startQQLogin() {
    if (!canSecretSetting) showToast('当前宿主没有凭证库，这次登录重启后不保留');
    if (qqState.loggingIn) return;
    setLoading(true, '用手机 QQ 扫码登录，扫完自动接着放…');
    const res = await folium.rpc
      .call('qqLoginStart')
      .catch((err) => ({ ok: false, error: String((err && err.message) || err) }));
    if (!res || !res.ok) {
      setLoading(false);
      loadingText.textContent = (res && res.error) || '登录窗口打不开';
      loadingBox.setAttribute('data-on', '1');
      return;
    }
    qqState.loggingIn = true;
    paintAccount();
    const began = Date.now();
    stopQQPoll();
    qqPoll = setInterval(async () => {
      if (disposed) {
        stopQQPoll();
        return;
      }
      const ok = await refreshQQState();
      if (ok) {
        stopQQPoll();
        setLoading(false);
        if (state.open) {
          await reResolve();
          renderSelect();
          const top = state.streams.length ? state.streams[state.streams.length - 1] : null;
          if (top && top.level < 40) {
            loadingText.textContent = `登录成功，但这个账号不是会员，只能到 ${top.label}`;
            loadingBox.setAttribute('data-on', '1');
            setTimeout(() => {
              if (!state.loading) loadingBox.setAttribute('data-on', '0');
            }, 2600);
          }
        }
        return;
      }
      if (!qqState.loggingIn || Date.now() - began > 200000) {
        stopQQPoll();
        setLoading(false);
        if (!qqState.loggedIn) {
          loadingText.textContent = '没有登上去，想再试就点画质里的 1080P';
          loadingBox.setAttribute('data-on', '1');
        }
      }
    }, 1500);
  }

  function stopBiliPoll() {
    if (biliPoll) {
      clearInterval(biliPoll);
      biliPoll = 0;
    }
  }

  let biliBadNoticed = false;
  async function refreshBiliState() {
    const st = await folium.rpc.call('biliLoginStatus').catch(() => null);
    if (!st) return false;
    if (st.badSecret && !biliBadNoticed) {
      biliBadNoticed = true;
      showToast('设置里粘的 B 站 Cookie 没认出来，要写成 SESSDATA=…');
    }
    biliState = {
      loggedIn: Boolean(st.loggedIn),
      nick: String(st.nick || ''),
      vip: Boolean(st.vip),
      vipLabel: String(st.vipLabel || ''),
      loggingIn: Boolean(st.loggingIn),
      expired: Boolean(st.expired),
    };
    paintAccount();
    return biliState.loggedIn;
  }

  async function startBiliLogin() {
    if (!canSecretSetting) showToast('当前宿主没有凭证库，这次登录重启后不保留');
    if (biliState.loggingIn) return;
    setLoading(true, '用哔哩哔哩 App 扫码登录，扫完自动接着放…');
    const res = await folium.rpc
      .call('biliLoginStart')
      .catch((err) => ({ ok: false, error: String((err && err.message) || err) }));
    if (!res || !res.ok) {
      setLoading(false);
      loadingText.textContent = (res && res.error) || '登录窗口打不开';
      loadingBox.setAttribute('data-on', '1');
      return;
    }
    biliState.loggingIn = true;
    paintAccount();
    const began = Date.now();
    stopBiliPoll();
    biliPoll = setInterval(async () => {
      if (disposed) {
        stopBiliPoll();
        return;
      }
      const ok = await refreshBiliState();
      if (ok) {
        stopBiliPoll();
        setLoading(false);
        if (state.open) {
          await reResolve();
          renderSelect();
          const top = state.streams.length ? state.streams[state.streams.length - 1] : null;
          if (top && top.level <= 80) {
            loadingText.textContent = `登录成功，但这个账号不是大会员，B 站只能到 ${top.label}`;
            loadingBox.setAttribute('data-on', '1');
            setTimeout(() => {
              if (!state.loading) loadingBox.setAttribute('data-on', '0');
            }, 2800);
          }
        }
        return;
      }
      if (!biliState.loggingIn || Date.now() - began > 200000) {
        stopBiliPoll();
        setLoading(false);
        if (!biliState.loggedIn) {
          loadingText.textContent = '没有登上去，想再试就点画面右下角的画质';
          loadingBox.setAttribute('data-on', '1');
        }
      }
    }, 1500);
  }

  accountBtn.addEventListener('click', async () => {
    if (state.source === 'bili') {
      if (biliState.loggedIn) {
        await folium.rpc.call('biliLogout').catch(() => null);
        biliState = { loggedIn: false, nick: '', vip: false, vipLabel: '', loggingIn: false, expired: false };
        stopBiliPoll();
        paintAccount();
        renderSelect();
        return;
      }
      await startBiliLogin();
      return;
    }
    if (qqState.loggedIn) {
      await folium.rpc.call('qqLogout').catch(() => null);
      qqState = { loggedIn: false, nick: '', uin: '', loggingIn: false };
      stopQQPoll();
      paintAccount();
      renderSelect();
      return;
    }
    await startQQLogin();
  });

  const drawerList = document.createElement('div');
  drawerList.className = 'kg-drawer-list';
  drawer.append(drawerHead, platforms, accountRow, drawerList);
  root.appendChild(drawer);

  // 轻提示（滚轮调音量时在画面里晃一下）
  const toastEl = document.createElement('div');
  toastEl.className = 'kg-toast';
  root.appendChild(toastEl);

  let toastTimer = 0;
  let drawerTapAt = 0;
  function showToast(text) {
    toastEl.textContent = text;
    toastEl.setAttribute('data-on', '1');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.setAttribute('data-on', '0'), 1400);
  }

  // 点 MV 画面任意处就收起换源抽屉，不用非得按 ESC
  root.addEventListener(
    'pointerdown',
    (event) => {
      if (!state.drawerOpen) return;
      if (drawer.contains(event.target)) return;
      if (!stage.contains(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      drawerTapAt = Date.now();
      closeDrawer();
    },
    true
  );

  // 滚轮控音量：上滚变大、下滚变小；按住 Ctrl 走小步长
  root.addEventListener(
    'wheel',
    (event) => {
      if (!state.open) return;
      event.preventDefault();
      const step = event.ctrlKey ? 0.02 : 0.05;
      const dir = event.deltaY < 0 ? 1 : -1;
      const next = Math.max(0, Math.min(1, state.volume + dir * step));
      if (next === state.volume && !state.muted) return;
      state.volume = next;
      state.muted = next <= 0.001;
      applyVolume();
      saveVolume();
      showToast(`音量 ${Math.round(next * 100)}%`);
      showUi();
    },
    { passive: false }
  );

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

  video.addEventListener('click', () => {
    // 抽屉开着时，点画面是「收起抽屉」，不要顺手把片子暂停了
    if (state.drawerOpen) {
      closeDrawer();
      return;
    }
    // 刚用这一下点掉抽屉时，同一次点击不要再触发暂停
    if (Date.now() - drawerTapAt < 350) return;
    togglePlay();
  });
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

  // 直链过期会触发 error；但 B 站 CDN 抖动时可能连续报错，
  // 无限重取就变成用户看到的「不停闪」。所以：2.5s 防抖 + 短时间连续 3 次就停手并明说。
  let errorStreak = 0;
  let errorLastAt = 0;
  video.addEventListener('error', () => {
    if (state.loading) return;
    if (!state.open) return;
    const now = Date.now();
    if (now - errorLastAt < 2500) return;
    if (now - errorLastAt > 20000) errorStreak = 0;
    errorStreak += 1;
    errorLastAt = now;
    if (errorStreak > 3) {
      setLoading(false);
      loadingText.textContent = '这条源连续断了，换一支试试';
      loadingBox.setAttribute('data-on', '1');
      setTimeout(() => {
        if (!state.loading) loadingBox.setAttribute('data-on', '0');
      }, 2600);
      showToast('源断了，点「换源」换一支');
      return;
    }
    loadingText.textContent = '链接过期了，正在重新取流…';
    reResolve();
  });

  // 「播到一半画面冻住」大多不报 error：CDN 断流后 video 一直 waiting，时间轴不再前进。
  // 每 2s 看一眼时间轴：连续 4 次没动就软恢复（同一地址重连 + seek 回原处），
  // 软恢复两轮都没救回来才真去换一条流（reResolve 自带节流）。
  let stallTick = 0;
  let stallFixes = 0;
  let stallLastT = -1;
  const stallTimer = setInterval(() => {
    if (!state.open || state.loading) {
      stallTick = 0;
      stallLastT = -1;
      return;
    }
    if (video.paused || video.seeking) return;
    if (!video.currentSrc) return;
    const total = Number(video.duration);
    if (!Number.isFinite(total) || total <= 0) return;
    const t = Number(video.currentTime) || 0;
    if (t >= total - 1.2) return;
    if (Math.abs(t - stallLastT) > 0.05) {
      stallLastT = t;
      stallTick = 0;
      stallFixes = 0;
      return;
    }
    stallTick += 1;
    if (stallTick < 4) return;
    stallTick = 0;
    stallFixes += 1;
    const keep = t;
    if (stallFixes > 2) {
      // 轻唤醒、原地重连都没救回来，才真去换一条流（reResolve 自带 60 秒两次的熔断）
      reResolve();
      return;
    }
    showToast('画面停住了，正在重连…');
    if (stallFixes === 1) {
      // 第一轮先别拆缓存：轻轻 seek 一下把解码器唤醒，缓冲区还在的话就不用黑屏重连
      try {
        video.currentTime = Math.min(keep + 0.05, Math.max(0, (Number(video.duration) || keep) - 0.2));
      } catch {
        /* ignore */
      }
      const attempt = video.play();
      if (attempt && typeof attempt.catch === 'function') attempt.catch(() => {});
      return;
    }
    video.addEventListener(
      'loadedmetadata',
      function once() {
        video.removeEventListener('loadedmetadata', once);
        try {
          video.currentTime = Math.min(keep, Math.max(0, (Number(video.duration) || keep) - 0.2));
        } catch {
          /* ignore */
        }
        const attempt = video.play();
        if (attempt && typeof attempt.catch === 'function') attempt.catch(() => {});
      },
      { once: true },
    );
    try {
      video.load();
    } catch {
      /* ignore */
    }
  }, 2000);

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
    // B 站的档位由平台 accept_quality 决定：匿名只有 1080P，登录大会员才有 4K / 1080P60
    if (state.source === 'bili') {
      const currentQn = state.biliQn || (state.streams[0] && state.streams[0].level) || 80;
      for (const item of state.biliQualities) {
        const option = document.createElement('option');
        option.value = `bili-${item.qn}`;
        option.textContent = item.label;
        select.appendChild(option);
      }
      if (!biliState.loggedIn) {
        const option = document.createElement('option');
        option.value = 'bili-login';
        option.textContent = '4K / 1080P60（登录）';
        select.appendChild(option);
      }
      const cur = `bili-${currentQn}`;
      select.value = [...select.options].some((el) => el.value === cur) ? cur : (select.options[0] ? select.options[0].value : '');
      select.disabled = select.options.length <= 1;
      return;
    }
    for (const stream of state.streams) {
      const option = document.createElement('option');
      option.value = String(stream.level);
      option.textContent = stream.label || levelLabel(stream.level);
      select.appendChild(option);
    }
    // QQ 音乐匿名最高只到 720P，多给一条「1080P 需登录」的入口，点了就弹扫码窗
    if (state.source === 'qq' && !qqState.loggedIn) {
      const top = state.streams.length ? state.streams[state.streams.length - 1].level : 0;
      if (top < 40) {
        const option = document.createElement('option');
        option.value = 'qq-login';
        option.textContent = '1080P（登录会员）';
        select.appendChild(option);
      }
    }
    select.value = String(state.level);
    select.disabled = state.streams.length <= 1 && select.options.length <= 1;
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
    if (select.value === 'qq-login') {
      select.value = String(state.level);
      startQQLogin();
      return;
    }
    if (select.value === 'bili-login') {
      const back = state.biliQn ? `bili-${state.biliQn}` : '';
      if (back) select.value = back;
      startBiliLogin();
      return;
    }
    const value = String(select.value);
    if (value.startsWith('bili-')) {
      applyBiliQn(Number(value.slice(5)));
      showUi();
      return;
    }
    applyStream(Number(select.value));
    showUi();
  });

  /** 换 B 站档位：按 qn 重新取一条流，位置和播放状态都接着。 */
  async function applyBiliQn(qn) {
    const key = String((state.mv && (state.mv.key || state.mv.id)) || '');
    if (!key || !Number(qn)) return;
    const item = state.biliQualities.find((q) => q.qn === Number(qn));
    const label = (item && item.label) || `${qn}P`;
    const keep = Number.isFinite(video.currentTime) ? video.currentTime : 0;
    const wasPlaying = !video.paused;
    setLoading(true, `正在取 ${label}…`);
    try {
      const res = await folium.rpc
        .call('biliQuality', { bvid: key, qn: Number(qn) })
        .catch((err) => ({ ok: false, error: String((err && err.message) || err) }));
      if (!res || !res.ok || !Array.isArray(res.streams) || !res.streams.length) {
        throw new Error((res && res.error) || '这一档取不到流');
      }
      if (Array.isArray(res.qualities) && res.qualities.length) state.biliQualities = res.qualities;
      state.biliQn = Number(res.qn) || res.streams[0].level;
      state.streams = res.streams;
      state.level = res.streams[0].level;
      const stream = res.streams[0];
      const qualityLabel = stream.label || label;
      chipQuality.textContent = qualityLabel;
      qualityText.textContent = qualityLabel;
      video.src = stream.url;
      video.load();
      renderSelect();
      video.addEventListener('loadedmetadata', function once() {
        video.removeEventListener('loadedmetadata', once);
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
      });
      setLoading(false);
    } catch (err) {
      setLoading(false);
      loadingText.textContent = String((err && err.message) || err);
      loadingBox.setAttribute('data-on', '1');
      setTimeout(() => {
        if (!state.loading) loadingBox.setAttribute('data-on', '0');
      }, 2400);
      renderSelect();
    }
  }

  /* ---------------------------------------------------------------- *
   * 换源抽屉
   * ---------------------------------------------------------------- */

  /** 酷狗的候选封面不在搜索接口里，先出列表再后台补图。 */
  function fillCovers() {
    if (state.source !== 'kugou') return;
    const keys = state.candidates.map((item) => String(item.hash || '')).filter(Boolean);
    if (!keys.length) return;
    folium.rpc
      .call('mvCovers', { source: 'kugou', keys })
      .then((res) => {
        if (!res || !res.ok || !res.covers) return;
        let hit = false;
        for (const item of state.candidates) {
          const cover = res.covers[item.hash];
          if (cover && cover !== item.cover) {
            item.cover = cover;
            hit = true;
          }
        }
        if (hit) renderCandidates();
      })
      .catch(() => {});
  }

  function renderCandidates() {
    drawerList.innerHTML = '';    if (!state.candidates.length) {
      const empty = document.createElement('div');
      empty.className = 'kg-empty';
      empty.textContent = state.candidatesPending
        ? `正在搜${state.candidatesPending}的 MV…`
        : '没有搜到别的 MV 了。';
      drawerList.appendChild(empty);
      return;
    }
    for (const item of state.candidates) {
      const rowEl = document.createElement('div');
      rowEl.className = 'kg-item';
      const itemKey = String(item.hash || item.id || '');
      const nowKey = String((state.mv && (state.mv.key || state.mv.hash)) || '');
      if (nowKey && itemKey === nowKey) rowEl.setAttribute('data-active', '1');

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
    // 账号行以前只在「点了登录」之后才更新，重启后抽屉永远显示未登录，
    // 看着像凭证没记住。开抽屉时顺手跟主进程对一次真实状态。
    refreshQQState().catch(() => {});
    refreshBiliState().catch(() => {});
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
   * B 站：弹幕层 + 三连
   * ---------------------------------------------------------------- */

  const fmtNum = (value) => {
    const n = Math.max(0, Number(value) || 0);
    if (n >= 100000000) return `${(n / 100000000).toFixed(1)}亿`;
    if (n >= 10000) return `${(n / 10000).toFixed(n >= 100000 ? 0 : 1)}万`;
    return String(n);
  };

  function paintStat() {
    const show = state.source === 'bili' && Boolean(state.mv);
    social.setAttribute('data-on', show ? '1' : '0');
    if (!show) {
      onlineEl.textContent = '';
      return;
    }
    const stat = state.stat;
    likeTri.num.textContent = stat ? fmtNum(stat.like) : '赞';
    coinTri.num.textContent = stat ? fmtNum(stat.coin) : '币';
    favTri.num.textContent = stat ? fmtNum(stat.favorite) : '收藏';
    likeTri.btn.setAttribute('data-on', stat && stat.hasLike ? '1' : '0');
    favTri.btn.setAttribute('data-on', stat && stat.faved ? '1' : '0');
    onlineEl.textContent = state.online > 0 ? `${fmtNum(state.online)} 人正在看` : '';
  }

  // 弹幕横向分轨：按「显示区域」占屏高度，字号越大轨道越少
  let dmLane = 0;
  function dmLaneTop() {
    const area = state.dmSettings.area;
    const stageH = stage.clientHeight || 720;
    const fontSize = Math.round(16 * (state.dmSettings.size / 100));
    const lanes = Math.max(1, Math.floor((stageH * (area / 100)) / (fontSize * 1.55)));
    const lane = dmLane % lanes;
    dmLane += 1;
    return 8 + lane * fontSize * 1.55;
  }

  function shootDanmaku(item) {
    const cfg = state.dmSettings;
    const kind = item.mode === 5 ? 'top' : item.mode === 4 ? 'bottom' : 'scroll';
    if (kind === 'scroll' && !cfg.scroll) return;
    if (kind === 'top' && !cfg.top) return;
    if (kind === 'bottom' && !cfg.bottom) return;
    const el = document.createElement('div');
    el.className = 'kg-dm';
    el.textContent = item.text;
    const size = Math.round(16 * (cfg.size / 100));
    el.style.fontSize = `${size}px`;
    el.style.color = `#${Number(item.color || 16777215).toString(16).padStart(6, '0')}`;
    el.style.opacity = String(Math.max(0.3, cfg.opacity / 100));
    const speed = Math.max(0.35, cfg.speed / 80);
    const rollSec = Math.round(9 / speed);
    if (kind === 'scroll') {
      el.style.top = `${dmLaneTop()}px`;
      el.style.animation = `kg-dm-roll ${rollSec}s linear forwards`;
    } else {
      el.dataset.fixed = '1';
      el.style.top = kind === 'top' ? `${8 + (dmLane % 3) * size * 1.5}px` : `calc(100% - ${38 + (dmLane % 3) * size * 1.5}px)`;
      dmLane += 1;
      el.style.animation = 'kg-dm-hold 4.4s linear forwards';
    }
    el.addEventListener('animationend', () => el.remove());
    dmLayer.appendChild(el);
    // 兜底只在动画走完之后再过 1 秒清，别提前掐：以前固定 7 秒删，
    // 而动画要 9~10 秒才走完全程，弹幕走到画面左侧三分之一就凭空消失
    setTimeout(() => el.remove(), (kind === 'scroll' ? rollSec + 1.2 : 5.6) * 1000);
  }

  let dmRaf = 0;
  function tickDanmaku() {
    if (!state.open) return;
    const now = video.currentTime || 0;
    // 用户拖进度条（往回跳超过 1.2s）→ 重新定位弹幕游标
    if (now < state.dmLast - 1.2) {
      state.dmIndex = 0;
      while (state.dmIndex < state.dmList.length && state.dmList[state.dmIndex].t < now) {
        state.dmIndex += 1;
      }
    }
    state.dmLast = now;
    if (state.dmOn && state.source === 'bili' && !video.paused) {
      let guard = 0;
      while (
        state.dmIndex < state.dmList.length &&
        state.dmList[state.dmIndex].t <= now &&
        guard < 40
      ) {
        shootDanmaku(state.dmList[state.dmIndex]);
        state.dmIndex += 1;
        guard += 1;
      }
    }
    dmRaf = requestAnimationFrame(tickDanmaku);
  }

  function startDanmakuTick() {
    stopDanmakuTick();
    if (!state.open) return;
    dmRaf = requestAnimationFrame(tickDanmaku);
  }

  function stopDanmakuTick() {
    if (dmRaf) cancelAnimationFrame(dmRaf);
    dmRaf = 0;
  }

  function clearDanmaku() {
    state.dmList = [];
    state.dmIndex = 0;
    state.dmLast = 0;
    dmLane = 0;
    dmLayer.innerHTML = '';
  }

  async function loadDanmaku() {
    clearDanmaku();
    if (state.source !== 'bili' || !state.cid) return;
    try {
      const res = await folium.rpc.call('biliDanmaku', { cid: state.cid });
      if (res && res.ok && Array.isArray(res.danmaku)) {
        state.dmList = res.danmaku;
        // 从 0 开始播：游标停在第一条之前
        state.dmIndex = 0;
      }
    } catch {
      /* 弹幕拉不到不影响看片 */
    }
  }

  let onlineTimer = 0;
  async function refreshOnline() {
    if (state.source !== 'bili' || !state.cid) {
      state.online = 0;
      paintStat();
      return;
    }
    try {
      const res = await folium.rpc.call('biliOnline', {
        cid: state.cid,
        bvid: (state.mv && state.mv.id) || '',
      });
      if (res && res.ok) state.online = Number(res.count) || 0;
    } catch {
      state.online = 0;
    }
    paintStat();
  }

  function startOnlinePoll() {
    stopOnlinePoll();
    onlineTimer = setInterval(() => {
      if (!state.open || state.source !== 'bili') return;
      refreshOnline();
    }, 30000);
  }

  function stopOnlinePoll() {
    if (onlineTimer) clearInterval(onlineTimer);
    onlineTimer = 0;
  }

  async function loadStat() {
    state.stat = null;
    state.aid = 0;
    if (state.source !== 'bili' || !state.mv) {
      paintStat();
      return;
    }
    state.cid = Number(state.mv.cid || 0) || state.cid;
    try {
      const res = await folium.rpc.call('biliStat', {
        bvid: (state.mv && state.mv.id) || '',
        cid: state.cid,
      });
      if (res && res.ok) {
        state.stat = res;
        state.aid = Number(res.aid) || 0;
        state.cid = Number(res.cid) || state.cid;
      }
    } catch {
      /* 互动数据拿不到就只留占位文字 */
    }
    paintStat();
  }

  // 三连进度：只在 B 站有意义
  const needLogin = () => {
    if (biliState.loggedIn) return false;
    showToast('要先登录 B 站');
    return true;
  };

  async function doLike(on) {
    if (state.source !== 'bili') return;
    if (needLogin()) return;
    const target = on === undefined ? !(state.stat && state.stat.hasLike) : on;
    try {
      const res = await folium.rpc.call('biliLike', { bvid: (state.mv && state.mv.id) || '', aid: state.aid, on: target });
      if (!res || !res.ok) {
        showToast((res && res.error) || '点赞没成功');
        return;
      }
      if (state.stat) {
        state.stat.hasLike = target;
        state.stat.like = Math.max(0, state.stat.like + (target ? 1 : -1));
      }
      paintStat();
      showToast(target ? '已点赞' : '已取消赞');
    } catch (err) {
      showToast(String((err && err.message) || err));
    }
  }

  async function doCoin() {
    if (state.source !== 'bili') return;
    if (needLogin()) return;
    try {
      const res = await folium.rpc.call('biliCoin', { bvid: (state.mv && state.mv.id) || '', aid: state.aid, count: 2 });
      if (!res || !res.ok) {
        showToast((res && res.error) || '投币没成功');
        return;
      }
      const got = Number(res.coin) || 0;
      if (!got) {
        showToast('这稿已经投满 2 枚了');
        return;
      }
      if (state.stat) state.stat.coin += got;
      paintStat();
      showToast(`投了 ${got} 枚硬币`);
    } catch (err) {
      showToast(String((err && err.message) || err));
    }
  }

  async function doFav() {
    if (state.source !== 'bili') return;
    if (needLogin()) return;
    const target = !(state.stat && state.stat.faved);
    try {
      const res = await folium.rpc.call('biliFav', { bvid: (state.mv && state.mv.id) || '', aid: state.aid, on: target });
      if (!res || !res.ok) {
        showToast((res && res.error) || '收藏没成功');
        return;
      }
      if (state.stat) {
        state.stat.faved = target;
        state.stat.favorite = Math.max(0, state.stat.favorite + (target ? 1 : -1));
      }
      paintStat();
      showToast(target ? '已收藏' : '已取消收藏');
    } catch (err) {
      showToast(String((err && err.message) || err));
    }
  }

  async function doTriple() {
    if (state.source !== 'bili') return;
    if (needLogin()) return;
    showToast('正在一键三连…');
    try {
      const res = await folium.rpc.call('biliTriple', { bvid: (state.mv && state.mv.id) || '', aid: state.aid });
      if (!res || !res.ok) {
        showToast((res && res.error) || '三连没成功');
        return;
      }
      showToast(`三连：${(res.steps || []).join(' · ')}`);
      if (state.stat) {
        if (res.steps.includes('赞')) {
          state.stat.hasLike = true;
          state.stat.like += 1;
        }
        const coinStep = (res.steps || []).find((s) => /^币×\d+/.test(s));
        if (coinStep) {
          const n = Number(coinStep.replace(/^币×/, '')) || 0;
          if (n > 0) state.stat.coin += n;
        }
        if (res.steps.includes('藏')) {
          state.stat.faved = true;
          state.stat.favorite += 1;
        }
      }
      paintStat();
    } catch (err) {
      showToast(String((err && err.message) || err));
    }
  }

  // 长按赞 1 秒 = 一键三连；短按就是点赞/取消
  let likeHoldTimer = 0;
  let likeHeld = false;
  likeTri.btn.addEventListener('pointerdown', () => {
    if (state.source !== 'bili') return;
    likeHeld = false;
    if (likeHoldTimer) clearTimeout(likeHoldTimer);
    likeHoldTimer = setTimeout(() => {
      likeHeld = true;
      likeHoldTimer = 0;
      doTriple();
    }, 950);
  });
  const cancelLikeHold = () => {
    if (likeHoldTimer) clearTimeout(likeHoldTimer);
    likeHoldTimer = 0;
  };
  likeTri.btn.addEventListener('pointerup', () => {
    const held = likeHeld;
    cancelLikeHold();
    likeHeld = false;
    if (!held) doLike();
  });
  likeTri.btn.addEventListener('pointerleave', () => {
    cancelLikeHold();
    likeHeld = false;
  });

  coinTri.btn.addEventListener('click', () => doCoin());
  favTri.btn.addEventListener('click', () => doFav());

  /* ---------------- 弹幕开关 / 设置面板 ---------------- */

  function paintDmToggle() {
    dmToggle.setAttribute('data-on', state.dmOn ? '1' : '0');
    dmToggle.title = state.dmOn ? '关掉弹幕' : '打开弹幕';
    root.setAttribute('data-dm', state.dmOn ? '1' : '0');
  }

  dmToggle.addEventListener('click', () => {
    state.dmOn = !state.dmOn;
    paintDmToggle();
    if (!state.dmOn) dmLayer.innerHTML = '';
    showToast(state.dmOn ? '弹幕已开' : '弹幕已关');
  });

  const closeDmPanel = () => dmPanel.setAttribute('data-open', '0');
  dmSetBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    const was = dmPanel.getAttribute('data-open') === '1';
    closeDmPanel();
    if (!was) {
      dmPanel.setAttribute('data-open', '1');
      showUi();
    }
  });
  root.addEventListener(
    'pointerdown',
    (event) => {
      if (dmPanel.getAttribute('data-open') !== '1') return;
      if (dmPanel.contains(event.target) || dmSetBtn.contains(event.target)) return;
      closeDmPanel();
    },
    true
  );

  dmKindBtns.forEach((el) => {
    el.addEventListener('click', () => {
      const kind = el.dataset.kind;
      state.dmSettings[kind] = !state.dmSettings[kind];
      el.dataset.on = state.dmSettings[kind] ? '1' : '0';
      if (!state.dmSettings[kind]) dmLayer.innerHTML = '';
    });
  });

  areaCtl.range.addEventListener('input', () => {
    state.dmSettings.area = Number(areaCtl.range.value);
  });
  opacityCtl.range.addEventListener('input', () => {
    state.dmSettings.opacity = Number(opacityCtl.range.value);
  });
  sizeCtl.range.addEventListener('input', () => {
    state.dmSettings.size = Number(sizeCtl.range.value);
  });
  speedCtl.range.addEventListener('input', () => {
    state.dmSettings.speed = Number(speedCtl.range.value);
  });

  /* ---------------- 发弹幕 ---------------- */

  async function sendDanmaku() {
    if (state.source !== 'bili' || !state.cid) return;
    if (!biliState.loggedIn) {
      showToast('发弹幕要先登录 B 站');
      return;
    }
    const text = String(dmInput.value || '').trim();
    if (!text) {
      showToast('先写点内容');
      return;
    }
    const bvid = (state.mv && state.mv.id) || '';
    const progressMs = Math.max(0, Math.round((video.currentTime || 0) * 1000));
    dmSendBtn.disabled = true;
    try {
      const res = await folium.rpc.call('biliSendDanmaku', {
        cid: state.cid,
        bvid,
        text,
        progressMs,
      });
      if (!res || !res.ok) {
        showToast((res && res.error) || '弹幕没发出去');
        return;
      }
      dmInput.value = '';
      showToast('弹幕已发送');
      // 自己发的那条立刻飘一遍，不用等刷新
      shootDanmaku({ t: video.currentTime || 0, mode: 1, size: 25, color: 16777215, text });
    } catch (err) {
      showToast(String((err && err.message) || err));
    } finally {
      dmSendBtn.disabled = false;
    }
  }

  dmSendBtn.addEventListener('click', () => sendDanmaku());
  dmInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      event.stopPropagation();
      sendDanmaku();
    }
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
    state.candidatesPending = '';
    state.streams = Array.isArray(payload.streams) ? payload.streams : [];
    if (payload.source && payload.source !== state.source) state.source = payload.source;
    if (state.source === 'bili') {
      state.biliQualities = Array.isArray(payload.qualities) ? payload.qualities : [];
      state.biliQn = Number(payload.qn) || (state.streams[0] && state.streams[0].level) || 0;
    } else {
      state.biliQualities = [];
      state.biliQn = 0;
    }
    chipSource.textContent = sourceLabel(state.source);
    for (const [id, el] of platBtns) el.dataset.on = id === state.source ? '1' : '0';
    paintAccount();
    titleEl.textContent = (state.mv && state.mv.name) || 'MV';
    singerEl.textContent = (state.mv && state.mv.singer) || '';
    if (Array.isArray(payload.candidates) && payload.candidates.length) {
      state.candidates = payload.candidates;
    }
    // 要等最终结果回来再重绘：切平台后列表立刻是这一家搜出来的，不用收起抽屉再开一次
    renderCandidates();
    fillCovers();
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

    // B 站：弹幕池 / 在线人数 / 三连数据都跟着这支视频走
    if (state.source === 'bili') {
      state.cid = Number((state.mv && state.mv.cid) || 0);
      state.aid = 0;
      state.stat = null;
      state.online = 0;
      paintDmToggle();
      paintStat();
      loadStat();
      loadDanmaku();
      refreshOnline();
      startDanmakuTick();
      startOnlinePoll();
    } else {
      stopDanmakuTick();
      stopOnlinePoll();
      clearDanmaku();
      state.stat = null;
      state.online = 0;
      state.cid = 0;
      state.aid = 0;
      paintStat();
    }
  }

  async function resolveCurrentSong(opts = {}) {
    const song = currentSong();
    if (!song) {
      setLoading(false);
      loadingText.textContent = '现在没有正在播放的歌';
      loadingBox.setAttribute('data-on', '1');
      return;
    }
    const tried = opts.from || state.source;
    state.song = song;
    state.mv = null;
    titleEl.textContent = song.title;
    singerEl.textContent = song.artist;
    chipQuality.textContent = '';
    setLoading(true, `正在找《${song.title}》的 MV（${sourceLabel(state.source)}）…`);

    // 搜索比「搜 + 逐个试流」快得多：先把候选列表铺出来，右边别空一大片。
    // B 站不走这一步——它搜索和取流都很快，先铺一套再整体换一套反而闪得难受。
    if (tried !== 'bili') {
      if (!state.candidates.length) {
        state.candidatesPending = sourceLabel(tried);
        renderCandidates();
      }
      folium.rpc
        .call('searchMv', { source: tried, keyword: `${song.title} ${song.artist}`.trim(), pageSize: 12 })
        .then((res) => {
          if (state.source !== tried) return;
          if (res && res.ok && Array.isArray(res.results) && res.results.length) {
            state.candidates = res.results;
          }
          state.candidatesPending = '';
          renderCandidates();
          fillCovers();
        })
        .catch(() => {});
    } else if (!state.candidates.length) {
      state.candidatesPending = sourceLabel(tried);
      renderCandidates();
    }

    // 这个平台没搜到就退回上一个平台，别把正在放的画面卡成空白
    const backOff = () => {
      state.candidatesPending = '';
      if (opts.fallback && opts.fallback !== state.source) {
        state.source = opts.fallback;
        for (const [id, el] of platBtns) el.dataset.on = id === opts.fallback ? '1' : '0';
        chipSource.textContent = sourceLabel(opts.fallback);
        paintAccount();
        renderCandidates();
        return sourceLabel(opts.fallback);
      }
      renderCandidates();
      return '';
    };
    const fail = (message) => {
      setLoading(false);
      const kept = backOff();
      const short = String(message || '').replace(/\s+/g, ' ').slice(0, 70);
      loadingText.textContent = kept
        ? `${sourceLabel(tried)}没搜到${short ? `（${short}）` : ''}，还留在${kept}`
        : short || '没找到这支 MV';
      loadingBox.setAttribute('data-on', '1');
      if (kept) {
        setTimeout(() => {
          if (!state.loading) loadingBox.setAttribute('data-on', '0');
        }, 3200);
      }
    };

    let result;
    try {
      result = await folium.rpc.call('resolveBySong', {
        source: opts.from || state.source,
        title: song.title,
        artist: song.artist,
        durationSec: song.durationSec,
      });
    } catch (err) {
      fail(`搜不到：${String((err && err.message) || err)}`);
      return;
    }
    if (!result || !result.ok) {
      fail((result && result.error) || '没找到这支 MV');
      return;
    }
    applyMv(result);
  }

  let reResolveAt = 0;
  let reResolveStreak = 0;

  async function reResolve() {
    if (!state.open || state.loading) return;
    const nowKey = String((state.mv && (state.mv.key || state.mv.hash || state.mv.id)) || '');
    if (!nowKey) {
      await resolveCurrentSong();
      return;
    }
    // 熔断：60 秒内最多换两次流。以前没上限，坏链会换一条断一条、一直黑屏转圈，
    // 就是用户看到的「不停闪」。超了就停手，明确让用户换一支。
    const nowMs = Date.now();
    if (nowMs - reResolveAt > 60000) reResolveStreak = 0;
    if (reResolveStreak >= 2) {
      reResolveAt = nowMs;
      setLoading(false);
      loadingText.textContent = '这条源连着断，先停在这，点「换源」换一支';
      loadingBox.setAttribute('data-on', '1');
      setTimeout(() => {
        if (!state.loading) loadingBox.setAttribute('data-on', '0');
      }, 3200);
      showToast('源不稳，换一支更稳');
      return;
    }
    reResolveAt = nowMs;
    reResolveStreak += 1;
    setLoading(true, '正在重新取流…');
    let failMsg = '';
    try {
      const result = await folium.rpc.call('resolveByKey', { source: state.source, key: nowKey });
      if (result && result.ok) {
        const keep = Number(video.currentTime) || 0;
        state.streams = result.streams;
        if (Array.isArray(result.qualities) && result.qualities.length) state.biliQualities = result.qualities;
        if (result.qn) state.biliQn = Number(result.qn);
        const target = state.streams.some((s) => s.level === state.level) ? state.level : state.streams[state.streams.length - 1].level;
        state.level = target;
        const stream = pickStream(target);
        const qualityLabel = (stream && stream.label) || levelLabel(target);
        chipQuality.textContent = qualityLabel;
        qualityText.textContent = qualityLabel;
        renderSelect();
        video.src = stream.url;
        video.load();
        errorStreak = 0;
        video.addEventListener('loadedmetadata', function once() {
          video.removeEventListener('loadedmetadata', once);
          if (keep > 0) video.currentTime = Math.min(keep, (video.duration || keep) - 0.2);
          const attempt = video.play();
          if (attempt && typeof attempt.catch === 'function') attempt.catch(() => {});
          renderProgress();
        });
        if (state.source === 'bili') {
          // 换了新链，弹幕时间轴跟着当前画面走
          state.dmIndex = 0;
          state.dmLast = 0;
          while (
            state.dmIndex < state.dmList.length &&
            state.dmList[state.dmIndex].t < (video.currentTime || 0)
          ) {
            state.dmIndex += 1;
          }
        }
      } else {
        failMsg = (result && result.error) || '重新取流失败';
      }
    } catch (err) {
      failMsg = `重新取流失败：${String((err && err.message) || err)}`;
    } finally {
      setLoading(false);
    }
    // 提示放在 finally 之后：setLoading(false) 会顺手把遮罩关掉，先设也看不见
    if (failMsg) {
      loadingText.textContent = failMsg;
      loadingBox.setAttribute('data-on', '1');
      setTimeout(() => {
        if (!state.loading) loadingBox.setAttribute('data-on', '0');
      }, 2400);
    }
  }

  async function switchTo(candidate) {
    const source = candidate.source || state.source;
    const key = String(candidate.hash || candidate.id || '');
    if (!key) return;
    setLoading(true, `正在切到《${candidate.name}》（${sourceLabel(source)}）…`);
    try {
      const result = await folium.rpc.call('resolveByKey', { source, key });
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
    closeDmPanel();
    stopDanmakuTick();
    stopOnlinePoll();
    clearDanmaku();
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
    // 正在弹幕输入框打字：空格、方向键都归输入框，别顺手暂停/快进
    const typing =
      event.target === dmInput ||
      (document.activeElement && document.activeElement === dmInput);
    if (typing && key !== 'Escape' && key !== 'Enter') return;
    if (key === 'Escape') {
      event.preventDefault();
      if (dmPanel.getAttribute('data-open') === '1') closeDmPanel();
      else if (state.drawerOpen) closeDrawer();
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
   * 设置：账号凭证字段
   *
   * 宿主的凭证库（api.secrets）只认「这一轮里窗口声明过的 secret 字段」：
   * 主进程直接 set 一个没声明过的 key，值会一直挂在「等声明」上，永远落不了盘，
   * 于是扫码登上了、重启又变回没登录 —— 每次都重点就是这个原因。
   * 所以必须把 qqAuth / biliAuth 在这里声明成 secret 型设置项：
   * 声明之后主进程写的值才真正进 mods-data/<id>/secrets.json，重启还在；
   * 这两个字段顺带也是「扫码不顺利时手动粘贴 Cookie」的兜底入口。
   * ---------------------------------------------------------------- */

  if (canSecretSetting) {
    folium.registries.settingsSections.register({
      id: 'cinema-account',
      label: label('MV 影院 · 账号', 'MV cinema · account'),
      description: label(
        '扫码登录一次就写进系统凭证库，重启不用再登。扫码不顺利时，也可以把浏览器里的 Cookie 粘进对应输入框。',
        'Sign in once and the cookie stays in the OS credential store. If the QR flow fails, paste the cookie instead.',
      ),
      settings: [
        {
          key: 'qqAuth',
          type: 'secret',
          label: label('QQ 音乐 Cookie', 'QQ Music cookie'),
          description: label(
            '扫码成功后自动写入；也可以手动粘贴 qm_keyst=…（可带 uin=…）。',
            'Written by the QR sign-in; or paste qm_keyst=… (uin optional).',
          ),
        },
        {
          key: 'biliAuth',
          type: 'secret',
          label: label('B 站 Cookie', 'bilibili cookie'),
          description: label(
            '扫码成功后自动写入；也可以手动粘贴 SESSDATA=…（可带 bili_jct=…、DedeUserID=…）。',
            'Written by the QR sign-in; or paste SESSDATA=… (bili_jct and DedeUserID optional).',
          ),
        },
      ],
    });
  }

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
  refreshQQState().catch(() => {});
  paintAccount();

  /* ---------------------------------------------------------------- *
   * 退出
   * ---------------------------------------------------------------- */

  return () => {
    disposed = true;
    stopQQPoll();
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
