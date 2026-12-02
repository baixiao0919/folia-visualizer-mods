// mods/visualizer-kinetic/editorPage.mjs
// 文字PV 操作台：把原版单文件编辑台装进一个自建的全屏浮层。
//
// 这里不再注册 host 的 homeTabs（那会在首页导航里多出一个页签），
// 入口改由样式设置面板（client.mjs 的 settingsPanel）里的「文字PV 操作台」按钮打开。
//
// 外层这一份只做三件事：
//   1. 打开时把「当前歌词 + 这首歌存过的工程 + 主题四色」推给页面（inject）；
//   2. 页面每 500ms 回一份快照 → 落进工程库，并广播给正在放的渲染页；
//   3. 播放器的进度/播放态与页面的控制条互相同步。

import { readKineticProjectMany, writeKineticProjectMany } from './projectMemory.mjs';
import { editorHtml } from './editorPageHtml.mjs';

/** 页内相对资源（./editor-host.js 等）的落点：模组自己目录下的 jizura/。 */
const JIZURA_BASE = new URL('./jizura/', import.meta.url).href;
const MOD_SOURCE = 'folia-kinetic';
const HOST_SOURCE = 'jizura-editor-host';

/** srcdoc 没有自己的地址，相对路径只能靠 <base> 指路。 */
const withBase = (html) => {
    const tag = `<base href="${JIZURA_BASE}">`;
    if (/<head[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, (match) => match + tag);
    return tag + html;
};

const toLrc = (lines) => lines.map((line) => {
    const minutes = Math.floor(Math.max(0, line.startTime) / 60);
    const seconds = Math.max(0, line.startTime) - minutes * 60;
    return `[${String(minutes).padStart(2, '0')}:${seconds.toFixed(2).padStart(5, '0')}]${line.fullText}`;
}).join('\n');

/** 与渲染侧同一套键：有「来源 + id」用它，没有退回「歌名 + 歌手」。 */
const resolveSongKey = (song) => {
    if (!song) return null;
    if (song.source && song.id) return `${song.source}:${song.id}`;
    const title = song.title || '';
    if (!title) return null;
    return `${title}|${song.artist || ''}`;
};

/** 与舞台同一套「多键」规则：歌名键在前、id 键在后，存读都覆盖两种。 */
const resolveSongKeys = (song) => {
    if (!song) return [];
    const keys = [];
    const title = String(song.title || '').trim();
    if (title) keys.push(`${title}|${String(song.artist || '').trim()}`);
    if (song.source && song.id) keys.push(`${song.source}:${song.id}`);
    return keys;
};

const resolveFontFamily = (theme) => {
    if (!theme) return '';
    if (theme.fontFamily) return theme.fontFamily;
    const stack = Array.isArray(theme.fontFamilyStack) ? theme.fontFamilyStack : [];
    return stack[0] || '';
};

/** 只把纯数据挑出来发给页面：主题对象里不需要的函数一概不带。 */
const themePayload = (theme) => (theme ? {
    backgroundColor: theme.backgroundColor,
    primaryColor: theme.primaryColor,
    secondaryColor: theme.secondaryColor,
    accentColor: theme.accentColor,
    wordColors: theme.wordColors,
} : null);

/**
 * 在一个已经挂到 body 上的容器里装载编辑台。
 *
 * @param {any} folium
 * @param {HTMLElement} container 全屏浮层容器（调用方负责 append / remove）
 * @param {{ theme?: any; onClose?: () => void }} options
 * @returns {{ destroy: () => void }}
 */
export const mountEditorOverlay = (folium, container, options = {}) => {
    const close = typeof options.onClose === 'function' ? options.onClose : () => undefined;
    const wrap = document.createElement('div');
    // 全面屏手机：底部手势条会盖住操作台的走带条，这里让出 safe-area，整页缩到可用区域内。
    wrap.style.cssText = 'position:absolute;top:0;left:0;right:0;bottom:env(safe-area-inset-bottom, 0px);overflow:hidden;background:#0b0b0c;';
    container.appendChild(wrap);

    const frame = document.createElement('iframe');
    frame.title = '文字PV 操作台';
    frame.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;border:0;';
    frame.setAttribute('allow', 'autoplay');
    // 与渲染页同一条路：html 当字符串进 srcdoc，<base> 把 ./editor-host.js 指回 jizura/。
    frame.srcdoc = withBase(editorHtml);
    wrap.appendChild(frame);

    // 触屏设备再补一颗「返回」：系统返回手势、左缘滑动都可能被壳或系统手势吃掉，
    // 手机上总得留一个百分百能点到的出口。鼠标环境不显示。
    let touchExit = null;
    if (window.matchMedia && window.matchMedia('(pointer: coarse)').matches) {
        touchExit = document.createElement('button');
        touchExit.type = 'button';
        touchExit.textContent = '返回';
        touchExit.style.cssText = [
            'position:fixed',
            'top:calc(10px + env(safe-area-inset-top, 0px))',
            'right:calc(12px + env(safe-area-inset-right, 0px))',
            'z-index:2147483647',
            'height:40px',
            'padding:0 16px',
            'border:1px solid rgba(255,255,255,.28)',
            'border-radius:20px',
            'background:rgba(0,0,0,.72)',
            'color:#fff',
            'font-size:14px',
            'letter-spacing:.02em',
            'backdrop-filter:blur(10px)',
            'cursor:pointer',
        ].join(';');
        touchExit.addEventListener('click', () => { close(); });
        wrap.appendChild(touchExit);
    }

    // 浮层铺满整窗，返回只留 Esc：不再放箭头钮（点它容易误触页面内容，而且焦点在页面里时也点不到）。
    // Esc 要「一定能退回」，所以外层窗口和页面内部各挂一份捕获监听：焦点落在 iframe 里时，
    // keydown 不会冒泡到外层，只挂外层会漏。

    const disposers = [];
    let ready = false;
    let closed = false;

    /* ---- 安卓返回：历史记录 + 左缘滑动 ---- */
    // WebView 的系统返回键/全面屏滑动手势，多数实现是走 history.back()。
    // 所以打开编辑台时压一条历史记录：系统返回 → popstate → 关台，回到播放页。
    const HISTORY_KEY = '__kineticEditor';
    const historyId = `kinetic-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    let pushedHistory = false;
    const onPopState = () => { close(); };
    try {
        history.pushState({ ...(history.state || {}), [HISTORY_KEY]: historyId }, '', location.href);
        pushedHistory = true;
        window.addEventListener('popstate', onPopState);
    } catch {
        // 个别 WebView 禁 pushState：下面左缘滑动仍然可用
    }
    disposers.push(() => {
        window.removeEventListener('popstate', onPopState);
        // 正常关闭时把这条历史记录退掉，别让用户按两次返回才退出页面。
        try {
            if (pushedHistory && history.state && history.state[HISTORY_KEY] === historyId) history.back();
        } catch { /* 忽略 */ }
    });

    // 没有把返回转给 history 的壳（三键导航、老 WebView）：左缘往内划也关掉。
    let swipe = null;
    const EDGE = 28;
    const onSwipeStart = (event) => {
        const point = event.touches && event.touches[0];
        if (!point) return;
        if (point.clientX > EDGE) return;
        swipe = { x: point.clientX, y: point.clientY, at: Date.now() };
    };
    const onSwipeMove = (event) => {
        if (!swipe) return;
        const point = event.touches && event.touches[0];
        if (!point) return;
        const dx = point.clientX - swipe.x;
        const dy = Math.abs(point.clientY - swipe.y);
        if (dx > 64 && dy < 70 && Date.now() - swipe.at < 900) {
            swipe = null;
            close();
        } else if (dy > 90 || dx < -30 || Date.now() - swipe.at > 900) {
            swipe = null;
        }
    };
    const onSwipeEnd = () => { swipe = null; };
    wrap.addEventListener('touchstart', onSwipeStart, { passive: true });
    wrap.addEventListener('touchmove', onSwipeMove, { passive: true });
    wrap.addEventListener('touchend', onSwipeEnd, { passive: true });
    wrap.addEventListener('touchcancel', onSwipeEnd, { passive: true });
    disposers.push(() => {
        wrap.removeEventListener('touchstart', onSwipeStart);
        wrap.removeEventListener('touchmove', onSwipeMove);
        wrap.removeEventListener('touchend', onSwipeEnd);
        wrap.removeEventListener('touchcancel', onSwipeEnd);
    });

    const playback = folium.playback.getState();
    const songKeys = resolveSongKeys(playback.song);
    const songKey = songKeys[0] || null;
    const lines = folium.lyrics.getLines();
    const lrc = toLrc(lines);
    const theme = options.theme || null;
    const fontFamily = resolveFontFamily(theme);

    const post = (message) => {
        frame.contentWindow?.postMessage({ source: MOD_SOURCE, ...message }, '*');
    };

    /** 把歌词与存过的工程注进去；页面没就绪就等它的 ready。 */
    const sendInject = () => {
        if (!ready) return;
        const saved = readKineticProjectMany(songKeys) || {};
        post({
            type: 'inject',
            songKey,
            songKeys,
            lrc,
            // 存过的工程原样带上：风格、比例、fx、配色、字体、手动时间、逐字覆写都在里面。
            project: saved,
            theme: themePayload(theme),
            fontFamily,
        });
    };

    /* ---- 编辑台 → 外层 ---- */
    let channel = null;
    if (typeof BroadcastChannel !== 'undefined') {
        channel = new BroadcastChannel('kinetic-project');
    }

    const onMessage = (event) => {
        if (event.source !== frame.contentWindow) return;
        const data = event.data;
        if (!data || data.source !== HOST_SOURCE) return;

        if (data.type === 'ready') {
            ready = true;
            sendInject();
            return;
        }

        if (data.type === 'snapshot') {
            const project = data.project;
            if (!project || !songKey) return;
            // plan 一并存：下次放这首歌能直接复用这份排版，不用引擎再算。
            // 两个键都写：舞台的 song 可能没有 id，只写 id 键就会「存了但播放页读不到」。
            writeKineticProjectMany(songKeys, { ...project, plan: data.plan || project.plan || null });
            if (channel) {
                channel.postMessage({ type: 'project', songKey, songKeys, project });
                if (data.plan) {
                    channel.postMessage({ type: 'plan', songKey, songKeys, sourceLyrics: lrc, plan: data.plan });
                }
            }
            return;
        }

        if (data.type === 'close') {
            close();
            return;
        }

        if (data.type === 'toggle-play') {
            try { folium.playback.toggle(); } catch (error) { console.warn('[kinetic] 播放切换失败', error); }
            return;
        }

        if (data.type === 'user-seek' && Number.isFinite(data.time)) {
            try { folium.playback.seekToLyricTime(Math.max(0, data.time)); } catch (error) { console.warn('[kinetic] 跳转失败', error); }
            return;
        }

        if (data.type === 'volume' && Number.isFinite(data.volume)) {
            try { folium.playback.setVolume(data.volume); } catch (error) { console.warn('[kinetic] 设音量失败', error); }
        }
    };
    window.addEventListener('message', onMessage);

    /* ---- 外层 → 编辑台：播放头与播放态 ---- */
    let lastPlaying = null;
    let lastPosition = null;
    const syncTransport = () => {
        if (!ready) return;
        let state;
        try {
            state = folium.playback.getState();
        } catch {
            return;
        }
        if (!state.song) return;
        const playing = state.state === 'playing';
        if (playing !== lastPlaying) {
            lastPlaying = playing;
            post({ type: 'set-playing', playing });
        }
        const position = state.position;
        if (Number.isFinite(position) && (lastPosition === null || Math.abs(position - lastPosition) > 0.35)) {
            lastPosition = position;
            post({ type: 'seek', time: position });
        }
    };
    const timer = window.setInterval(syncTransport, 300);
    disposers.push(() => window.clearInterval(timer));

    /* ---- 关闭：返回钮 / Esc ---- */
    const destroy = () => {
        if (closed) return;
        closed = true;
        disposers.forEach((fn) => { try { fn(); } catch { /* 忽略 */ } });
        window.removeEventListener('message', onMessage);
        window.removeEventListener('keydown', onKeydown, true);
        window.removeEventListener('keyup', onKeydown, true);
        if (channel) channel.close();
        wrap.remove();
    };

    const isEsc = (event) => event.key === 'Escape' || event.key === 'Esc' || event.code === 'Escape' || event.keyCode === 27;

    const onKeydown = (event) => {
        if (!isEsc(event)) return;
        event.preventDefault();
        event.stopPropagation();
        close();
    };

    /* ---- 关闭：Esc（外层 + 页面内双挂） ---- */
    let innerCleanup = null;
    let boundDoc = null;
    const bindInnerEsc = () => {
        try {
            const innerWindow = frame.contentWindow;
            const innerDoc = frame.contentDocument;
            if (!innerWindow || !innerDoc) return false;
            // 同一个 document 已经挂过就不再重挂；srcdoc 载入会换掉 document，这里靠比对照出来。
            if (boundDoc === innerDoc && innerCleanup) return true;
            innerCleanup?.();
            innerCleanup = null;
            // 捕获阶段挂 window 与 document：页面自己的快捷键、输入框都拦不掉这一下。
            innerWindow.addEventListener('keydown', onKeydown, true);
            innerWindow.addEventListener('keyup', onKeydown, true);
            innerDoc.addEventListener('keydown', onKeydown, true);
            innerDoc.addEventListener('keyup', onKeydown, true);
            // 左缘滑动：iframe 铺满浮层，触摸事件全落在页面里，外层收不到，得挂到页面上。
            innerDoc.addEventListener('touchstart', onSwipeStart, { passive: true, capture: true });
            innerDoc.addEventListener('touchmove', onSwipeMove, { passive: true, capture: true });
            innerDoc.addEventListener('touchend', onSwipeEnd, { passive: true, capture: true });
            innerDoc.addEventListener('touchcancel', onSwipeEnd, { passive: true, capture: true });
            innerCleanup = () => {
                try {
                    innerWindow.removeEventListener('keydown', onKeydown, true);
                    innerWindow.removeEventListener('keyup', onKeydown, true);
                    innerDoc.removeEventListener('keydown', onKeydown, true);
                    innerDoc.removeEventListener('keyup', onKeydown, true);
                    innerDoc.removeEventListener('touchstart', onSwipeStart, { capture: true });
                    innerDoc.removeEventListener('touchmove', onSwipeMove, { capture: true });
                    innerDoc.removeEventListener('touchend', onSwipeEnd, { capture: true });
                    innerDoc.removeEventListener('touchcancel', onSwipeEnd, { capture: true });
                } catch { /* 页面已经拆掉，忽略 */ }
            };
            boundDoc = innerDoc;
            return true;
        } catch {
            return false;
        }
    };

    window.addEventListener('keydown', onKeydown, true);
    window.addEventListener('keyup', onKeydown, true);
    // 初始的 about:blank 会被 srcdoc 顶掉，所以 load 时再重挂一遍，挂到真正的页面 document 上。
    frame.addEventListener('load', () => {
        boundDoc = null;
        innerCleanup?.();
        innerCleanup = null;
        bindInnerEsc();
    });
    bindInnerEsc();
    // 兜底：页面自己重建 document 时 250ms 内重挂，覆盖打开/一键生成后的焦点切换。
    const bindTimer = window.setInterval(() => { bindInnerEsc(); }, 250);
    disposers.push(() => {
        window.clearInterval(bindTimer);
        innerCleanup?.();
    });

    disposers.push(destroy);

    return { destroy };
};
