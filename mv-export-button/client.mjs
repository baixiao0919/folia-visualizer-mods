// mods/mv-export-button/client.mjs
// 通用 MV 下载：在播放条底部放一枚下载按钮。
// 文字PV 家族激活时整枚按钮静默隐藏，把位置让给文字PV 自己的下载键。

/** 同时只保留一个浮窗实例，避免播放条收起又展开后叠出第二个。 */
let openPopover = null;

const RATIOS = [
  { id: '16:9', label: '16:9', hint: '', enHint: '', ratio: 16 / 9, portrait: false },
  { id: '9:16', label: '9:16', hint: '竖屏', enHint: 'portrait', ratio: 16 / 9, portrait: true },
  { id: '4:3', label: '4:3', hint: '', enHint: '', ratio: 4 / 3, portrait: false },
  { id: '3:4', label: '3:4', hint: '竖屏', enHint: 'portrait', ratio: 4 / 3, portrait: true },
  { id: '1:1', label: '1:1', hint: '', enHint: '', ratio: 1, portrait: false },
  { id: '4:5', label: '4:5', hint: '竖屏', enHint: 'portrait', ratio: 5 / 4, portrait: true },
  { id: '21:9', label: '21:9', hint: '', enHint: '', ratio: 21 / 9, portrait: false },
];

const SIZES = [
  { id: '1080p', label: '1080P', short: 1080 },
  { id: '1440p', label: '1440P', short: 1440 },
  { id: '4k', label: '4K', short: 2160 },
];

const FPS = [30, 60];

const ratioById = (id) => RATIOS.find((item) => item.id === id) || RATIOS[0];

const sizeById = (id) => SIZES.find((item) => item.id === id) || SIZES[0];

/** 短边固定，长边按比例算；横屏比例保持横版，竖屏比例保持竖版。 */
const dimensionsFor = (aspect, shortSide) => {
  const long = Math.round(shortSide * ratioById(aspect).ratio);
  return ratioById(aspect).portrait
    ? { width: shortSide, height: long }
    : { width: long, height: shortSide };
};

/** 宿主导出上限是 3840×2160；按实际像素判断，避免竖屏长边被截成别的比例。 */
const isQualityAvailable = (aspect, sizeId) => {
  const dims = dimensionsFor(aspect, sizeById(sizeId).short);
  return dims.width <= 3840 && dims.height <= 2160;
};
const maxSizeFor = (aspect) => SIZES.filter((size) => isQualityAvailable(aspect, size.id)).pop() || SIZES[0];

const qualityFor = (aspect, sizeId, fps) => {
  const size = sizeById(sizeId);
  const dims = dimensionsFor(aspect, size.short);
  const tag = `${String(aspect).replace(':', 'x')} · ${size.label} · ${fps}`;
  return {
    id: `${aspect}-${sizeId}-${fps}`,
    aspect,
    label: `${aspect} · ${size.label} · ${fps}`,
    fileTag: tag,
    width: dims.width,
    height: dims.height,
    fps,
  };
};

const ICON_DOWNLOAD = '<svg aria-hidden="true" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4.2v8.6"/><path d="M8.6 9.6L12 13l3.4-3.4"/><path d="M5.2 15.4v3.1c0 .8.6 1.4 1.4 1.4h10.8c.8 0 1.4-.6 1.4-1.4v-3.1"/></svg>';
const ICON_SPIN = '<svg aria-hidden="true" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M12 4.2a7.8 7.8 0 1 1-5.52 2.28"><animateTransform attributeName="transform" type="rotate" from="0 12 12" to="360 12 12" dur="0.9s" repeatCount="indefinite"/></path></svg>';
const ICON_OK = '<svg aria-hidden="true" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.4l4.2 4.2L19 6.8"/></svg>';
const ICON_FAIL = '<svg aria-hidden="true" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M12 6.2v7.4"/><path d="M12 17.8v.2"/></svg>';

const state = {
  state: 'idle',
  text: '',
  listeners: new Set(),
};

const setState = (next, text = '') => {
  state.state = next;
  state.text = text;
  state.listeners.forEach((fn) => { try { fn(next, text); } catch { /* 单个按钮出错不影响其它 */ } });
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

const getLyricLines = (folium) => {
  try {
    return [...folium.lyrics.getLines()]
      .filter((line) => String(line.fullText || '').trim())
      .map((line) => ({
        text: String(line.fullText || '').trim(),
        startTime: Number(line.startTime) || 0,
        endTime: Number(line.endTime) || 0,
      }));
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

  const cache = (window.__mvAudioCache ||= { src: '', blob: null });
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

/**
 * 导出流程：先按当前动画原样渲染无声视频，同时/随后取当前音频，
 * 最后由本机 ffmpeg 合成 MP4。取不到音频时保留无声视频并明确提示。
 */
const startExport = async (folium, quality, options = {}) => {
  if (state.state === 'busy') return;
  if (isKineticFamily(folium)) return;
  setState('busy', '');

  const song = songTitle(folium);
  const fromCurrentSec = Number(folium.playback.getState().position) || 0;
  const pickedFrom = Number(options.fromSec);
  const pickedTo = Number(options.toSec);
  const startSec = Number.isFinite(pickedFrom)
    ? Math.max(0, pickedFrom)
    : (options.fromCurrent ? Math.max(0, fromCurrentSec) : 0);

  const spec = {
    codec: 'vp9',
    width: quality.width,
    height: quality.height,
    fps: quality.fps,
    background: 'theme',
    startSec,
  };
  if (Number.isFinite(pickedTo) && pickedTo > startSec) spec.endSec = pickedTo;

  const exportPromise = folium.rpc.call('export', { spec });
  const audioPromise = (async () => {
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
  const audioWait = waitWithTimeout(audioPromise, 60000, { ok: false, reason: 'audio-timeout' });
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
  if (audio?.ok && audio.path) {
    try {
      const muxed = await folium.rpc.call('mux', {
        startSec,
        durationSec: Number(video.durationSec) || 0,
        title: song,
        quality: quality.fileTag || quality.label,
        ffmpegPath: options.ffmpegPath || '',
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
const createPopover = (button, folium, onPick, getFfmpegPath, getAspect, setAspect) => {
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
      'position:fixed', 'z-index:2147483000', 'width:250px', 'box-sizing:border-box',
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

    const startSel = document.createElement('select');
    const endSel = document.createElement('select');
    startSel.style.cssText = SELECT_STYLE;
    endSel.style.cssText = SELECT_STYLE;

    const currentSec = (() => {
      try { return Number(folium.playback.getState().position) || 0; } catch { return 0; }
    })();
    let currentIndex = lines.findIndex((line) => currentSec >= line.startTime && currentSec < line.endTime);
    if (currentIndex < 0 && lines.length) {
      currentIndex = lines.reduce((found, line, index) => (line.startTime <= currentSec ? index : found), -1);
    }

    const fill = (sel, kind) => {
      const all = document.createElement('option');
      all.value = '-1';
      all.textContent = kind === 'start' ? '全曲 · 从开头' : '全曲 · 到结尾';
      sel.appendChild(all);
      lines.forEach((line, index) => {
        const option = document.createElement('option');
        option.value = String(index);
        const time = fmtClock(kind === 'start' ? line.startTime : line.endTime);
        option.textContent = `${kind === 'start' ? '从' : '到'} ${time} 第${index + 1}句`;
        option.title = line.text;
        sel.appendChild(option);
      });
      // 默认当前句：整首导出在宿主里是按帧逐张截，长歌要几十分钟，不能再让用户一进来就点全曲。
      sel.value = currentIndex >= 0 ? String(currentIndex) : '-1';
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
        rangeHint.textContent = `${from} — ${to} · ${count} 句`;
      }
    };
    startSel.addEventListener('change', refreshHint);
    endSel.addEventListener('change', refreshHint);

    rangeRow.append(startSel, tilde, endSel);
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
      const maxSize = maxSizeFor(aspect);
      ratioHint.textContent = `${label}${maxSize.id === '4k' ? '' : ` · 最高 ${maxSize.label}`}`;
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
            rangeHint.textContent = '整首导出在宿主里很慢，确定的话再点一次同一档';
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
    foot.textContent = '导出当前歌词动画，自动合入本机音频；文字PV 激活时这枚按钮会让位。';
    foot.style.cssText = 'margin-top:9px;color:rgba(244,244,245,.44);font-size:10px;line-height:1.5;';

    root.append(head, rangeBox, ratioBox, grid, row, foot);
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

      const ratioField = field('默认画面比例', '16:9、9:16 竖屏、4:3、3:4 竖屏、1:1、4:5 竖屏、21:9；宿主导出上限 3840×2160，9:16 最高 1080P，3:4 / 4:5 / 21:9 最高 1440P。');
      const ratioSelect = document.createElement('select');
      ratioSelect.style.cssText = `${inputStyle};cursor:pointer;`;
      RATIOS.forEach((item) => {
        const option = document.createElement('option');
        option.value = item.id;
        option.textContent = `${item.label}${item.hint ? ` ${item.hint}` : ''}`;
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
      description: { 'zh-CN': '通用 MV 下载按钮的 ffmpeg 路径与导出位置。', en: 'ffmpeg path and export destination for the MV download button.' },
      settings: [
        {
          key: 'ffmpegPath',
          type: 'text',
          label: { 'zh-CN': 'ffmpeg 路径（留空自动找）', en: 'ffmpeg path (empty = auto)' },
          description: { 'zh-CN': '只在本机合音时用；填 ffmpeg.exe 的完整路径。', en: 'Used locally to mux audio; full path to ffmpeg.exe.' },
          placeholder: 'C:\\ffmpeg\\bin\\ffmpeg.exe',
          defaultValue: '',
        },
        {
          key: 'aspect',
          type: 'select',
          label: { 'zh-CN': '默认画面比例', en: 'Default aspect ratio' },
          description: {
            'zh-CN': '16:9、9:16 竖屏、4:3、3:4 竖屏、1:1、4:5 竖屏、21:9；宿主导出上限 3840×2160，9:16 最高 1080P，3:4 / 4:5 / 21:9 最高 1440P。',
            en: '16:9, 9:16 portrait, 4:3, 3:4 portrait, 1:1, 4:5 portrait, 21:9. Host export limit is 3840×2160: 9:16 tops at 1080P; 3:4, 4:5 and 21:9 top at 1440P.',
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
  const readAspect = () => ratioById(String(settingsHandle?.settings?.get?.()?.aspect || '')).id;
  const writeAspect = (value) => {
    try { settingsHandle?.settings?.set?.({ aspect: ratioById(String(value || '')).id }); } catch { /* 忽略 */ }
  };

  let handle = null;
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
          button.style.width = '22px';
          button.style.height = '22px';
          button.style.borderRadius = '7px';
          button.style.fontSize = '10px';
          button.style.letterSpacing = '';
          button.innerHTML = next === 'busy' ? ICON_SPIN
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
        }, readFfmpegPath, readAspect, writeAspect);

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
    try { handle?.unregister?.(); } catch { /* 宿主收尾也会清 */ }
    try { settingsHandle?.unregister?.(); } catch { /* 忽略 */ }
  };
};

export default activate;
