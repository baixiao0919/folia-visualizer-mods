// mods/mv-export-button/client.mjs
// 通用 MV 下载：在播放条底部放一枚下载按钮。
// 文字PV 家族激活时整枚按钮静默隐藏，把位置让给文字PV 自己的下载键。


/** 同时只保留一个浮窗实例，避免播放条收起又展开后叠出第二个。 */
let openPopover = null;

/** 整首歌的音频只缓存在模组自己这里；停用模组时释放，不挂到 window 上。 */
let audioCache = { src: '', blob: null };

/** 1.2.0 起只出 16:9：竖屏等比例导出走不通（会拉伸），保留画面比例选择没有意义。 */
const RATIOS = [
  { id: '16:9', label: '16:9', hint: '', enHint: '', ratio: 16 / 9, portrait: false },
];

const SIZES = [
  { id: 'native', label: '原画', short: 1080 },
];

const FPS = [60];

const ratioById = (id) => RATIOS.find((item) => item.id === id) || RATIOS[0];

const sizeById = (id) => SIZES.find((item) => item.id === id) || SIZES[0];

/** 短边固定，长边按比例算；横屏比例保持横版，竖屏比例保持竖版。 */
const dimensionsFor = (aspect, shortSide) => {
  const long = Math.round(shortSide * ratioById(aspect).ratio);
  return ratioById(aspect).portrait
    ? { width: shortSide, height: long }
    : { width: long, height: shortSide };
};

/**
 * 直接把目标画布交给宿主：竖屏就按窄屏排版，由动画自己重排，不做 16:9 拉伸，也不补边。
 * 宿主上限是 3840×2160，所以 9:16 / 3:4 / 4:5 的 4K 目标高度会超限，只保留可用的档位。
 */
const targetDimensionsFor = (aspect, sizeId) => dimensionsFor(aspect, sizeById(sizeId).short);

const isQualityAvailable = (aspect, sizeId) => {
  const target = targetDimensionsFor(aspect, sizeId);
  return target.width <= 3840 && target.height <= 2160;
};

const qualityFor = (aspect, sizeId, fps) => {
  const size = sizeById(sizeId);
  const target = targetDimensionsFor(aspect, sizeId);
  const tag = `${String(aspect).replace(':', 'x')} · ${size.label} · ${fps}`;
  return {
    id: `${aspect}-${sizeId}-${fps}`,
    aspect,
    label: `${aspect} · ${size.label} · ${fps}`,
    fileTag: tag,
    width: target.width,
    height: target.height,
    outputWidth: target.width,
    outputHeight: target.height,
    fit: false,
    fps,
  };
};

const dbg = (...args) => { try { console.log('[mv-export]', ...args); } catch { /* 忽略 */ } };

const ICON_DOWNLOAD = '<svg aria-hidden="true" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4.2v8.6"/><path d="M8.6 9.6L12 13l3.4-3.4"/><path d="M5.2 15.4v3.1c0 .8.6 1.4 1.4 1.4h10.8c.8 0 1.4-.6 1.4-1.4v-3.1"/></svg>';
const ICON_SPIN = '<svg aria-hidden="true" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M12 4.2a7.8 7.8 0 1 1-5.52 2.28"><animateTransform attributeName="transform" type="rotate" from="0 12 12" to="360 12 12" dur="0.9s" repeatCount="indefinite"/></path></svg>';
const ICON_OK = '<svg aria-hidden="true" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.4l4.2 4.2L19 6.8"/></svg>';
const ICON_FAIL = '<svg aria-hidden="true" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M12 6.2v7.4"/><path d="M12 17.8v.2"/></svg>';

const state = {
  state: 'idle',
  text: '',
  listeners: new Set(),
};

/** 宿主导出进度（只关心本模组发起的那一次）。percent 为 0~100 的整数。 */
const exportProgress = { percent: 0, phase: '', frame: 0, totalFrames: 0 };

/**
 * 订阅宿主导出的逐帧进度：preload 已经把这个接口暴露给页面，
 * 模组脚本和宿主同处一个渲染进程，直接拿就是真实百分比，不用自己估。
 */
const subscribeHostProgress = (onChange) => {
  try {
    const mods = window.electron && window.electron.mods;
    if (!mods || typeof mods.onExportProgress !== 'function') return () => {};
    return mods.onExportProgress((info) => {
      if (!info || info.modId !== 'mv-export-button') return;
      onChange(info);
    });
  } catch {
    return () => {};
  }
};

const setState = (next, text = '') => {
  state.state = next;
  state.text = text;
  state.listeners.forEach((fn) => { try { fn(next, text); } catch { /* 单个按钮出错不影响其它 */ } });
};

/**
 * 播放条会自动收起，按钮跟着藏起来时进度就看不见了。
 * 导出期间挂一张固定的进度浮卡：大号百分比 + 进度条 + 当前阶段，
 * 只画视觉器的离屏渲染不会把它带进成片，所以可以放心一直显示。
 */
let badgeEl = null;
let badgeParts = null;
/** 当前这首歌的歌词行（宿主在歌词加载完成后广播一次），导出时用来跳过片头的制作信息。 */
let cachedLyricLines = null;
/** 采集整窗时浮卡会被一起录进成片，那时候撤掉；离线渲染不需要撤。 */
let badgeMuted = false;

const ensureBadge = () => {
  if (badgeEl) return badgeParts;
  badgeEl = document.createElement('div');
  badgeEl.style.cssText = [
    'position:fixed', 'left:50%', 'bottom:96px', 'transform:translateX(-50%)',
    'z-index:2147482000', 'display:flex', 'flex-direction:column', 'gap:9px',
    'width:268px', 'padding:13px 15px 12px', 'border-radius:16px',
    'background:rgba(16,16,20,.92)', 'color:#f5f5f7',
    'border:1px solid rgba(255,255,255,.13)',
    'box-shadow:0 18px 44px rgba(0,0,0,.45)',
    'backdrop-filter:blur(18px)', '-webkit-backdrop-filter:blur(18px)',
    'font:600 12px/1.25 ui-sans-serif,system-ui,-apple-system,"PingFang SC",sans-serif',
    'font-variant-numeric:tabular-nums', 'pointer-events:none', 'user-select:none',
  ].join(';');

  const head = document.createElement('div');
  head.style.cssText = 'display:flex;align-items:center;gap:8px;';
  const spin = document.createElement('span');
  spin.style.cssText = 'display:inline-flex;color:#a78bfa;';
  spin.innerHTML = ICON_SPIN;
  const title = document.createElement('span');
  title.style.cssText = 'flex:1 1 auto;color:rgba(245,245,247,.92);letter-spacing:.2px;';
  title.textContent = 'MV 导出中';
  const pct = document.createElement('span');
  pct.style.cssText = 'font:700 17px/1 ui-sans-serif,system-ui,"PingFang SC",sans-serif;color:#e9e9ee;';
  pct.textContent = '0%';
  head.append(spin, title, pct);

  const track = document.createElement('div');
  track.style.cssText = 'height:6px;border-radius:3px;background:rgba(255,255,255,.13);overflow:hidden;';
  const fill = document.createElement('div');
  fill.style.cssText = [
    'height:100%', 'width:0%', 'border-radius:3px',
    'background:linear-gradient(90deg,#7dd3fc,#a78bfa)',
    'transition:width .18s linear',
  ].join(';');
  track.appendChild(fill);

  const foot = document.createElement('div');
  foot.style.cssText = 'font:500 10.5px/1.3 ui-sans-serif,system-ui,"PingFang SC",sans-serif;color:rgba(245,245,247,.62);';
  foot.textContent = '准备中…';

  badgeEl.append(head, track, foot);
  document.body.appendChild(badgeEl);
  badgeParts = { pct, fill, foot, spin };
  return badgeParts;
};

const PHASE_TEXT = {
  waiting: '等待渲染器…',
  rendering: '渲染画面',
  done: '画面渲染完成',
  error: '出错了',
};

const paintBadge = (next, text) => {
  if (next !== 'busy' || badgeMuted) {
    if (badgeEl) { badgeEl.remove(); badgeEl = null; badgeParts = null; }
    return;
  }
  const parts = ensureBadge();
  if (!parts) return;

  const raw = String(text || '').trim();
  const muxing = raw === '合成';
  const percent = muxing ? 100 : Math.max(0, Math.min(100, Math.round(Number(exportProgress.percent) || 0)));
  parts.pct.textContent = `${percent}%`;
  parts.fill.style.width = `${percent}%`;

  if (muxing) {
    parts.foot.textContent = '合成音频（ffmpeg）…';
    return;
  }
  const phase = String(exportProgress.phase || '');
  const label = PHASE_TEXT[phase] || '渲染画面';
  const frames = Number(exportProgress.totalFrames) > 0
    ? `${Math.min(Number(exportProgress.frame) || 0, exportProgress.totalFrames)} / ${exportProgress.totalFrames} 帧`
    : '';
  parts.foot.textContent = frames ? `${label} · ${frames}` : label;
};

/** 整窗录制时把浮动进度条直接撤掉（它已经画在屏幕上了，会被录进成片）。 */
const muteBadge = () => {
  badgeMuted = true;
  if (badgeEl) { badgeEl.remove(); badgeEl = null; }
};

/**
 * 录整窗时播放条本身也在画面里：用一条 !important 样式把底部胶囊临时藏掉
 * （React 会重建节点，所以不靠改元素 inline style，改挂一条按类名匹配的规则），录完撤掉。
 */
const CHROME_STYLE_ID = 'mv-export-chrome-guard';
const SHADOW_STYLE_ID = 'mv-export-chrome-guard-shadow';
// 模组 UI 挂在自己的 shadow root 里（样式隔离），顶层样式表管不到，只能逐个 shadow 根注入。
const SHADOW_HIDE_RULES = [
  '.rtp-chip-btn{visibility:hidden !important;opacity:0 !important}',
  '.rtp-chips{visibility:hidden !important;opacity:0 !important}',
  '.rtp-panel{visibility:hidden !important;opacity:0 !important}',
].join('\n');

const hidePlayBar = () => {
  try {
    let style = document.getElementById(CHROME_STYLE_ID);
    if (!style) {
      style = document.createElement('style');
      style.id = CHROME_STYLE_ID;
      style.textContent = [
        'html[data-mv-recording="1"] [class*="backdrop-blur-xl"][class*="shadow-2xl"][class*="overflow-hidden"]{visibility:hidden !important}',
        'html[data-mv-recording="1"] [class*="left-1/2"][class*="z-60"]{visibility:hidden !important}',
        'html[data-mv-recording="1"] .dock-companion{visibility:hidden !important;opacity:0 !important}',
        'html[data-mv-recording="1"] [class*="pointer-events-none fixed w-max"]{visibility:hidden !important}',
        'html[data-mv-recording="1"] [data-folium-slot="progress.trailing"]{visibility:hidden !important}',
        'html[data-mv-recording="1"] .rtp-chip-btn{visibility:hidden !important}',
        'html[data-mv-recording="1"] .rtp-chips{visibility:hidden !important}',
        'html[data-mv-recording="1"] .status-toast{visibility:hidden !important;opacity:0 !important}',
        'html[data-mv-recording="1"] [class*="status-toast"]{visibility:hidden !important;opacity:0 !important}',
      ].join('\n');
      document.head.appendChild(style);
    }
    document.documentElement.dataset.mvRecording = '1';

    const injected = new Set();
    const guardShadows = () => {
      try {
        for (const el of document.querySelectorAll('*')) {
          const root = el.shadowRoot;
          if (!root || injected.has(root)) continue;
          if (!root.querySelector('[class*="rtp"]') && !root.querySelector('[class*="backdrop-blur"]')) continue;
          const sheet = document.createElement('style');
          sheet.id = SHADOW_STYLE_ID;
          sheet.textContent = SHADOW_HIDE_RULES;
          (root.head || root).appendChild(sheet);
          injected.add(root);
        }
      } catch { /* 忽略 */ }
    };
    guardShadows();
    const timer = setInterval(guardShadows, 500);

    return () => {
      try { clearInterval(timer); } catch { /* 忽略 */ }
      try { delete document.documentElement.dataset.mvRecording; } catch { /* 忽略 */ }
      try { style.remove(); } catch { /* 忽略 */ }
      for (const root of injected) {
        try { const sheet = root.getElementById ? root.getElementById(SHADOW_STYLE_ID) : null; if (sheet) sheet.remove(); } catch { /* 忽略 */ }
      }
    };
  } catch {
    return () => {};
  }
};

const toast = (folium, text, type = 'info') => {
  try { folium.ui?.toast?.(text, { type }); } catch { /* 没有 toast 就静默 */ }
};

/**
 * 文字PV 整个家族（含自用迭代版）都在台时让出按钮位置。
 * 只按公开的模式前缀判断，不在代码里绑定任何一个具体实验模组的 id。
 */
const isKineticFamily = (folium) => {
  try {
    const mode = folium.visualizer?.getMode?.();
    return typeof mode === 'string' && mode.startsWith('mod:visualizer-kinetic');
  } catch {
    return false;
  }
};

const songTitle = (folium) => {
  try { return String(folium.playback.getState().song?.title || 'MV'); } catch { return 'MV'; }
};

const fmtClock = (seconds) => {
  const n = Math.max(0, Math.round(Number(seconds) || 0));
  return `${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}`;
};

const cleanPath = (value) => String(value || '')
  .trim()
  .replace(/^["']+|["']+$/g, '')
  .trim();

/** 下拉里的歌词副行：压掉换行和多余空白，太长就截断加省略号。 */
const lyricSnippet = (text, limit = 16) => {
  const flat = String(text || '').replace(/\s+/g, ' ').trim();
  if (!flat) return '（这一句没有歌词文本）';
  return flat.length > limit ? `${flat.slice(0, limit)}…` : flat;
};

/** 歌词源里会混进“词：方文山 / 编曲：…”这类制作信息，按句导出时把它们当歌词选项没意义。 */
const CREDIT_LINE = /^(作词|作曲|编曲|制作人|监制|出品|演唱|原唱|词|曲|混音|母带|录音|吉他|贝斯|鼓|键盘|弦乐|和声|填词|谱曲)\s*[:：]/;

const getLyricLines = (folium) => {
  try {
    return [...folium.lyrics.getLines()]
      .filter((line) => String(line.fullText || '').trim())
      .map((line) => ({
        text: String(line.fullText || '').trim(),
        startTime: Number(line.startTime) || 0,
        endTime: Number(line.endTime) || 0,
      }))
      .filter((line) => !CREDIT_LINE.test(line.text) && !/^\S[\s\S]{0,28}\s-\s\S+$/.test(line.text))
      // 纯符号行（“......”“…”）在画面里只是装饰，不能当歌词选项。
      .filter((line) => /[\p{L}\p{N}]/u.test(line.text));
  } catch {
    return [];
  }
};

const sanitizeName = (name) => String(name || 'MV')
  .replace(/[\\/:*?"<>|]/g, ' ')
  .replace(/\s+/g, ' ')
  .trim()
  .slice(0, 80) || 'MV';

const base64OfBlob = (blob) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => {
    const text = String(reader.result || '');
    resolve(text.slice(text.indexOf(',') + 1));
  };
  reader.onerror = () => reject(reader.error || new Error('read-audio-failed'));
  reader.readAsDataURL(blob);
});

/** 不让取音频/上传分片把按钮永远卡在转圈；超时就按无声版继续。 */
const waitWithTimeout = (promise, ms, fallback) => new Promise((resolve) => {
  const timer = setTimeout(() => resolve(fallback), ms);
  promise.then(
    (value) => { clearTimeout(timer); resolve(value); },
    (error) => { clearTimeout(timer); resolve({ ok: false, reason: String(error?.message || error) }); },
  );
});

/*
 * 音频来源就是播放页的 <audio>。folia-mod:// 支持 Range，分 6 路并行取；
 * 远端流不支持 Range 时退回整段 fetch，避免只拿到两个字节。
 */
const fetchAudioBlob = async (folium) => {
  let src = '';
  try {
    const el = document.querySelector('audio');
    src = el ? (el.currentSrc || el.src || '') : '';
  } catch { src = ''; }
  if (!src) return { ok: false, reason: 'no-audio' };
  if (!/^(folia-mod|file|blob|https?):/i.test(src)) return { ok: false, reason: 'bad-audio-url' };

  const cache = audioCache;
  if (cache.src === src && cache.blob) {
    return { ok: true, blob: cache.blob, name: `${songTitle(folium)}.audio` };
  }

  const grab = async (range) => {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 20000);
    try {
      return await fetch(src, { headers: { Range: range }, cache: 'no-store', signal: ctl.signal });
    } finally {
      clearTimeout(timer);
    }
  };

  let blob = null;
  try {
    const probe = await grab('bytes=0-1');
    const total = Number((probe.headers.get('content-range') || '').split('/')[1] || 0);
    if (!total) {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 45000);
      try {
        const full = await fetch(src, { cache: 'no-store', signal: ctl.signal });
        if (!full.ok) throw new Error(`audio ${full.status}`);
        blob = await full.blob();
      } finally {
        clearTimeout(timer);
      }
    } else {
      const chunk = 2 * 1024 * 1024;
      const starts = [];
      for (let s = 0; s < total; s += chunk) starts.push(s);
      const out = new Uint8Array(total);
      let next = 0;
      const worker = async () => {
        while (next < starts.length) {
          const s = starts[next++];
          const e = Math.min(total, s + chunk) - 1;
          const res = await grab(`bytes=${s}-${e}`);
          if (!res.ok && res.status !== 206) throw new Error(`audio range ${res.status}`);
          out.set(new Uint8Array(await res.arrayBuffer()), s);
        }
      };
      await Promise.all(Array.from({ length: Math.min(6, starts.length) }, worker));
      blob = new Blob([out]);
    }
  } catch (error) {
    return { ok: false, reason: String(error?.message || error) };
  }

  cache.src = src;
  cache.blob = blob;
  return { ok: true, blob, name: `${songTitle(folium)}.audio` };
};

/** 把音频分片交给主进程写临时文件；每片 512KB，避免一次性塞几十 MB JSON。 */
const sendAudio = async (folium, blob) => {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  await folium.rpc.call('audio-start', {});
  const CHUNK = 512 * 1024;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    const part = bytes.subarray(i, Math.min(bytes.length, i + CHUNK));
    const data = await base64OfBlob(new Blob([part]));
    await folium.rpc.call('audio-chunk', { data });
  }
  return await folium.rpc.call('audio-end', {});
};

/* ------------------------------------------------------------------ 实时录制
 *
 * 1.2.0 的主通道：宿主画布本身就画着整屏画面（视觉器 + 歌词都在这张 canvas 上），
 * 所以直接录 canvas 就是所见即所得，既不依赖宿主的 ffmpeg，也不需要离线逐帧渲染。
 *
 * 代价只有一条：录制是 1 倍速实时的，导出多久就要走多久；换来的是 100% 准的进度、
 * 不再要求装 ffmpeg、输出直接是 MP4。
 * ------------------------------------------------------------------------ */

const LIVE_MIMES = [
  'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
  'video/mp4',
  'video/webm;codecs=vp9,opus',
  'video/webm',
];

const pickMime = () => {
  if (typeof MediaRecorder === 'undefined') return '';
  for (const type of LIVE_MIMES) {
    try { if (MediaRecorder.isTypeSupported(type)) return type; } catch { /* 继续试下一个 */ }
  }
  return '';
};

/** 目标画布：按「填满裁切」把画面缩放进去 —— 不拉伸、不补边。 */
const paintStage = (ctx2d, source, width, height) => {
  const sw = Math.max(1, source.videoWidth || source.width || 1);
  const sh = Math.max(1, source.videoHeight || source.height || 1);
  const scale = Math.max(width / sw, height / sh);
  const dw = sw * scale;
  const dh = sh * scale;
  ctx2d.drawImage(source, (width - dw) / 2, (height - dh) / 2, dw, dh);
};

/**
 * 抓窗口画面（1.2.3 起的主通道）。
 *
 * 播放页的视觉器画在 WebGL 画布里：preserveDrawingBuffer 是关的，`drawImage` / `toDataURL`
 * 拿到的是全黑，`canvas.captureStream()` 在这台机器上同样只出黑帧。所以改成让主进程给出
 * 窗口的采集源 id，这里用 desktop 采集拿整窗画面 —— 屏幕上是什么，录下来就是什么。
 */
const acquireWindowCapture = async (folium) => {
  try {
    const info = await folium.rpc.call('capture-source', {});
    if (!info?.ok) return null;
    const md = navigator.mediaDevices;
    if (!md) return null;
    let stream = null;
    if (typeof md.getDisplayMedia === 'function') {
      stream = await md.getDisplayMedia({ video: { cursor: 'never' }, audio: false });
    }
    if (!stream || !stream.getVideoTracks().length) return null;
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;
    await video.play().catch(() => {});
    return { video, stream };
  } catch {
    return null;
  } finally {
    try { await folium.rpc.call('capture-release', {}); } catch { /* 忽略 */ }
  }
};

/** 同一个 <audio> 只能建一次 MediaElementSource，缓存住，重复导出复用。 */
const audioGraphs = new WeakMap();

/**
 * 直接从正在播放的元素上取音频轨：
 * 不下载整首、和画面同一个播放时钟，导出不会再等几十兆的 Range。
 *
 * 注意：宿主自己已经把这个元素接进了它的 WebAudio 图（再 createMediaElementSource 会
 * 报 InvalidStateError），所以先走元素自带的 captureStream —— 它不抢图，实测能拿到真声音。
 */
const acquireLiveAudio = async (audioEl, Ctx) => {
  if (!audioEl) return null;
  try {
    if (typeof audioEl.captureStream === 'function') {
      const stream = audioEl.captureStream();
      const track = stream.getAudioTracks()[0];
      if (track) {
        return { track, release: () => { try { track.stop(); } catch { /* 忽略 */ } } };
      }
    }
  } catch { /* 跨源或策略拒绝，下面再试 WebAudio */ }

  if (typeof Ctx !== 'function') return null;
  try {
    let graph = audioGraphs.get(audioEl);
    if (!graph) {
      const ac = new Ctx();
      const node = ac.createMediaElementSource(audioEl);
      const dest = ac.createMediaStreamDestination();
      node.connect(dest);
      node.connect(ac.destination); // 用户还得听得见
      graph = { ac, node, dest };
      audioGraphs.set(audioEl, graph);
    }
    if (graph.ac.state === 'suspended') { try { await graph.ac.resume(); } catch { /* 忽略 */ } }
    const track = graph.dest.stream.getAudioTracks()[0];
    if (!track) return null;
    return { track, release: () => {} };
  } catch {
    return null;
  }
};

const startLiveExport = async (folium, quality, options = {}) => {
  if (state.state === 'busy') return;
  if (isKineticFamily(folium)) return;

  if (typeof MediaRecorder === 'undefined') {
    toast(folium, '这个版本不支持录制导出', 'error');
    return;
  }

  const width = Math.round(Number(quality.width) || 1920);
  const height = Math.round(Number(quality.height) || 1080);
  const fps = Math.max(10, Math.min(60, Math.round(Number(quality.fps) || 30)));
  const mime = pickMime();
  if (!mime) {
    toast(folium, '这个版本不支持录制导出', 'error');
    return;
  }

  const begin = folium.playback.getState();
  const duration = Number(begin.duration) || 0;
  const originalPos = Number(begin.position) || 0;
  const wasPlaying = begin.state === 'playing';
  const pickedFrom = Number(options.fromSec);
  const pickedTo = Number(options.toSec);
  const startSec = Number.isFinite(pickedFrom)
    ? Math.max(0, pickedFrom)
    : (options.fromCurrent ? Math.max(0, originalPos) : 0);
  const rawEnd = Number.isFinite(pickedTo) && pickedTo > startSec ? pickedTo : (duration || 0);
  const endSec = duration > 0 ? Math.min(rawEnd || duration, duration) : rawEnd;
  const total = Math.max(1, Math.round((endSec - startSec) * 100) / 100);

  setState('busy', '');
  exportProgress.percent = 0;
  exportProgress.phase = 'prepare';

  const song = songTitle(folium);
  let audioCtx = null;
  let decodedBuffer = null;
  let releaseAudio = () => {};
  let recorder = null;
  let bufferSource = null;
  let stream = null;
  let done = false;
  let aborted = '';
  let rafId = 0;
  let tickId = 0;
  let originAt = 0;
  let source = null;
  let winCap = null;
  let restoreChrome = () => {};

  const stopTracks = () => {
    try { stream?.getTracks?.().forEach((track) => track.stop()); } catch { /* 忽略 */ }
    try { winCap?.stream?.getTracks?.().forEach((track) => track.stop()); } catch { /* 忽略 */ }
  };

  const paintLoop = (ctx2d) => {
    if (done) return;
    try { paintStage(ctx2d, source, width, height); } catch { /* 画布可能被宿主重建，跳过这帧 */ }
    rafId = requestAnimationFrame(() => paintLoop(ctx2d));
  };

  const finish = async () => {
    if (done) return;
    done = true;
    if (rafId) cancelAnimationFrame(rafId);
    if (tickId) window.clearInterval(tickId);
    try { bufferSource?.stop(); } catch { /* 已经结束 */ }
    try { releaseAudio(); } catch { /* 忽略 */ }
    stopTracks();
    try { restoreChrome(); } catch { /* 忽略 */ }
    restoreChrome = () => {};
    badgeMuted = false;
    try { folium.rpc.call('progress', { percent: -1 }); } catch { /* 忽略 */ }
    try { await audioCtx?.close(); } catch { /* 忽略 */ }
    // 把播放位置还给用户：导出把歌从头放了一遍，不能就这么停在结尾。
    try { folium.playback.seek(originalPos); } catch { /* 忽略 */ }
    if (!wasPlaying) { try { folium.playback.pause(); } catch { /* 忽略 */ } }
  };

  try {
    setState('busy', '');
    const audioEl = document.querySelector('audio');
    const Ctx = window.AudioContext || window.webkitAudioContext;
    let audioTrack = null;

    const live = await acquireLiveAudio(audioEl, Ctx);
    if (live?.track) {
      audioTrack = live.track;
      releaseAudio = live.release;
    }
    if (!audioTrack) {
      // 兜底：老路，按 Range 把整首拉下来再解码（源站慢的时候要等一会儿）。
      const fetched = await fetchAudioBlob(folium);
      if (!fetched.ok) throw new Error('取不到音频');
      audioCtx = new Ctx();
      if (audioCtx.state === 'suspended') { try { await audioCtx.resume(); } catch { /* 忽略 */ } }
      decodedBuffer = await audioCtx.decodeAudioData(await fetched.blob.arrayBuffer());
      const audioDest = audioCtx.createMediaStreamDestination();
      bufferSource = audioCtx.createBufferSource();
      bufferSource.buffer = decodedBuffer;
      bufferSource.connect(audioDest);
      audioTrack = audioDest.stream.getAudioTracks()[0];
    }

    const stage = document.createElement('canvas');
    stage.width = width;
    stage.height = height;
    const ctx2d = stage.getContext('2d', { alpha: false });
    if (!ctx2d) throw new Error('画布不可用');
    ctx2d.fillStyle = '#000000';
    ctx2d.fillRect(0, 0, width, height);

    // 先试整窗采集（所见即所得）；拿不到再退回宿主画布。
    winCap = await acquireWindowCapture(folium);
    source = winCap?.video || document.querySelector('canvas');
    if (!source) throw new Error('当前页面没有可录的画面');
    let outWidth = width;
    let outHeight = height;
    let outFps = fps;
    if (winCap) { muteBadge(); restoreChrome = hidePlayBar(); }
    else { badgeMuted = false; }
    dbg('capture source', { window: Boolean(winCap), videoW: source.videoWidth || source.width, videoH: source.videoHeight || source.height });

    let mixed;
    if (winCap?.stream?.getVideoTracks?.().length) {
      // 1.2.4：直接录窗口流。本机 canvas.captureStream() 只出黑帧，所以不做画布中转，
      // 桌面采集的原生像素 + 音频轨直接进 MediaRecorder（分辨率＝窗口内容真实像素）。
      const track = winCap.stream.getVideoTracks()[0];
      const settings = typeof track.getSettings === 'function' ? track.getSettings() : {};
      outWidth = Math.round(Number(settings.width) || width);
      outHeight = Math.round(Number(settings.height) || height);
      outFps = Math.round(Number(settings.frameRate) || fps);
      const tracks = [track];
      if (audioTrack) tracks.push(audioTrack);
      mixed = new MediaStream(tracks);
    } else {
      await new Promise((resolve) => setTimeout(resolve, 220));
      paintStage(ctx2d, source, width, height);
      paintLoop(ctx2d);
      stream = stage.captureStream(fps);
      const tracks = [...stream.getVideoTracks()];
      if (audioTrack) tracks.push(audioTrack);
      mixed = new MediaStream(tracks);
    }

    dbg('audio ready', { track: Boolean(audioTrack), live: Boolean(live), outWidth, outHeight, outFps });
    const pixelRate = outWidth * outHeight * Math.min(outFps, 60);
    const bitrate = Math.round(Math.min(40e6, Math.max(6e6, pixelRate * 0.14)));
    recorder = new MediaRecorder(mixed, { mimeType: mime, videoBitsPerSecond: bitrate, audioBitsPerSecond: 192000 });
    const chunks = [];
    recorder.ondataavailable = (event) => { if (event.data && event.data.size) chunks.push(event.data); };
    const stopped = new Promise((resolve) => { recorder.onstop = () => resolve(); });

    const saved = await folium.rpc.call('rec-start', {
      title: song,
      quality: winCap ? `${outWidth}x${outHeight}` : (quality.fileTag || quality.label),
      ext: mime.includes('mp4') ? '.mp4' : '.webm',
    });
    if (!saved?.ok) throw new Error(saved?.error || 'rec-start');

    folium.playback.seek(startSec);
    await new Promise((resolve) => setTimeout(resolve, 120));

    originAt = performance.now();
    dbg('recording', { mime, bitrate, file: saved?.path, total, startSec });
    recorder.start(1000);
    if (bufferSource && decodedBuffer) {
      const offset = Math.min(startSec, Math.max(0, decodedBuffer.duration - 0.05));
      try { bufferSource.start(0, offset, total); } catch { /* 越界就静音录 */ }
    }
    folium.playback.play();
    exportProgress.phase = 'record';

    // 录制期一律不弹 toast：整窗采集会把提示一起录进成片，进度只看按钮百分比和任务栏。

    await new Promise((resolve) => {
      let lastReport = -10;
      tickId = window.setInterval(() => {
        const elapsed = (performance.now() - originAt) / 1000;
        const percent = Math.max(0, Math.min(99, (elapsed / total) * 100));
        exportProgress.percent = percent;
        exportProgress.phase = 'record';
        setState('busy', `${Math.round(percent)}%`);
        if (Math.round(percent) - lastReport >= 2) {
          lastReport = Math.round(percent);
          folium.rpc.call('progress', { percent }).catch(() => {});
        }
        // 录制靠「播放位置」推进画面：用户中途暂停/拖进度会让音画错位，直接中止比交个坏片好。
        try {
          const now = folium.playback.getState();
          const drift = Math.abs((Number(now.position) || 0) - (startSec + elapsed));
          if (Number(now.duration) && Math.abs((Number(now.duration) || 0) - duration) > 1) {
            aborted = '歌曲变了';
          } else if (drift > 2.5) {
            aborted = '播放位置被改动';
          }
        } catch { /* 读不到状态就只按时间收尾 */ }
        if (aborted || elapsed >= total) {
          window.clearInterval(tickId);
          tickId = 0;
          resolve();
        }
      }, 200);
    });

    dbg('stop requested', { aborted, elapsed: +((performance.now() - originAt) / 1000).toFixed(2) });
    if (recorder.state !== 'inactive') recorder.stop();
    await stopped;
    dbg('stopped', { chunks: chunks.length });
    stopTracks();
    try { restoreChrome(); } catch { /* 忽略 */ }
    restoreChrome = () => {};
    if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }

    if (aborted) {
      await folium.rpc.call('rec-abort', {}).catch(() => {});
      throw new Error(aborted);
    }

    const blob = new Blob(chunks);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const CHUNK = 1024 * 1024;
    for (let i = 0; i < bytes.length; i += CHUNK) {
      const part = bytes.subarray(i, Math.min(bytes.length, i + CHUNK));
      await folium.rpc.call('rec-chunk', { data: await base64OfBlob(new Blob([part])) });
    }
    dbg('chunks sent', { bytes: bytes.length });
    const ended = await folium.rpc.call('rec-end', {});
    dbg('end', ended);
    if (!ended?.ok) throw new Error(ended?.error || 'rec-end');

    exportProgress.percent = 100;
    const name = String(ended.path || '').split(/[\\/]/).pop() || 'MV';
    await finish();
    setState('ok', '');
    toast(folium, `MV 已导出：${name}`, 'success');
    setTimeout(() => setState('idle'), 2400);
  } catch (error) {
    done = true;
    if (rafId) cancelAnimationFrame(rafId);
    if (tickId) window.clearInterval(tickId);
    try { if (recorder && recorder.state !== 'inactive') recorder.stop(); } catch { /* 忽略 */ }
    try { bufferSource?.stop(); } catch { /* 忽略 */ }
    try { releaseAudio(); } catch { /* 忽略 */ }
    stopTracks();
    try { restoreChrome(); } catch { /* 忽略 */ }
    restoreChrome = () => {};
    try { await audioCtx?.close(); } catch { /* 忽略 */ }
    try { await folium.rpc.call('rec-abort', {}); } catch { /* 忽略 */ }
    try { folium.playback.seek(originalPos); } catch { /* 忽略 */ }
    try { folium.playback.pause(); } catch { /* 忽略 */ }
    setState('fail', '');
    toast(folium, `导出失败：${String(error?.message || error)}`, 'error');
    setTimeout(() => setState('idle'), 2400);
  }
};

/**
 * 离线通道（1.1.x 的老路）：宿主逐帧渲染无声视频，再用本机 ffmpeg 合音。
 * 只有在设置里手动选「离线渲染」时才走这里，缺 ffmpeg 会直接说清楚。
 */
/**
 * 歌开头那几行「作词：」「作曲：」「编曲：」是制作信息，不是歌词。
 * 宿主把它们摊在前奏里当普通歌词行渲染，播放界面上看不见，导出却会画进片头。
 * 这里给一个判断，让导出从第一句真歌词前面一点点开始。
 */
const CREDIT_LINE_RE = /^\s*(?:作词|作曲|编曲|词|曲|制作人|监制|出品|混音|母带|和声|录音|配唱|吉他|贝斯|鼓|弦乐|OP|SP|Lyricist|Composer|Arranger|Producer|Mixing|Mastering|Written\s*by|Music\s*by)\s*[:：]/i;

const isCreditLine = (line) => {
  const text = String(line?.fullText ?? line?.text ?? '').trim();
  if (!text) return false;
  return CREDIT_LINE_RE.test(text);
};

/** 起点落在开头那一段制作信息里时，挪到这段制作信息结束后的第一句真歌词前 LEAD 秒。 */
const CREDIT_LEAD_SEC = 0.3;
/** 当前这首歌的歌词行：优先用缓存，模组是后启动的、错过 lyrics.loaded 时直接向宿主要。 */
const readLiveLines = (folium) => {
  if (Array.isArray(cachedLyricLines) && cachedLyricLines.length > 0) return cachedLyricLines;
  try {
    const lines = folium.lyrics?.getLines?.();
    if (Array.isArray(lines) && lines.length > 0) cachedLyricLines = lines;
  } catch { /* 老宿主没有这个接口就退化成不跳过 */ }
  return cachedLyricLines;
};

const isTitleCardLine = (text, songTitleText) => {
  const key = String(songTitleText || '').trim();
  return key.length >= 2 && String(text || '').includes(key);
};

const skipCreditIntro = (lines, startSec, songTitleText) => {
  const list = Array.isArray(lines) ? lines : [];
  if (list.length === 0) return startSec;

  let firstReal = -1;
  for (let i = 0; i < list.length; i += 1) {
    const line = list[i];
    const text = String(line?.fullText ?? line?.text ?? '').trim();
    if (!text) continue;
    if (isCreditLine(line)) continue;
    if (isTitleCardLine(text, songTitleText)) continue;
    firstReal = i;
    break;
  }
  if (firstReal <= 0) return startSec;

  let lastCreditEnd = -1;
  for (let i = 0; i < firstReal; i += 1) {
    if (!isCreditLine(list[i])) continue;
    const to = Number(list[i].endTime);
    if (Number.isFinite(to)) lastCreditEnd = Math.max(lastCreditEnd, to);
  }
  if (lastCreditEnd <= startSec + 0.5) return startSec;
  return Math.max(0, lastCreditEnd - CREDIT_LEAD_SEC);
};
const startOfflineExport = async (folium, quality, options = {}) => {
  if (state.state === 'busy') return;
  if (isKineticFamily(folium)) return;
  setState('busy', '');
  // 离屏渲染只画视觉器本身（宿主界面、播放条都不会进成片），
  // 所以这里照旧挂浮动百分比小条，用户能看见进度；顺手把宿主播放条藏掉更保险。
  let restoreChrome = () => {};
  try { restoreChrome = hidePlayBar(); } catch { /* 忽略 */ }

  const song = songTitle(folium);
  const fromCurrentSec = Number(folium.playback.getState().position) || 0;
  const pickedFrom = Number(options.fromSec);
  const pickedTo = Number(options.toSec);
  let startSec = Number.isFinite(pickedFrom)
    ? Math.max(0, pickedFrom)
    : (options.fromCurrent ? Math.max(0, fromCurrentSec) : 0);

  // 歌开头的「词：xxx / 曲：xxx / 编曲：xxx」这些制作信息行，宿主会当成歌词行摊在前奏里。
  // 离屏渲染只画视觉器，播放界面上这些行本就看不见，所以导出从第一句真歌词起，
  // 免得上片头就冒出一块制作者名字。
  const exportStartSec = skipCreditIntro(readLiveLines(folium), startSec, song);
  if (exportStartSec > startSec + 0.01) dbg('skip credit intro', { from: startSec, to: exportStartSec });
  startSec = exportStartSec;

  const spec = {
    codec: 'vp9',
    width: quality.width,
    height: quality.height,
    fps: quality.fps,
    background: 'theme',
    startSec,
  };
  if (Number.isFinite(pickedTo) && pickedTo > startSec) spec.endSec = pickedTo;

  let offProgress = () => {};
  try {
    offProgress = subscribeHostProgress((info) => {
      const percent = Number(info.percent) || 0;
      exportProgress.percent = percent;
      exportProgress.phase = String(info.phase || '');
      exportProgress.frame = Number(info.frame) || 0;
      exportProgress.totalFrames = Number(info.totalFrames) || 0;
      setState('busy', `${Math.round(percent)}%`);
      // 进度也同步到任务栏：浮卡在画面右下角也会写一份，双保险。
      try { folium.rpc.call('progress', { percent }); } catch { /* 忽略 */ }
    });
  } catch { /* 宿主没有进度接口就只转圈 */ }

  const clearTaskbar = () => {
    try { folium.rpc.call('progress', { percent: -1 }); } catch { /* 忽略 */ }
  };

  const exportPromise = folium.rpc.call('export', { spec })
    .finally(() => {
      try { offProgress(); } catch { /* 忽略 */ }
      clearTaskbar();
      try { restoreChrome(); } catch { /* 忽略 */ }
    });
  const audioSrc = (() => {
    try {
      const el = document.querySelector('audio');
      return el ? (el.currentSrc || el.src || '') : '';
    } catch { return ''; }
  })();
  const audioPromise = (async () => {
    // 先让主进程直接把音频流抓成文件：一次 RPC 就够，省掉渲染层那一串分片上传。
    if (audioSrc) {
      try {
        const direct = await folium.rpc.call('audio-fetch', { url: audioSrc });
        if (direct?.ok && direct.path) return { ok: true, path: direct.path, bytes: direct.bytes || 0 };
      } catch { /* 抓不到再退回老路 */ }
    }
    try {
      const audio = await fetchAudioBlob(folium);
      if (!audio.ok) return audio;
      const saved = await sendAudio(folium, audio.blob);
      return { ok: true, path: saved?.path || '', bytes: saved?.bytes || 0 };
    } catch (error) {
      return { ok: false, reason: String(error?.message || error) };
    }
  })();

  let video = null;
  let audio = null;
  const audioWait = waitWithTimeout(audioPromise, 240000, { ok: false, reason: 'audio-timeout' });
  try {
    video = await exportPromise.catch((error) => ({ ok: false, error: String(error?.message || error) }));
    audio = await audioWait;
    if (audio?.reason === 'audio-timeout') {
      try { await folium.rpc.call('audio-abort', {}); } catch { /* 忽略 */ }
    }
  } catch (error) {
    setState('fail', '');
    toast(folium, `导出失败：${String(error?.message || error)}`, 'error');
    setTimeout(() => setState('idle'), 2200);
    return;
  }

  if (!video?.ok || !video.outputPath) {
    setState('fail', '');
    const reason = video?.error || 'export-failed';
    toast(folium, reason === 'export-already-running' ? '已经有一个导出在跑，等它结束再试' : `导出失败：${reason}`, 'error');
    setTimeout(() => setState('idle'), 2200);
    return;
  }

  let finalPath = video.outputPath;
  exportProgress.percent = 100;
  exportProgress.phase = 'done';
  setState('busy', '合成');
  if (audio?.ok && audio.path) {
    try {
      const muxed = await folium.rpc.call('mux', {
        // 画面是从 exportStartSec 开始渲的，音频也必须从同一个位置切，否则音画错位。
        startSec: exportStartSec,
        durationSec: Number(video.durationSec) || 0,
        title: song,
        quality: quality.fileTag || quality.label,
        ffmpegPath: options.ffmpegPath || '',
        outputWidth: quality.outputWidth,
        outputHeight: quality.outputHeight,
        fit: Boolean(quality.fit),
      });
      if (muxed?.ok && muxed.path) {
        finalPath = muxed.path;
      } else {
        toast(folium, `音频合成没成功（${muxed?.error || 'ffmpeg'}），已保留无声版`, 'error');
      }
    } catch (error) {
      toast(folium, `音频合成没成功，已保留无声版：${String(error?.message || error)}`, 'error');
    }
  } else {
    toast(folium, '当前歌曲取不到音频，导出的 MV 没有声音', 'error');
  }

  const name = String(finalPath).split(/[\\/]/).pop() || 'MV';
  setState('ok', '');
  toast(folium, `MV 已导出：${name}`, 'success');
  setTimeout(() => setState('idle'), 2200);
};

/** 只留一条通道：ffmpeg 离线渲染（画面干净，不会有鼠标和界面元素）。 */
const startExport = (folium, quality, options = {}) => (
  startOfflineExport(folium, quality, options)
);

const QUALITY_STYLE = [
  'flex:1 1 0', 'min-width:0', 'height:34px', 'padding:0 4px',
  'border:1px solid rgba(255,255,255,.10)', 'border-radius:9px',
  'background:rgba(255,255,255,.055)', 'color:#f4f4f5',
  'font:600 11px/1 ui-sans-serif,system-ui,-apple-system,"PingFang SC",sans-serif',
  'cursor:pointer', 'white-space:nowrap',
  'transition:background .15s ease,border-color .15s ease,transform .1s ease',
].join(';');

/**
 * 底部胶囊弹出层：六档分辨率/帧率，外加「从当前位置」开关。
 * 挂在 body 的 fixed 层，不写宿主胶囊内部结构。
 */
const createPopover = (button, folium, onPick, getFfmpegPath, getAspect, setAspect, getEngine) => {
  let root = null;
  let keydown = null;
  let onResize = null;

  const place = () => {
    if (!root || !button?.isConnected) return;
    const r = button.getBoundingClientRect();
    const gap = 10;
    const width = root.offsetWidth || 250;
    const height = root.offsetHeight || 210;
    let left = Math.round(r.right - width);
    left = Math.max(8, Math.min(left, window.innerWidth - width - 8));
    let top = Math.round(r.top - height - gap);
    if (top < 8) top = Math.round(r.bottom + gap);
    root.style.left = `${left}px`;
    root.style.top = `${top}px`;
  };

  const close = () => {
    if (!root) return;
    document.removeEventListener('keydown', keydown, true);
    window.removeEventListener('resize', onResize);
    window.removeEventListener('scroll', onResize, true);
    root.remove();
    root = null;
    if (openPopover === popover) openPopover = null;
  };

  const open = () => {
    if (root) { close(); return; }
    if (openPopover && openPopover !== popover) openPopover.close();
    root = document.createElement('div');
    root.style.cssText = [
      'position:fixed', 'z-index:2147483000', 'width:288px', 'box-sizing:border-box',
      'padding:12px', 'border-radius:14px',
      'background:rgba(20,20,23,.94)', 'color:#f4f4f5',
      'border:1px solid rgba(255,255,255,.12)',
      'box-shadow:0 18px 50px rgba(0,0,0,.46)',
      'backdrop-filter:blur(18px)', '-webkit-backdrop-filter:blur(18px)',
      'font:500 12px/1.45 ui-sans-serif,system-ui,-apple-system,"PingFang SC",sans-serif',
    ].join(';');

    const head = document.createElement('div');
    head.style.cssText = 'display:flex;align-items:flex-start;gap:8px;margin-bottom:10px;';
    const title = document.createElement('div');
    title.style.cssText = 'flex:1;min-width:0;';
    const h = document.createElement('div');
    h.textContent = '下载 MV';
    h.style.cssText = 'font-size:13px;font-weight:700;letter-spacing:.2px;';
    const sub = document.createElement('div');
    sub.textContent = songTitle(folium);
    sub.style.cssText = 'margin-top:2px;color:rgba(244,244,245,.55);font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
    title.append(h, sub);
    const x = document.createElement('button');
    x.type = 'button';
    x.textContent = '×';
    x.setAttribute('aria-label', '关闭');
    x.style.cssText = 'width:22px;height:22px;padding:0;border:0;border-radius:7px;background:transparent;color:rgba(244,244,245,.7);font:400 18px/1 ui-sans-serif,system-ui,sans-serif;cursor:pointer;';
    x.addEventListener('click', close);
    head.append(title, x);

    const SELECT_STYLE = [
      'flex:1 1 0', 'min-width:0', 'height:30px', 'padding:0 7px',
      'border:1px solid rgba(255,255,255,.10)', 'border-radius:8px',
      'background:rgba(255,255,255,.055)', 'color:#f4f4f5',
      'font:500 11px/1 ui-sans-serif,system-ui,-apple-system,"PingFang SC",sans-serif',
      'cursor:pointer', 'outline:none',
    ].join(';');

    const lines = getLyricLines(folium);
    const rangeBox = document.createElement('div');
    rangeBox.style.cssText = 'margin-bottom:10px;';

    const rangeTitle = document.createElement('div');
    rangeTitle.textContent = '导出范围';
    rangeTitle.style.cssText = 'display:flex;align-items:center;justify-content:space-between;color:rgba(244,244,245,.62);font-size:10px;margin-bottom:5px;';

    const rangeTip = document.createElement('span');
    rangeTip.style.cssText = 'color:rgba(244,244,245,.38);font-size:10px;';
    const durationSec = (() => {
      try { return Number(folium.playback.getState().duration) || 0; } catch { return 0; }
    })();
    rangeTip.textContent = lines.length ? `默认当前句 · 全曲 ${fmtClock(durationSec)}` : '没有读到歌词，按全曲导出';
    rangeTitle.append(document.createTextNode('从哪句到哪句'), rangeTip);

    /**
     * 原生 select 的下拉在深色界面上是白底浅字，根本看不清（用户截图反馈过），
     * 这里自己画一个深色下拉：触发按钮 + 面板，字体、选中色全在掌控里。
     */
    const createMenu = (align = 'left') => {
      const wrap = document.createElement('div');
      wrap.style.cssText = 'position:relative;flex:1 1 0;min-width:0;';

      const trigger = document.createElement('button');
      trigger.type = 'button';
      trigger.style.cssText = [
        'display:flex', 'align-items:center', 'gap:4px',
        'width:100%', 'height:30px', 'padding:0 8px', 'box-sizing:border-box',
        'border:1px solid rgba(255,255,255,.16)', 'border-radius:8px',
        'background:rgba(255,255,255,.09)', 'color:#f4f4f5',
        'font:500 11px/1 ui-sans-serif,system-ui,-apple-system,"PingFang SC",sans-serif',
        'cursor:pointer', 'outline:none', 'text-align:left',
      ].join(';');

      const label = document.createElement('span');
      label.style.cssText = 'flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
      const caret = document.createElement('span');
      caret.textContent = '▾';
      caret.style.cssText = 'flex:none;font-size:9px;opacity:.6;';
      trigger.append(label, caret);

      const panel = document.createElement('div');
      panel.style.cssText = [
        'position:absolute', align === 'right' ? 'right:0' : 'left:0', 'top:32px',
        'z-index:30', 'width:238px', 'max-width:78vw', 'max-height:280px', 'overflow:auto',
        'padding:4px', 'box-sizing:border-box', 'border-radius:10px',
        'background:#17171b', 'color:#f4f4f5',
        'border:1px solid rgba(255,255,255,.16)',
        'box-shadow:0 16px 40px rgba(0,0,0,.55)', 'display:none',
      ].join(';');

      wrap.append(trigger, panel);

      let items = [];
      let value = '-1';
      const listeners = [];

      const paintTrigger = () => {
        const current = items.find((item) => item.value === value) || items[0];
        label.textContent = current ? current.text : '';
        trigger.title = current ? (current.title || current.text) : '';
      };

      const closePanel = () => {
        panel.style.display = 'none';
        document.removeEventListener('pointerdown', onOutside, true);
      };
      const onOutside = (event) => {
        if (!wrap.contains(event.target)) closePanel();
      };

      const setValue = (next, fire) => {
        value = String(next);
        paintTrigger();
        if (!fire) return;
        listeners.forEach((fn) => { try { fn(); } catch { /* 忽略 */ } });
      };

      const renderPanel = () => {
        panel.textContent = '';
        items.forEach((item) => {
          const row = document.createElement('button');
          row.type = 'button';
          row.title = item.title || item.text;
          const active = item.value === value;
          row.style.cssText = [
            'display:block', 'width:100%', 'min-height:26px', 'padding:5px 7px',
            'border:0', 'border-radius:7px', 'background:transparent',
            `color:${active ? '#ffffff' : 'rgba(244,244,245,.86)'}`,
            `font:${active ? '600' : '500'} 11px/1.25 ui-sans-serif,system-ui,-apple-system,"PingFang SC",sans-serif`,
            'text-align:left', 'cursor:pointer', 'white-space:nowrap',
            'overflow:hidden', 'text-overflow:ellipsis',
            active ? 'box-shadow:inset 0 0 0 1px rgba(167,139,250,.5)' : '',
          ].join(';');
          const head = document.createElement('span');
          head.textContent = item.text;
          head.style.cssText = 'display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
          row.appendChild(head);
          if (item.sub) {
            // 选项第二行放歌词原文，省得用户对着“第几句”猜。
            const sub = document.createElement('span');
            sub.textContent = item.sub;
            sub.style.cssText = [
              'display:block', 'margin-top:2px', 'overflow:hidden', 'text-overflow:ellipsis',
              'white-space:nowrap', 'font-size:10px', 'font-weight:400', 'line-height:1.3',
              `color:${active ? 'rgba(244,244,245,.82)' : 'rgba(244,244,245,.42)'}`,
            ].join(';');
            row.appendChild(sub);
          }
          if (active) row.style.background = 'rgba(139,92,246,.30)';
          row.addEventListener('mouseenter', () => { if (item.value !== value) row.style.background = 'rgba(255,255,255,.10)'; });
          row.addEventListener('mouseleave', () => { if (item.value !== value) row.style.background = 'transparent'; });
          row.addEventListener('click', (event) => {
            event.preventDefault();
            event.stopPropagation();
            setValue(item.value, true);
            closePanel();
          });
          panel.appendChild(row);
        });
      };

      trigger.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (panel.style.display === 'block') { closePanel(); return; }
        renderPanel();
        panel.style.display = 'block';
        const activeRow = [...panel.children].find((row) => row.firstChild && row.firstChild.textContent === (items.find((item) => item.value === value) || {}).text);
        if (activeRow && typeof activeRow.scrollIntoView === 'function') {
          activeRow.scrollIntoView({ block: 'nearest' });
        }
        document.addEventListener('pointerdown', onOutside, true);
      });

      return {
        el: wrap,
        get value() { return value; },
        set value(next) { setValue(next, false); },
        setOptions(list) { items = list; paintTrigger(); },
        addEventListener(type, fn) { if (type === 'change') listeners.push(fn); },
        close: closePanel,
      };
    };

    const startSel = createMenu('left');
    const endSel = createMenu('right');

    const currentSec = (() => {
      try { return Number(folium.playback.getState().position) || 0; } catch { return 0; }
    })();
    let currentIndex = lines.findIndex((line) => currentSec >= line.startTime && currentSec < line.endTime);
    if (currentIndex < 0 && lines.length) {
      currentIndex = lines.reduce((found, line, index) => (line.startTime <= currentSec ? index : found), -1);
      // 歌没放到第一句（前奏、或制作信息被过滤掉）时落到第一句，别把默认档顶成整首。
      if (currentIndex < 0) currentIndex = 0;
    }

    const fill = (menu, kind) => {
      const list = [{
        value: '-1',
        text: kind === 'start' ? '全曲 · 从开头' : '全曲 · 到结尾',
        title: kind === 'start' ? '从 0:00 开始' : '到歌曲结尾',
      }];
      lines.forEach((line, index) => {
        list.push({
          value: String(index),
          text: `${kind === 'start' ? '从' : '到'} ${fmtClock(kind === 'start' ? line.startTime : line.endTime)} 第${index + 1}句`,
          // 副行给歌词原文，标题栏里留给完整句子。
          sub: lyricSnippet(line.text),
          title: line.text,
        });
      });
      menu.setOptions(list);
      // 默认当前句：整首导出要按歌长实打实录一遍，不能让用户一进来就选全曲。
      menu.value = currentIndex >= 0 ? String(currentIndex) : '-1';
    };
    fill(startSel, 'start');
    fill(endSel, 'end');

    const rangeRow = document.createElement('div');
    rangeRow.style.cssText = 'display:flex;align-items:center;gap:6px;';
    const tilde = document.createElement('span');
    tilde.textContent = '~';
    tilde.style.cssText = 'color:rgba(244,244,245,.4);font-size:11px;flex:none;';

    const rangeHint = document.createElement('div');
    rangeHint.style.cssText = 'margin-top:4px;color:rgba(244,244,245,.38);font-size:10px;line-height:1.4;min-height:14px;';
    let fullConfirm = false;

    const selectedRange = () => {
      const startIndex = Number(startSel.value);
      const endIndex = Number(endSel.value);
      const from = startIndex >= 0 ? lines[startIndex] : null;
      const to = endIndex >= 0 ? lines[endIndex] : null;
      const fromSec = from ? from.startTime : 0;
      const toSec = to ? to.endTime : undefined;
      return { startIndex, endIndex, from, to, fromSec, toSec };
    };

    const refreshHint = () => {
      fullConfirm = false;
      const picked = selectedRange();
      if (picked.from && picked.to && picked.to.endTime <= picked.from.startTime) {
        rangeHint.textContent = '结束句不能早于或等于起始句';
        rangeHint.style.color = 'rgba(248,113,113,.9)';
        return;
      }
      rangeHint.style.color = 'rgba(244,244,245,.38)';
      if (!picked.from && !picked.to) {
        rangeHint.textContent = '整首导出，长歌会比较慢，建议按句选择';
        rangeHint.style.color = 'rgba(251,191,36,.8)';
      } else {
        const from = picked.from ? fmtClock(picked.from.startTime) : '0:00';
        const to = picked.to ? fmtClock(picked.to.endTime) : (durationSec ? fmtClock(durationSec) : '结尾');
        const count = (picked.to ? picked.endIndex : lines.length - 1) - (picked.from ? picked.startIndex : 0) + 1;
        const firstLine = picked.from ? lyricSnippet(picked.from.text, 18) : '从头';
        const lastLine = picked.to ? lyricSnippet(picked.to.text, 18) : '到结尾';
        rangeHint.textContent = `${from} — ${to} · ${count} 句 · 「${firstLine}」→「${lastLine}」`;
      }
    };
    startSel.addEventListener('change', refreshHint);
    endSel.addEventListener('change', refreshHint);

    rangeRow.append(startSel.el, tilde, endSel.el);
    rangeBox.append(rangeTitle, rangeRow, rangeHint);
    refreshHint();


    let aspect = ratioById(typeof getAspect === 'function' ? getAspect() : '16:9').id;

    const ratioBox = document.createElement('div');
    ratioBox.style.cssText = 'margin-bottom:10px;';
    const ratioTitle = document.createElement('div');
    ratioTitle.textContent = '画面比例';
    ratioTitle.style.cssText = 'color:rgba(244,244,245,.62);font-size:10px;margin-bottom:5px;';
    const ratioRow = document.createElement('div');
    ratioRow.style.cssText = 'display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:5px;';
    const ratioButtons = [];
    const paintRatios = () => {
      ratioButtons.forEach((b) => {
        const active = b.dataset.ratio === aspect;
        b.style.background = active ? 'rgba(139,92,246,.30)' : 'rgba(255,255,255,.055)';
        b.style.borderColor = active ? 'rgba(167,139,250,.75)' : 'rgba(255,255,255,.10)';
        b.style.color = active ? '#ffffff' : '#f4f4f5';
      });
      const picked = ratioById(aspect);
      const label = `${picked.label}${picked.hint ? ` ${picked.hint}` : ''}`;
      ratioHint.textContent = `${label} · ${picked.portrait ? '原生竖屏' : '原生画面'}`;
    };
    RATIOS.forEach((item) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = `${item.label}${item.hint ? ` ${item.hint}` : ''}`;
      b.title = `${item.label}${item.hint ? ` ${item.hint}` : ''}`;
      b.dataset.ratio = item.id;
      b.style.cssText = [
        'min-width:0', 'height:30px', 'padding:0 3px',
        'border:1px solid rgba(255,255,255,.10)', 'border-radius:8px',
        'background:rgba(255,255,255,.055)', 'color:#f4f4f5',
        'font:600 11px/1 ui-sans-serif,system-ui,-apple-system,"PingFang SC",sans-serif',
        'cursor:pointer', 'white-space:nowrap',
        'transition:background .15s ease,border-color .15s ease,color .15s ease',
      ].join(';');
      b.addEventListener('click', () => {
        aspect = item.id;
        if (typeof setAspect === 'function') {
          try { setAspect(item.id); } catch { /* 设置写失败也还能导 */ }
        }
        paintRatios();
        refreshQualityAvailability();
      });
      ratioButtons.push(b);
      ratioRow.appendChild(b);
    });
    const ratioHint = document.createElement('div');
    ratioHint.style.cssText = 'margin-top:4px;color:rgba(244,244,245,.38);font-size:10px;line-height:1.4;min-height:14px;';
    ratioBox.append(ratioTitle, ratioRow, ratioHint);

    const grid = document.createElement('div');
    grid.style.cssText = 'display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:7px;';
    const qualityButtons = [];
    let refreshQualityAvailability = () => {};

    SIZES.forEach((size) => {
      FPS.forEach((fps) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = `${size.label} · ${fps}`;
        b.style.cssText = QUALITY_STYLE;
        const refresh = () => {
          const enabled = isQualityAvailable(aspect, size.id);
          b.disabled = !enabled;
          b.style.opacity = enabled ? '1' : '.38';
          b.style.cursor = enabled ? 'pointer' : 'not-allowed';
        };
        qualityButtons.push(refresh);
        b.addEventListener('mouseenter', () => {
          if (b.disabled) return;
          b.style.background = 'rgba(255,255,255,.12)';
          b.style.borderColor = 'rgba(255,255,255,.22)';
        });
        b.addEventListener('mouseleave', () => {
          b.style.background = 'rgba(255,255,255,.055)';
          b.style.borderColor = 'rgba(255,255,255,.10)';
        });
        b.addEventListener('click', () => {
          if (state.state === 'busy' || !isQualityAvailable(aspect, size.id)) return;
          const picked = selectedRange();
          if (picked.from && picked.to && picked.to.endTime <= picked.from.startTime) {
            rangeHint.textContent = '结束句不能早于或等于起始句';
            rangeHint.style.color = 'rgba(248,113,113,.9)';
            return;
          }
          const rangeActive = Boolean(picked.from || picked.to);
          if (!rangeActive && !fullConfirm) {
            fullConfirm = true;
            rangeHint.textContent = '整首导出要按歌长实打实录一遍，确定的话再点一次同一档';
            rangeHint.style.color = 'rgba(251,191,36,.9)';
            return;
          }
          const quality = qualityFor(aspect, size.id, fps);
          close();
          onPick(quality, {
            fromCurrent: rangeActive ? false : Boolean(fromCurrent.checked),
            fromSec: picked.from ? picked.from.startTime : undefined,
            toSec: picked.to ? picked.to.endTime : undefined,
            ffmpegPath: getFfmpegPath(),
            engine: typeof getEngine === 'function' ? getEngine() : 'offline',
          });
        });
        grid.appendChild(b);
      });
    });

    refreshQualityAvailability = () => { qualityButtons.forEach((fn) => fn()); };
    paintRatios();
    refreshQualityAvailability();

    const row = document.createElement('label');
    row.style.cssText = 'display:flex;align-items:center;gap:8px;margin-top:10px;color:rgba(244,244,245,.72);font-size:11px;cursor:pointer;user-select:none;';
    const fromCurrent = document.createElement('input');
    fromCurrent.type = 'checkbox';
    fromCurrent.style.cssText = 'width:14px;height:14px;margin:0;accent-color:#8b5cf6;';
    const rowText = document.createElement('span');
    rowText.textContent = '从当前播放位置开始';
    row.append(fromCurrent, rowText);

    const syncCurrentRow = () => {
      const picked = selectedRange();
      const rangeActive = Boolean(picked.from || picked.to);
      fromCurrent.disabled = rangeActive;
      if (rangeActive) fromCurrent.checked = false;
      row.style.opacity = rangeActive ? '.45' : '1';
      row.style.cursor = rangeActive ? 'default' : 'pointer';
      rowText.textContent = rangeActive ? '已按句范围导出' : '从当前播放位置开始';
    };
    startSel.addEventListener('change', syncCurrentRow);
    endSel.addEventListener('change', syncCurrentRow);
    syncCurrentRow();

    const foot = document.createElement('div');
    foot.textContent = '实时录屏式导出：画面所见即所得，1 倍速（歌多长就录多久），不需要装 ffmpeg，出 MP4。导出期间别切走或暂停。';
    foot.style.cssText = 'margin-top:9px;color:rgba(244,244,245,.44);font-size:10px;line-height:1.5;';

    root.append(head, rangeBox);
    if (RATIOS.length > 1) root.append(ratioBox);
    root.append(grid, row, foot);
    // 浮窗是“钉住”的：宿主播放条收起、鼠标移进来都不关它。
    // 只认自己的关闭键、Esc，或点了一档分辨率。
    root.addEventListener('pointerdown', (event) => { event.stopPropagation(); });
    root.addEventListener('mousedown', (event) => { event.stopPropagation(); });
    root.addEventListener('click', (event) => { event.stopPropagation(); });
    document.body.appendChild(root);
    openPopover = popover;
    place();

    keydown = (event) => { if (event.key === 'Escape') close(); };
    onResize = () => place();
    document.addEventListener('keydown', keydown, true);
    window.addEventListener('resize', onResize);
    window.addEventListener('scroll', onResize, true);
  };

  const popover = { open, close, isOpen: () => Boolean(root) };
  return popover;
};

/** 文字PV 的让位逻辑：任何 visualizer-kinetic 模式都算“文字PV 在台”。 */
const activate = (folium) => {
  let settingsHandle = null;

  // 导出要判断「哪一行是片头制作信息」，靠宿主加载歌词时广播的那一份。
  try {
    folium.events.on('lyrics.loaded', (event) => {
      cachedLyricLines = Array.isArray(event?.lines) ? event.lines : null;
    });
  } catch { /* 老版本没有这个事件就退化成不跳过 */ }
  try {
    const settingsPanel = (container, ctx) => {
      const box = document.createElement('div');
      box.style.cssText = 'display:flex;flex-direction:column;gap:12px;padding:2px 0;';

      const field = (labelText, hintText) => {
        const wrap = document.createElement('div');
        wrap.style.cssText = 'display:flex;flex-direction:column;gap:5px;';
        const label = document.createElement('div');
        label.textContent = labelText;
        label.style.cssText = 'font-size:12px;font-weight:600;line-height:1.4;';
        const hint = document.createElement('div');
        hint.textContent = hintText || '';
        hint.style.cssText = 'font-size:10px;line-height:1.5;opacity:.5;';
        wrap.append(label, hint);
        return wrap;
      };

      const inputStyle = [
        'width:100%', 'box-sizing:border-box', 'height:32px', 'padding:0 9px',
        'border-radius:8px', 'border:1px solid color-mix(in srgb, currentColor 18%, transparent)',
        'background:color-mix(in srgb, currentColor 5%, transparent)',
        'color:inherit', 'font:inherit', 'font-size:12px', 'outline:none',
      ].join(';');

      const ffmpegField = field('ffmpeg 路径（留空自动找）', '只在本机合音时用；填 ffmpeg.exe 的完整路径。');
      const ffmpegInput = document.createElement('input');
      ffmpegInput.type = 'text';
      ffmpegInput.style.cssText = inputStyle;
      ffmpegInput.placeholder = 'C:\\ffmpeg\\bin\\ffmpeg.exe';
      ffmpegField.appendChild(ffmpegInput);

      const ratioField = field('默认画面比例', '只保留 16:9：竖屏在宿主里会被硬拉伸，横屏一眼看是翻车的，所以不再提供其它比例。');
      const ratioSelect = document.createElement('select');
      ratioSelect.style.cssText = `${inputStyle};cursor:pointer;color-scheme:dark;`;
      RATIOS.forEach((item) => {
        const option = document.createElement('option');
        option.value = item.id;
        option.textContent = `${item.label}${item.hint ? ` ${item.hint}` : ''}`;
        option.style.cssText = 'background:#17171b;color:#f4f4f5;';
        ratioSelect.appendChild(option);
      });
      ratioField.appendChild(ratioSelect);

      const values = () => {
        try { return ctx.settings.get() || {}; } catch { return {}; }
      };
      const sync = () => {
        const current = values();
        ffmpegInput.value = String(current.ffmpegPath || '');
        ratioSelect.value = ratioById(String(current.aspect || '')).id;
      };
      const saveFfmpeg = () => {
        const next = cleanPath(ffmpegInput.value);
        if (next !== String(values().ffmpegPath || '')) ctx.settings.set({ ffmpegPath: next });
      };
      ffmpegInput.addEventListener('change', saveFfmpeg);
      ffmpegInput.addEventListener('blur', saveFfmpeg);
      ratioSelect.addEventListener('change', () => {
        ctx.settings.set({ aspect: ratioById(ratioSelect.value).id });
        sync();
      });

      const off = ctx.settings.onChange(sync);
      box.append(ffmpegField, ratioField);
      container.appendChild(box);
      sync();
      return () => { try { off(); } catch { /* 忽略 */ } };
    };

    settingsHandle = folium.registries?.settingsSections?.register?.({
      id: 'mv-export',
      label: { 'zh-CN': 'MV 下载', en: 'MV download' },
      description: { 'zh-CN': '通用 MV 下载按钮的 ffmpeg 路径。', en: 'ffmpeg path for the MV download button.' },
      settings: [
        {
          key: 'ffmpegPath',
          type: 'text',
          label: { 'zh-CN': 'ffmpeg 路径（留空自动找）', en: 'ffmpeg path (empty = auto)' },
          description: { 'zh-CN': '导出走宿主逐帧渲染 + ffmpeg 合音，必须有一份完整 ffmpeg。', en: 'Export renders frames in the host and muxes audio with ffmpeg.' },
          placeholder: 'C:\\ffmpeg\\bin\\ffmpeg.exe',
          defaultValue: '',
        },
        {
          key: 'aspect',
          type: 'select',
          label: { 'zh-CN': '默认画面比例', en: 'Default aspect ratio' },
          description: {
            'zh-CN': '只保留 16:9；其它比例在宿主里会被硬拉伸，已移除。',
            en: '16:9 only: other ratios were hard-stretched by the host and have been removed.',
          },
          options: RATIOS.map((item) => ({
            value: item.id,
            label: {
              'zh-CN': `${item.label}${item.hint ? ` ${item.hint}` : ''}`,
              en: `${item.label}${item.enHint ? ` ${item.enHint}` : ''}`,
            },
          })),
          defaultValue: '16:9',
        },
      ],
      settingsPanel,
    }) || null;
  } catch (error) {
    console.warn('[mv-export] 注册设置项失败', error);
  }

  const readFfmpegPath = () => cleanPath(settingsHandle?.settings?.get?.()?.ffmpegPath || '');
  const readEngine = () => 'offline';
  const readAspect = () => ratioById(String(settingsHandle?.settings?.get?.()?.aspect || '')).id;
  const writeAspect = (value) => {
    try { settingsHandle?.settings?.set?.({ aspect: ratioById(String(value || '')).id }); } catch { /* 忽略 */ }
  };

  let handle = null;
  // 浮动进度条只挂一次，跟播放条收不收起来无关。
  state.listeners.add(paintBadge);
  try {
    handle = folium.registries.progressButtons.register({
      id: 'mv-download',
      slot: 'progress.trailing',
      order: 391,
      hideWhenCollapsed: true,
      mount(container, ctx) {
        let disposed = false;
        let rafId = 0;
        let resizeObserver = null;
        let offColor = null;
        let offMode = null;
        let followUntil = 0;

        const hostEl = (container.getRootNode && container.getRootNode().host) || container;
        const parentSlot = hostEl.parentElement;
        hostEl.style.cssText = 'position:relative;display:block;flex:0 0 auto;width:22px;height:22px;margin:0 -26px 0 0;pointer-events:auto;';

        let textColor = 'currentColor';
        try {
          const colors = ctx && typeof ctx.getColors === 'function' ? ctx.getColors() : null;
          if (colors && colors.text) textColor = colors.text;
        } catch { /* 宿主不给颜色就退回继承 */ }

        const button = document.createElement('button');
        button.type = 'button';
        button.setAttribute('aria-label', '下载当前歌词动画为 MV');
        button.title = '下载当前歌词动画为 MV';
        button.style.cssText = [
          'position:absolute', 'left:0', 'top:0', 'display:flex',
          'width:22px', 'height:22px', 'padding:0', 'box-sizing:border-box',
          'border:0', 'border-radius:7px', 'background:transparent',
          `color:${textColor}`,
          'align-items:center', 'justify-content:center',
          'font:600 10px/1 ui-sans-serif,system-ui,sans-serif',
          'font-variant-numeric:tabular-nums', 'cursor:pointer',
          'transition:background .15s ease,color .15s ease',
          'touch-action:manipulation', '-webkit-tap-highlight-color:transparent',
        ].join(';');
        container.appendChild(button);

        let pop = null;
        const closePop = () => { if (pop?.isOpen()) pop.close(); };

        const draw = (next, text) => {
          button.dataset.state = next;
          button.disabled = next === 'busy';
          // 转圈之外给出真实百分比：录制/离线导出都在 setState 里带着它。
          const pct = next === 'busy' ? String(text || '').trim() : '';
          const showPct = /^\d{1,3}%$/.test(pct);
          button.style.width = showPct ? '34px' : '22px';
          button.style.height = '22px';
          button.style.borderRadius = showPct ? '6px' : '7px';
          button.style.fontSize = showPct ? '9px' : '10px';
          button.style.letterSpacing = showPct ? '-0.2px' : '';
          button.title = showPct ? `导出中 ${pct}` : '下载当前歌词动画为 MV';
          button.innerHTML = showPct
            ? `<span style="font:600 9px/1 ui-sans-serif,system-ui,sans-serif;font-variant-numeric:tabular-nums">${pct}</span>`
            : next === 'busy' ? ICON_SPIN
              : next === 'ok' ? ICON_OK
                : next === 'fail' ? ICON_FAIL
                  : ICON_DOWNLOAD;
        };

        const sync = () => {
          if (disposed) return;
          // 宿主的导出是按当前播放页的歌词动画逐帧截的；主页的迷你条没有可视画面，导出会空转。
          const inPlayer = (() => {
            try { return window.location.hash.startsWith('#player'); } catch { return true; }
          })();
          const visible = inPlayer && !isKineticFamily(folium);
          hostEl.style.display = visible ? '' : 'none';
          if (!visible) closePop();
          if (visible) {
            startFollow();
            place();
          }
        };

        const nextCenterY = (slotTop) => {
          let ref = null;
          const ok = (el) => {
            if (!el || !el.isConnected) return false;
            const r = el.getBoundingClientRect();
            return r.height > 0 && Math.abs(r.top + r.height / 2 - (slotTop - 20)) < 40;
          };
          let root = parentSlot;
          for (let i = 0; i < 4 && root && !ref; i += 1) {
            ref = [...root.querySelectorAll('button')]
              .find((b) => /下一|Next/i.test(b.getAttribute('aria-label') || '')) || null;
            root = root.parentElement;
          }
          if (!ok(ref)) return null;
          const r = ref.getBoundingClientRect();
          return r.top + r.height / 2;
        };

        const place = () => {
          if (disposed || !parentSlot || !hostEl.isConnected || hostEl.style.display === 'none') return;
          const s = parentSlot.offsetWidth
            ? Math.max(0.2, parentSlot.getBoundingClientRect().width / parentSlot.offsetWidth)
            : 1;
          const slotRect = parentSlot.getBoundingClientRect();
          const anchorNow = [...parentSlot.children]
            .find((el) => el !== hostEl && el.getBoundingClientRect().width > 0) || null;
          if (!anchorNow) {
            const curL = parseFloat(hostEl.style.left) || 0;
            const curT = parseFloat(hostEl.style.top) || 0;
            const nr = hostEl.getBoundingClientRect();
            const natL = nr.left - curL * s;
            const natT = nr.top - curT * s;
            const tgtL = Math.max(slotRect.left, slotRect.right - 24);
            const tgtT = slotRect.top + (slotRect.height - 22 * s) / 2;
            hostEl.style.left = `${Math.round((tgtL - natL) / s)}px`;
            hostEl.style.top = `${Math.round((tgtT - natT) / s)}px`;
          } else {
            const anchorRect = anchorNow.getBoundingClientRect();
            if (!anchorRect.width || !anchorRect.height) return;
            const curL = parseFloat(hostEl.style.left) || 0;
            const curT = parseFloat(hostEl.style.top) || 0;
            const nr = hostEl.getBoundingClientRect();
            const natL = nr.left - curL * s;
            const natT = nr.top - curT * s;
            const tgtL = anchorRect.right + 1;
            const tgtT = anchorRect.top + (anchorRect.height - 22 * s) / 2;
            hostEl.style.left = `${Math.round((tgtL - natL) / s)}px`;
            hostEl.style.top = `${Math.round((tgtT - natT) / s)}px`;
          }
          const hostRect = hostEl.getBoundingClientRect();
          const cy = nextCenterY(hostRect.top);
          button.style.top = `${Math.round(cy === null ? -33 : (cy - hostRect.top) / s - 11)}px`;
        };

        const startFollow = () => {
          if (rafId) return;
          followUntil = performance.now() + 1600;
          const tick = () => {
            if (disposed) return;
            place();
            if (performance.now() < followUntil) rafId = requestAnimationFrame(tick);
            else rafId = 0;
          };
          rafId = requestAnimationFrame(tick);
        };

        pop = createPopover(button, folium, (quality, options) => {
          void startExport(folium, quality, options);
        }, readFfmpegPath, readAspect, writeAspect, readEngine);

        button.addEventListener('mouseenter', () => {
          if (!button.disabled && button.dataset.state === 'idle') button.style.background = 'rgba(127,127,127,.16)';
        });
        button.addEventListener('mouseleave', () => {
          if (button.dataset.state === 'idle') button.style.background = 'transparent';
        });
        button.addEventListener('click', (event) => {
          event.preventDefault();
          event.stopPropagation();
          if (button.disabled || isKineticFamily(folium)) return;
          pop.open();
        });

        const paint = (next, text) => { if (!disposed) draw(next, text); };
        state.listeners.add(paint);
        draw(state.state, state.text);

        try { offColor = ctx?.onChange?.(() => { button.style.color = (ctx.getColors && ctx.getColors().text) || ''; }); } catch { /* 忽略 */ }
        try { offMode = folium.events.on('visualizer.modeChanged', sync); } catch { /* 忽略 */ }

        if (parentSlot && typeof ResizeObserver !== 'undefined') {
          resizeObserver = new ResizeObserver(() => place());
          resizeObserver.observe(parentSlot);
          const anchor = [...parentSlot.children].find((el) => el !== hostEl) || null;
          if (anchor) resizeObserver.observe(anchor);
        }
        window.addEventListener('resize', place);
        window.addEventListener('hashchange', sync);
        let lastHash = window.location.hash;
        const hashTimer = window.setInterval(() => {
          if (window.location.hash !== lastHash) {
            lastHash = window.location.hash;
            sync();
          }
        }, 400);
        sync();
        startFollow();

        return () => {
          disposed = true;
          if (rafId) cancelAnimationFrame(rafId);
          if (resizeObserver) resizeObserver.disconnect();
          if (typeof offColor === 'function') offColor();
          if (typeof offMode === 'function') offMode();
          state.listeners.delete(paint);
          // 宿主把播放条收起时也会走这里：浮窗不能跟着销毁，否则鼠标一移上去就消失。
          // 浮窗自己有点击外部 / Esc / 关闭按钮三条退出路径。
          button.remove();
          window.removeEventListener('resize', place);
          window.removeEventListener('hashchange', sync);
          window.clearInterval(hashTimer);
        };
      },
    });
  } catch (error) {
    console.warn('[mv-export] 注册播放条按钮失败', error);
    return () => undefined;
  }

  return () => {
    audioCache = { src: '', blob: null };
    try { handle?.unregister?.(); } catch { /* 宿主收尾也会清 */ }
    try { settingsHandle?.unregister?.(); } catch { /* 忽略 */ }
  };
};

export default activate;












