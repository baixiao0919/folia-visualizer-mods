// mods/visualizer-kinetic/client.mjs
// 文字PV：渲染完全交给 JIZURA 原版引擎（./jizura/，iframe 里塞 srcdoc）。
//
// 这个样式在 Folia 里原本是内建模式（src/components/visualizer/kinetic），搬进模组后
// 协议一字未改：Folia 把歌词（LRC）、主题四色、AI 关键字色、主题字体与播放时间推给渲染页；
// 握手仍是「加载完就先发，收到 ready 的回应前每 300ms 重发」。
//
// 坑：folia-mod:// 只放行 .js / .mjs（modProtocol.cjs 的 SERVABLE_EXTENSIONS），
// 直接给 iframe.src 指 render.html 会拿到 403 "Forbidden file type"。所以页面本体由
// renderPage.mjs 以字符串带进来塞进 srcdoc，再用 <base> 把 ./jizura.engine.js 指回模组目录。
//
// 编辑台（「文字PV 操作台」）不再挂到首页导航：入口放在本样式的设置面板里（settingsPanel），
// 点开后是一层自建全屏浮层。原版单文件版 editor.html 同样走 srcdoc，
// 打开时把当前歌词与已存工程注进去，改动经 BroadcastChannel 回到这里，再转给渲染页。

import { initProjectMemory, isLiteHost, readKineticProject, readKineticProjectMany } from './projectMemory.mjs';
import { mountEditorOverlay } from './editorPage.mjs';
import { renderHtml } from './renderPage.mjs';
import { clearFont, loadFont, pickFont, readFontMeta } from './fontFile.mjs';

/** 图片里相对资源的落点：模组自己目录下的 jizura/。 */
const JIZURA_BASE = new URL('./jizura/', import.meta.url).href;

/** srcdoc 没有自己的地址，相对路径只能靠 <base> 指路。 */
const withBase = (html) => {
    const tag = `<base href="${JIZURA_BASE}">`;
    if (/<head[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, (match) => match + tag);
    return tag + html;
};

/**
 * 沙箱页（allow-scripts，没有 allow-same-origin）是不透明源，
 * 从 folia-mod:// 取外部脚本会被当成跨源拦掉。所以引擎代码由这边读回来，
 * 以 <script> 内联进 srcdoc —— 与编辑台同一套做法。
 */
const ENGINE_TAG = '<script src="./jizura.engine.js"></script>';
let enginePromise = null;
const loadEngine = () => {
    enginePromise ??= fetch(new URL('./jizura/jizura.engine.js', import.meta.url))
        .then((res) => {
            if (!res.ok) throw new Error('engine-fetch-' + res.status);
            return res.text();
        })
        .then((code) => code.replace(/<\/script/gi, '<\\/script'));
    return enginePromise;
};

/** 把外部脚本换成内联，再补 <base>（引擎里少数相对路径仍要用）。 */
const withInlineEngine = (html, code) => {
    const inlined = html.includes(ENGINE_TAG)
        ? html.replace(ENGINE_TAG, `<script>${code}</script>`)
        : html;
    return withBase(inlined);
};

/**
 * 衬线字体的落点。
 *
 * 主题里选「衬线」时字体栈第一个是「獅尾四季春加糖SC」，手机上根本没有这个族名，
 * 后面的思源宋体/宋体同样没有，最后只能落到无衬线 —— 这就是「手机上改字体没变化」。
 * Folia 自己主体用的是 'Folia Noto Serif SC'（CDN 上的 woff2）；渲染页里也挂同一份，
 * 手机上就能真的显示宋体。规则在 renderPage.mjs 的 <style> 里。
 */
const FOLIA_SERIF_FAMILY = 'Folia Noto Serif SC';

const GENERIC_FONTS = new Set([
    'serif', 'sans-serif', 'monospace', 'cursive', 'fantasy', 'system-ui',
    'ui-serif', 'ui-sans-serif', 'ui-monospace', 'ui-rounded', 'emoji', 'math', 'fangsong',
    'inherit', 'initial', 'unset', 'revert',
]);

const SERIF_NAMES = new Set([
    'noto serif cjk sc', 'source han serif sc', 'songti sc', 'stsong', 'simsun',
    'noto serif jp', 'source han serif jp', 'yu mincho', 'ms pmincho',
    '獅尾四季春加糖sc', 'iowan old style', 'georgia', 'times new roman',
]);

const pickConcrete = (stack) => String(stack || '')
    .split(',')
    .map((token) => token.replace(/["']/g, '').trim())
    .filter(Boolean)
    .find((name) => !GENERIC_FONTS.has(name.toLowerCase())) || '';

/**
 * 主题最终该用哪个字体族名。
 *
 * - 用户在模组设置里自己选了字体文件：直接用那一份（族名固定，字节另走 fontPayload）；
 * - 主题指向 Folia 的「上传字体」：那是宿主私有存储里的东西，模组不再去读，按没选处理；
 * - 衬线：换成渲染页里挂好的 Folia 衬线字体；
 * - 其余：第一个具体族名（安卓的黑体有 Noto Sans CJK 兜底）。
 */
const resolveFontFamily = (folium, theme, ownFont) => {
    if (ownFont?.family) return ownFont.family;
    if (!theme) return '';
    const raw = String(theme.fontFamily || '').trim();
    if (raw) {
        if (raw.toLowerCase().startsWith('foliauploadedlyricsfont')) return '';
        if (theme.fontStyle === 'serif' || SERIF_NAMES.has(raw.toLowerCase())) return FOLIA_SERIF_FAMILY;
        return raw;
    }
    if (theme.fontStyle === 'serif') return FOLIA_SERIF_FAMILY;
    let concrete = '';
    try {
        concrete = pickConcrete(folium.theme.resolveFontStack(theme));
    } catch {
        concrete = '';
    }
    if (concrete && SERIF_NAMES.has(concrete.toLowerCase())) return FOLIA_SERIF_FAMILY;
    return concrete;
};


/** 歌词行转 LRC 文本（原版 parseLyrics 认这个格式）。 */
const toLrc = (lines) => lines.map((line) => {
    const minutes = Math.floor(Math.max(0, line.startTime) / 60);
    const seconds = Math.max(0, line.startTime) - minutes * 60;
    return `[${String(minutes).padStart(2, '0')}:${seconds.toFixed(2).padStart(5, '0')}]${line.fullText}`;
}).join('\n');

/**
 * 这首歌的键：有「来源 + id」就用它，没有就退回「歌名 + 歌手」。
 * Folia 0.8 起歌曲信息只剩歌名与歌手，id 常常是空的。
 */
const resolveSongKey = (song) => {
    if (!song) return null;
    if (song.source && song.id) return `${song.source}:${song.id}`;
    const title = song.title || '';
    if (!title) return null;
    return `${title}|${song.artist || ''}`;
};

/**
 * 同一首歌能算出的所有键，按「最稳」排序。
 *
 * 0.8.x 里舞台拿到的 song 常常只有歌名+歌手（没有 source/id），而播放状态里两个都有，
 * 于是编辑台存到 `fnmusic:xxx`、舞台却按 `歌名|歌手` 去读 —— 两边键不相等，改完就「存了没生效」。
 * 所以键不写死一个：读的时候挨个试、写的时候全都写，谁先到都对得上。
 */
const resolveSongKeys = (song) => {
    if (!song) return [];
    const keys = [];
    const title = String(song.title || '').trim();
    if (title) keys.push(`${title}|${String(song.artist || '').trim()}`);
    if (song.source && song.id) keys.push(`${song.source}:${song.id}`);
    return keys;
};

/** 歌词只按「去掉时间轴之后的正文」比对：同一首歌两边拼 LRC 的细节可能不一样。 */
const lyricText = (text) => String(text || '')
    .split(/\r?\n/)
    .map((line) => line.replace(/^\[[^\]]*\]/, '').trim())
    .filter(Boolean)
    .join('\u0001');

const sameLyrics = (a, b) => Boolean(a) && Boolean(b) && lyricText(a) === lyricText(b);

/**
 * 当前这一份舞台的桥（样式设置面板里要它来暂停外层渲染、拿主题与歌词）。
 * 样式没挂载时（不在播放页）是 null。
 */
let stageBridge = null;
/** 已经打开的「文字PV 操作台」浮层，同一时刻只允许一个。 */
let editorOverlay = null;

/**
 * 打开操作台：自建一层全屏浮层装编辑器，打开期间停掉舞台渲染（两套一起跑会掉帧）。
 *
 * @param {any} folium
 * @param {{ theme?: any } | null} source 主题来源（设置面板的 ctx.getTheme，或当前舞台）
 */
const openEditor = (folium, source) => {
    if (editorOverlay) return;
    // 真操作台一开，预热那份就先拆掉：两套引擎一起跑会掉帧、也白占内存。
    try { destroyWarmEditor(); } catch { /* 还没定义也没关系 */ }
    const host = document.createElement('div');
    host.style.cssText = 'position:fixed;inset:0;z-index:2147483000;background:#0b0b0c;';
    document.body.appendChild(host);

    try { stageBridge?.pause(true); } catch (error) { console.warn('[kinetic] 暂停舞台失败', error); }

    let handle = null;
    const teardown = () => {
        try { handle?.destroy(); } catch (error) { console.warn('[kinetic] 关闭操作台失败', error); }
        host.remove();
        editorOverlay = null;
        try { stageBridge?.pause(false); } catch (error) { console.warn('[kinetic] 恢复舞台失败', error); }
        // 广播可能因为键/时序没落到渲染页：关台后从存盘再推一次，保证「改完就生效」。
        try { stageBridge?.refresh?.(); } catch (error) { console.warn('[kinetic] 重放工程失败', error); }
    };

    handle = mountEditorOverlay(folium, host, {
        theme: source?.theme ?? stageBridge?.theme ?? null,
        onClose: teardown,
    });
    editorOverlay = handle;
};

/** 当前是不是文字PV；用来决定小按钮显不显示。 */
const KINETIC_MODE_ID = 'mod:visualizer-kinetic:kinetic';

/** 与宿主面板同一套观感：28px 方角小图标按钮，底色/字色抄面板变量，hover 跟着亮。 */
/** 空闲态：一枚星芒图标（和播放条那排小按钮同尺寸）。 */
const CHIP_ICON = `<svg aria-hidden="true" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4.2l1.35 3.85L16.2 9.4l-3.85 1.35L11 14.6l-1.35-3.85L5.8 9.4l3.85-1.35L11 4.2z"/><path d="M17.6 13.6l.85 2.35 2.35.85-2.35.85-.85 2.35-.85-2.35-2.35-.85 2.35-.85.85-2.35z"/></svg>`;
/** 播放条里那枚跟旁边图标按钮同尺寸，图标也放大到 18。 */
const CHIP_ICON_BAR = CHIP_ICON.replace('width="15" height="15"', 'width="18" height="18"');
/** 生成中：一圈转动的弧（用 SVG 自带动画，不往宿主 head 里塞 keyframes）。 */
const CHIP_SPINNER = `<svg aria-hidden="true" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M12 4.2a7.8 7.8 0 1 1-5.52 2.28"><animateTransform attributeName="transform" type="rotate" from="0 12 12" to="360 12 12" dur="0.9s" repeatCount="indefinite"/></path></svg>`;

let omakaseRunning = false;

const setIdleChip = (chip) => {
    chip.disabled = false;
    chip.style.width = `${chip.dataset.kineticSize || 22}px`;
    chip.style.padding = '0';
    chip.style.gap = '0';
    chip.setAttribute('aria-label', '一键生成');
    chip.title = '按当前勾选项直接重新生成这版排版';
    // 只在状态真的变化时重建 innerHTML：每 100ms 重写一次会让 SVG 动画不断从头开始，看着就是抖。
    if (chip.dataset.chipState === 'idle') return;
    chip.dataset.chipState = 'idle';
    chip.innerHTML = Number(chip.dataset.kineticSize) >= 18 ? CHIP_ICON_BAR : CHIP_ICON;
};

const setRunningChip = (chip, elapsedMs) => {
    chip.disabled = true;
    chip.style.width = `${chip.dataset.kineticSize || 22}px`;
    chip.style.padding = '0';
    chip.title = `正在按当前勾选项生成 ${(elapsedMs / 1000).toFixed(1)}s，完成后自动回到播放页`;
    if (chip.dataset.chipState === 'running') return;
    chip.dataset.chipState = 'running';
    chip.innerHTML = CHIP_SPINNER;
};

/** 这一份后台任务现在挂着的按钮（播放条那枚）；转圈、恢复都从这张表走。 */
const activeChips = new Set();

/**
 * Folia Lite（安卓壳）上没有 `progressButtons` 注册表，面板里的入口又埋在「更多设置」里，
 * 要连点四五层才能到「一键生成」。这里只往宿主交给 `mount(container)` 的那个容器里放一枚
 * 自己的浮动按钮——那是模组自己的画布，不是宿主 UI：不按文案找节点、不往宿主 head 塞样式、
 * 不碰任何宿主组件。桌面端有 progressButtons，这里直接不挂，避免和播放条那枚重复。
 *
 * 单击：后台「一键生成」；长按 0.7s：打开操作台。生成中显示转圈，结束后按钮变对勾/感叹号，
 * 旁边弹一条自己的小提示（Lite 的 ui.toast 是空桩，只能自己画）。
 */
const installStageChip = (folium, wrap, ctx) => {
    // 有 progressButtons 的宿主（桌面正式版）已经有播放条那枚，这里一律不挂：
    // 双端各走各的入口，永远只有一颗按钮。
    const hasProgressRegistry = Boolean(folium?.registries?.progressButtons?.register);
    if (!isLiteHost(folium) || hasProgressRegistry) return () => undefined;

    const ICON = (size, body) => `<svg aria-hidden="true" viewBox="0 0 24 24" width="${size}" height="${size}" `
        + `fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
    const ICON_IDLE = ICON(21, '<path d="M11 4.2l1.35 3.85L16.2 9.4l-3.85 1.35L11 14.6l-1.35-3.85L5.8 9.4l3.85-1.35L11 4.2z"/>'
        + '<path d="M17.6 13.6l.85 2.35 2.35.85-2.35.85-.85 2.35-.85-2.35-2.35-.85 2.35-.85.85-2.35z"/>');
    const ICON_SPIN = ICON(19, '<path d="M12 4.2a7.8 7.8 0 1 1-5.52 2.28">'
        + '<animateTransform attributeName="transform" type="rotate" from="0 12 12" to="360 12 12" dur="0.9s" repeatCount="indefinite"/></path>');
    const ICON_OK = ICON(20, '<path d="M4.6 12.6l4.9 4.9L19.4 7.6"/>');
    const ICON_FAIL = ICON(20, '<path d="M12 6.4v7.2"/><path d="M12 17.4v.2"/>');

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.dataset.chipState = 'idle';
    btn.setAttribute('aria-label', '一键生成');
    btn.style.cssText = [
        'position:absolute', 'right:10px', 'bottom:84px',
        'width:46px', 'height:46px', 'padding:0', 'border:0', 'border-radius:999px',
        'display:flex', 'align-items:center', 'justify-content:center',
        'background:rgba(18,18,20,.46)', 'color:#fff',
        'backdrop-filter:blur(12px)', '-webkit-backdrop-filter:blur(12px)',
        'box-shadow:0 6px 18px rgba(0,0,0,.26)',
        'pointer-events:auto', 'opacity:.34', 'transform:scale(1)',
        'transition:opacity .35s ease, transform .12s ease',
        'touch-action:manipulation', '-webkit-tap-highlight-color:transparent', 'cursor:pointer',
    ].join(';');
    btn.innerHTML = ICON_IDLE;

    const pill = document.createElement('div');
    pill.style.cssText = [
        'position:absolute', 'right:64px', 'bottom:96px',
        'max-width:186px', 'padding:6px 11px', 'border-radius:999px',
        'background:rgba(18,18,20,.74)', 'color:#fff',
        'font:500 12px/1.35 -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif',
        'white-space:nowrap', 'overflow:hidden', 'text-overflow:ellipsis',
        'opacity:0', 'transform:translateX(6px)',
        'transition:opacity .2s ease, transform .2s ease',
        'pointer-events:none',
    ].join(';');

    /** 空闲 2.6s 没碰就再淡下去，不长时间压着画面。 */
    let dimTimer = null;
    const idleOpacity = () => (btn.dataset.chipState === 'idle' ? '.34' : '1');

    /*
     * 宿主单击舞台会收起底部控制条。这枚按钮在我们自己的画布上，不会跟着走，
     * 于是自己跟一遍：只听自己页面上的指针手势（document 级，不查宿主节点、不认文案），
     * 点一下就跟着收、再点一下跟着回。底部那截留给迷你条和面板，不参与。
     */
    let chromeVisible = true;
    const applyChrome = () => {
        if (!chromeVisible) {
            btn.style.opacity = '0';
            btn.style.pointerEvents = 'none';
            pill.style.opacity = '0';
            return;
        }
        btn.style.pointerEvents = 'auto';
        btn.style.opacity = idleOpacity();
        if (pill.textContent && pill.dataset.show === '1') pill.style.opacity = '1';
    };
    const CHROME_BOTTOM = 130;

    const armDim = () => {
        window.clearTimeout(dimTimer);
        dimTimer = window.setTimeout(() => {
            if (!chromeVisible) return;
            if (btn.dataset.chipState === 'idle') btn.style.opacity = '.34';
            if (pill.textContent) { pill.style.opacity = '0'; pill.dataset.show = '0'; }
        }, 2600);
    };
    const wake = () => {
        if (!chromeVisible) { chromeVisible = true; }
        applyChrome();
        armDim();
    };

    let resetTimer = null;
    const paint = (state, text) => {
        btn.dataset.chipState = state;
        btn.innerHTML = state === 'running' ? ICON_SPIN
            : state === 'ok' ? ICON_OK
                : state === 'fail' ? ICON_FAIL
                    : ICON_IDLE;
        btn.style.opacity = chromeVisible ? idleOpacity() : '0';
        if (text) {
            pill.textContent = text;
            pill.dataset.show = '1';
            pill.style.opacity = chromeVisible ? '1' : '0';
            pill.style.transform = 'translateX(0)';
        } else {
            pill.dataset.show = '0';
            pill.style.opacity = '0';
            pill.style.transform = 'translateX(6px)';
        }
    };

    const run = () => {
        if (btn.dataset.chipState === 'running') return;
        window.clearTimeout(resetTimer);
        const startedAt = Date.now();
        const started = runOmakaseInBackground(folium, (ok) => {
            const secs = ((Date.now() - startedAt) / 1000).toFixed(1);
            paint(ok ? 'ok' : 'fail', ok ? `已重新生成 · ${secs}s` : '没生成出来，进操作台试试');
            window.clearTimeout(resetTimer);
            resetTimer = window.setTimeout(() => { paint('idle'); armDim(); }, 1900);
        });
        if (!started) {
            // 操作台开着或已有一次在跑：给一句就收，不再排第二条。
            paint(btn.dataset.chipState === 'running' ? 'running' : 'idle', '操作台开着，在里面点「一键生成」');
            window.clearTimeout(resetTimer);
            resetTimer = window.setTimeout(() => { if (btn.dataset.chipState === 'idle') paint('idle'); armDim(); }, 1700);
            return;
        }
        paint('running', '正在生成…首次会慢一点');
    };

    // 长按进操作台：pointerdown 起计时，抬起/移出/取消都作废。
    let pressTimer = null;
    let longPressed = false;
    const cancelPress = () => {
        window.clearTimeout(pressTimer);
        pressTimer = null;
        btn.style.transform = 'scale(1)';
    };
    btn.addEventListener('pointerdown', (event) => {
        event.stopPropagation();
        btn.style.transform = 'scale(.92)';
        wake();
        longPressed = false;
        pressTimer = window.setTimeout(() => {
            pressTimer = null;
            longPressed = true;
            btn.style.transform = 'scale(1)';
            try { openEditor(folium, { theme: ctx?.getTheme?.() ?? null }); } catch (error) { console.warn('[kinetic] 打开操作台失败', error); }
        }, 700);
    });
    btn.addEventListener('pointerup', (event) => { event.stopPropagation(); cancelPress(); wake(); });
    btn.addEventListener('pointercancel', () => cancelPress());
    btn.addEventListener('pointerleave', () => cancelPress());
    btn.addEventListener('click', (event) => {
        // 按钮在舞台上：宿主靠单击显隐控制条，别让它跟着一起触发。
        event.preventDefault();
        event.stopPropagation();
        if (longPressed) { longPressed = false; return; }
        cancelPress();
        wake();
        run();
    });

    armDim();

    /*
     * 「点舞台 → 跟着收控制条」的手势镜像：
     * 只读自己页面上的 pointer 事件，不查宿主节点、不认文案、不改宿主结构；
     * 判定一次「单击舞台」= 没落在按钮/气泡上、没滑动、没长按、不在底部控制区。
     */
    let tapOnChip = false;
    let tapX = 0;
    let tapY = 0;
    let tapAt = 0;
    let tapMoved = false;
    const onDocDown = (event) => {
        const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
        tapOnChip = path.includes(btn) || path.includes(pill);
        tapX = event.clientX;
        tapY = event.clientY;
        tapAt = Date.now();
        tapMoved = false;
    };
    const onDocMove = (event) => {
        if (tapMoved) return;
        if (Math.hypot(event.clientX - tapX, event.clientY - tapY) > 12) tapMoved = true;
    };
    const onDocUp = (event) => {
        if (tapOnChip || tapMoved) return;
        if (Date.now() - tapAt > 600) return;
        const y = event.clientY;
        if (y < 8) return;
        if (y > window.innerHeight - CHROME_BOTTOM) return;
        chromeVisible = !chromeVisible;
        applyChrome();
        if (!chromeVisible) armDim();
    };
    document.addEventListener('pointerdown', onDocDown, true);
    document.addEventListener('pointermove', onDocMove, true);
    document.addEventListener('pointerup', onDocUp, true);

    wrap.appendChild(pill);
    wrap.appendChild(btn);

    return () => {
        window.clearTimeout(dimTimer);
        window.clearTimeout(resetTimer);
        window.clearTimeout(pressTimer);
        document.removeEventListener('pointerdown', onDocDown, true);
        document.removeEventListener('pointermove', onDocMove, true);
        document.removeEventListener('pointerup', onDocUp, true);
        btn.remove();
        pill.remove();
    };
};


/**
 * 预热着的那一份后台操作台：面板一打开就悄悄装到屏幕外，点按钮时只注歌词 + 点大按钮，
 * 不用每次再解析 4.5MB 的引擎（之前慢主要慢在装页面）。
 */
let warmEditor = null;
let warmIdleTimer = null;
const WARM_IDLE_MS = 120000;

const clearWarmIdle = () => {
    if (warmIdleTimer !== null) {
        window.clearTimeout(warmIdleTimer);
        warmIdleTimer = null;
    }
};

const armWarmIdle = () => {
    clearWarmIdle();
    warmIdleTimer = window.setTimeout(destroyWarmEditor, WARM_IDLE_MS);
};

const destroyWarmEditor = () => {
    clearWarmIdle();
    const entry = warmEditor;
    warmEditor = null;
    if (!entry) return;
    try { entry.handle?.destroy(); } catch (error) { console.warn('[kinetic] 关闭预热操作台失败', error); }
    entry.host.remove();
};

const ensureWarmEditor = (folium) => {
    if (warmEditor) return warmEditor;
    const host = document.createElement('div');
    // 留在视口内、几乎全透明：放到屏幕外（-20000px）时 Chrome 会把 iframe 的 rAF 掐到很低，
    // 引擎的「一键生成」是靠动画帧推进的，一掐就等于卡死。尺寸仍按 1440×900 给，排版量字宽不变。
    host.style.cssText = 'position:fixed;left:0;top:0;width:1440px;height:900px;opacity:0.01;pointer-events:none;z-index:1;overflow:hidden;';
    document.body.appendChild(host);
    const entry = { host, handle: null, ready: false, waiters: [], usedAt: Date.now() };
    warmEditor = entry;
    entry.handle = mountEditorOverlay(folium, host, {
        background: true,
        themeGetter: () => stageBridge?.theme ?? null,
        onReady: () => {
            entry.ready = true;
            entry.usedAt = Date.now();
            entry.waiters.splice(0).forEach((fn) => { try { fn(); } catch { /* 忽略 */ } });
            armWarmIdle();
        },
    });
    return entry;
};

let prewarmTimer = null;

/** 装一份预热引擎；面板刚滑出来时等它停稳一点再装，避免和动画抢主线程。 */
const prewarmOmakase = (folium) => {
    if (warmEditor || omakaseRunning || prewarmTimer !== null) return;
    prewarmTimer = window.setTimeout(() => {
        prewarmTimer = null;
        if (warmEditor || omakaseRunning || editorOverlay) return;
        try { ensureWarmEditor(folium); } catch (error) { console.warn('[kinetic] 预热操作台失败', error); }
    }, 800);
};

/**
 * 后台跑一次「一键生成」：用预热好的那份操作台注一次歌词、点那颗大按钮，
 * 快照照原路落库并广播。全程不弹浮层、不压历史、不暂停舞台。
 *
 * @param {any} folium
 */
const runOmakaseInBackground = (folium, onDone) => {
    if (omakaseRunning) return false;
    if (editorOverlay) {
        // 操作台已经开着：让用户在里面点，别开第二份引擎抢资源。
        try { folium.ui?.toast?.('操作台已打开，在里面点「一键生成」就行', { type: 'info' }); } catch { /* 忽略 */ }
        return false;
    }
    omakaseRunning = true;

    const startedAt = Date.now();
    const entry = ensureWarmEditor(folium);
    entry.usedAt = startedAt;
    window.__kineticOmakase = { startedAt, warm: entry.ready, ms: null, ok: null };

    let settled = false;
    const label = () => { if (!settled) activeChips.forEach((item) => setRunningChip(item, Date.now() - startedAt)); };
    label();
    const tick = window.setInterval(label, 500);

    const finish = (ok) => {
        if (settled) return;
        settled = true;
        window.clearInterval(tick);
        window.clearTimeout(watchdog);
        activeChips.forEach((item) => setIdleChip(item));
        omakaseRunning = false;
        entry.usedAt = Date.now();
        if (warmEditor === entry) armWarmIdle();
        if (window.__kineticOmakase) {
            window.__kineticOmakase.ms = Date.now() - startedAt;
            window.__kineticOmakase.ok = ok;
        }
        // 广播可能没赶上渲染页：从存盘再推一次，保证画面立刻变。
        try { stageBridge?.refresh?.(); } catch (error) { console.warn('[kinetic] 重放工程失败', error); }
        try {
            folium.ui?.toast?.(ok ? '已按当前选项重新生成' : '一键生成没跑完，打开操作台试试', { type: ok ? 'success' : 'error' });
        } catch { /* 没 toast 就静默：按钮本身已经给了反馈 */ }
        try { onDone?.(ok); } catch { /* 面板可能已经关了 */ }
    };

    const watchdog = window.setTimeout(() => finish(false), 25000);

    const whenReady = () => (entry.ready ? Promise.resolve() : new Promise((resolve) => { entry.waiters.push(resolve); }));

    whenReady().then(() => {
        if (settled) return null;
        // 页面里的歌词还跟外面一样就不用重注，直接点；换歌换皮肤才重注并给它一点时间落界面。
        let same = false;
        try {
            same = entry.handle.signature() === entry.handle.injectedSignature();
        } catch { same = false; }
        if (!same) {
            try { entry.handle.inject(); } catch (error) { console.warn('[kinetic] 注入歌词失败', error); }
        }
        return entry.handle.startAuto({ settleMs: same ? 40 : 620 }).then((result) => finish(result.ok !== false));
    }).catch((error) => {
        console.warn('[kinetic] 后台生成失败', error);
        finish(false);
    });
    return true;
};

/**
 * 播放条右侧那枚：注册进宿主的 `folium.registries.progressButtons`（公开注册表），
 * 条展开就挂、收起就摘，配色由宿主递进来。面板里不再往宿主那一排插节点：
 * 那要按文案猜 DOM，宿主一改结构就断，也不在模组的公开能力之内。
 */
const installOmakaseChip = (folium) => {
    const isKinetic = () => {
        try {
            const mode = folium.visualizer.getMode();
            if (mode === KINETIC_MODE_ID) return true;
            if (typeof mode === 'string') return false;
        } catch { /* 忽略 */ }
        // 安卓壳/Lite 版里 getMode() 可能返回 undefined：退回「舞台是否已挂载」判断。
        return Boolean(stageBridge);
    };

    let barEntry = null;
    const barHosts = new Set();
    // 每颗按钮自己的显隐判据：宿主重挂进度条时新 host 一进来就按当前样式定好，
    // 不等 modeChanged（那一下往往比新 host 早）。
    const barVisibility = new Set();
    // 宿主重新挂载这份按钮时，先把上一次挂的那颗清掉：
    // 旧实例留着不摘，点击后会和新实例各显示一颗（一颗空闲、一颗转圈），看着就是“飞出去了”。
    let barCleanup = null;

    const registry = folium.registries && folium.registries.progressButtons;
    if (!registry || typeof registry.register !== 'function') {
        console.warn('[kinetic] 宿主没有 progressButtons 注册表，播放条按钮不挂');
        return () => undefined;
    }
    try {
        barEntry = registry.register({
            id: 'omakase',
            slot: 'progress.trailing',
            order: 390,
            hideWhenCollapsed: true,
            mount(container, ctx) {
                if (typeof barCleanup === 'function') {
                    try { barCleanup(); } catch { /* 旧实例已随宿主卸载 */ }
                    barCleanup = null;
                }
                // 宿主给我们的这层容器脱流、绝对贴到槽右缘：
                // 留在 flex 流里会让槽从一颗按钮宽变成两颗（B 站 MV 也在这），窄胶囊里直接换行，
                // 按钮就掉到下一行、看着偏出胶囊。脱流后槽宽度不变，MV 和时间也不动。
                const hostEl = (container.getRootNode && container.getRootNode().host) || container;
                const parentSlot = hostEl.parentElement;
                if (parentSlot && window.getComputedStyle(parentSlot).position === 'static') {
                    parentSlot.style.position = 'relative';
                }
                // 以槽里那颗 MV 按钮为锚点算坐标，不用 top:50%：
                // 槽被宿主拉高（窄窗口/进度行展开）时，50% 会把按钮顶到图标行下面，转圈就像“跑了”。
                const anchor = parentSlot
                    ? [...parentSlot.children].find((el) => el !== hostEl) || null
                    : null;
                hostEl.style.cssText = 'position:absolute;display:block;width:22px;height:22px;margin:0;pointer-events:auto;';
                const place = () => {
                    if (!parentSlot) return;
                    const slotRect = parentSlot.getBoundingClientRect();
                    // 锚点每次现取：宿主可能把 MV 摘掉再挂回来，拿旧引用会量到 0 尺寸。
                    const anchorNow = [...parentSlot.children]
                        .find((el) => el !== hostEl && el.getBoundingClientRect().width > 0) || null;
                    if (!anchorNow) {
                        hostEl.style.left = `${Math.max(0, slotRect.width - 24)}px`;
                        hostEl.style.top = `${Math.max(0, (slotRect.height - 22) / 2)}px`;
                        return;
                    }
                    const anchorRect = anchorNow.getBoundingClientRect();
                    if (!anchorRect.width || !anchorRect.height) return;
                    hostEl.style.left = `${anchorRect.right - slotRect.left + 1}px`;
                    hostEl.style.top = `${anchorRect.top - slotRect.top + (anchorRect.height - 22) / 2}px`;
                };
                place();
                // 胶囊展开是一段缩放动画：mount 时量到的 rect 还带 transform，
                // 直接写死会按 0.6 倍宽度算，动画结束后就短了一截。跟着动画量几百毫秒。
                let trackUntil = performance.now() + 700;
                const follow = () => {
                    place();
                    if (performance.now() < trackUntil) requestAnimationFrame(follow);
                };
                requestAnimationFrame(follow);
                const onTransitionEnd = () => {
                    trackUntil = performance.now() + 120;
                    requestAnimationFrame(follow);
                };
                const bumpLayout = () => {
                    trackUntil = performance.now() + 700;
                    requestAnimationFrame(follow);
                };
                // 点下去时宿主可能正在展开/收起进度行（槽高度、缩放都在变）：
                // 重新跟一段，转圈始终贴着 MV，不会落到图标行下面。
                if (parentSlot) {
                    parentSlot.addEventListener('transitionrun', bumpLayout);
                    parentSlot.addEventListener('transitionend', onTransitionEnd);
                }
                let resizeObserver = null;
                if (parentSlot && typeof ResizeObserver !== 'undefined') {
                    resizeObserver = new ResizeObserver(place);
                    resizeObserver.observe(parentSlot);
                    if (anchor) resizeObserver.observe(anchor);
                }
                window.addEventListener('resize', place);

                const color = (ctx && typeof ctx.getColors === 'function') ? ctx.getColors().text : '';
                const button = document.createElement('button');
                button.type = 'button';
                button.dataset.kineticSize = '22';
                // 骨相照「播放MV」：透明底、7px 圆角、字色用宿主的 --text-secondary，hover 才浮一层浅灰。
                button.style.cssText = 'display:flex;align-items:center;justify-content:center;'
                    + 'width:22px;height:22px;padding:0;border:0;border-radius:7px;background:transparent;'
                    + `color:${color || 'currentColor'};font:inherit;cursor:pointer;transition:background .15s,opacity .15s;`;
                button.addEventListener('mouseenter', () => { button.style.background = 'rgba(127,127,127,.16)'; });
                button.addEventListener('mouseleave', () => { button.style.background = 'transparent'; });
                button.addEventListener('click', (event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    bumpLayout();
                    runOmakaseInBackground(folium);
                });
                container.appendChild(button);
                setIdleChip(button);
                activeChips.add(button);
                barHosts.add(hostEl);

                // 只在这一份样式（文字PV）下露脸：宿主重挂进度条时也当场按 mode 定，不靠事件赶。
                const applyBarVisibility = () => {
                    hostEl.style.display = isKinetic() ? '' : 'none';
                };
                barVisibility.add(applyBarVisibility);
                applyBarVisibility();

                let offColor = null;
                if (ctx && typeof ctx.onChange === 'function') {
                    offColor = ctx.onChange(() => {
                        const next = (ctx.getColors && ctx.getColors().text) || '';
                        if (next) button.style.color = next;
                    });
                }
                const cleanup = () => {
                    if (typeof offColor === 'function') offColor();
                    if (resizeObserver) resizeObserver.disconnect();
                    if (parentSlot) {
                        parentSlot.removeEventListener('transitionrun', bumpLayout);
                        parentSlot.removeEventListener('transitionend', onTransitionEnd);
                    }
                    window.removeEventListener('resize', place);
                    barVisibility.delete(applyBarVisibility);
                    activeChips.delete(button);
                    barHosts.delete(hostEl);
                    button.remove();
                    if (barCleanup === cleanup) barCleanup = null;
                };
                barCleanup = cleanup;
                return cleanup;
            },
        });
    } catch (error) {
        console.warn('[kinetic] 注册播放条按钮失败', error);
        return () => undefined;
    }

    /** 只有「文字PV」样式下这枚才有意义；切走时把宿主那层藏起来，不摘注册（摘了下次还得重注册）。 */
    const syncBarChip = () => {
        barVisibility.forEach((apply) => { try { apply(); } catch { /* 按钮已随宿主卸载 */ } });
        if (isKinetic()) prewarmOmakase(folium);
    };
    syncBarChip();

    let offMode = null;
    try {
        offMode = folium.events.on('visualizer.modeChanged', syncBarChip);
    } catch (error) {
        console.warn('[kinetic] 监听样式切换失败', error);
    }

    return () => {
        if (typeof offMode === 'function') offMode();
        if (prewarmTimer !== null) {
            window.clearTimeout(prewarmTimer);
            prewarmTimer = null;
        }
        activeChips.clear();
        barHosts.clear();
        if (barEntry && typeof barEntry.unregister === 'function') {
            try { barEntry.unregister(); } catch { /* 宿主收尾时自己也会清 */ }
        }
        destroyWarmEditor();
    };
};
/**
 * 舞台侧挂载。
 *
 * @param {Folium} folium
 * @param {HTMLElement} container
 * @param {import('../folia').FoliumStageContext} ctx
 */
const mountKinetic = async (folium, container, ctx) => {
    console.log('[kinetic] mount start; renderHtml len=' + renderHtml.length + ' base=' + JIZURA_BASE);
    const disposers = [];

    const wrap = document.createElement('div');
    wrap.style.cssText = 'position:absolute;inset:0;overflow:hidden;';
    container.appendChild(wrap);

    // 引擎先读回来，再一次性塞进 srcdoc：沙箱页拿不到外部脚本。
    let engineCode = '';
    try {
        engineCode = await loadEngine();
    } catch (error) {
        console.warn('[kinetic] 引擎读取失败', error);
    }

    const frame = document.createElement('iframe');
    frame.title = '文字PV';
    frame.removeAttribute('allow');
    // 纯渲染页，只给脚本权限：拿不到宿主 origin、读不到宿主存储，交互全走 postMessage。
    frame.setAttribute('sandbox', 'allow-scripts');
    // 页面本体走 srcdoc（协议不放行 .html），引擎内联（沙箱页不能跨源取脚本）。
    frame.srcdoc = engineCode ? withInlineEngine(renderHtml, engineCode) : withBase(renderHtml);
    // 舞台只负责显示：pointer-events 交给下层，否则铺满屏幕的 iframe 会吃掉点击。
    frame.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;border:0;pointer-events:none;';
    wrap.appendChild(frame);

    const songKeys = resolveSongKeys(ctx.song);
    const songKey = songKeys[0] || null;
    const lrc = toLrc(ctx.lines);
    const theme = ctx.getTheme();
    /** 用户在模组设置里自己选的字体文件（授权还原后拿到的字节），渲染页要用它注册字形。 */
    let ownFont = null;
    const fontFamily = resolveFontFamily(folium, theme, ownFont);
    const saved = readKineticProjectMany(songKeys);

    /* ---- 工程：存过的优先（用户在编辑台调过），否则用主题四色与字体 ---- */
    let project = {
        lyrics: lrc,
        sourceLyrics: lrc,
        seed: saved?.seed ?? 20260922,
        colors: saved?.colors ?? {
            bg: theme?.backgroundColor || '#0a0a0a',
            fg: theme?.primaryColor || '#f4f4f5',
            sub: theme?.secondaryColor || '#a1a1aa',
            accent: theme?.accentColor || '#f4f4f5',
            accentOn: true,
        },
        fonts: saved?.fonts ?? (fontFamily ? { display: fontFamily } : undefined),
        wordColors: theme?.wordColors,
    };
    if (saved) {
        // 把存下来的参数铺回来，但不带 plan（plan 单独走 'plan' 消息）。
        const { plan: _plan, ...params } = saved;
        project = { ...project, ...params, lyrics: lrc, sourceLyrics: lrc };
        if (!params.colors) project.colors = saved.colors;
    }

    const viewport = () => ({
        width: Math.round(container.clientWidth || window.innerWidth),
        height: Math.round(container.clientHeight || window.innerHeight),
        // 与内建模式一致：DPR 上限 2，避免 4K@2x 每帧全屏重绘。
        dpr: Math.min(2, window.devicePixelRatio || 1),
    });

    let ready = false;
    let sentSignature = '';
    let sentPlanKey = '';
    /**
     * 这首歌的字体是不是「操作台里自己定的」。
     * 是的话主题字体不抢（用户明确调过）；不是的话跟随主题，改字体重推一次。
     */
    let customFonts = Boolean(saved?.fonts);

    const post = (message) => {
        frame.contentWindow?.postMessage({ target: 'jizura-render', ...message }, '*');
    };

    // 这一份桥给设置面板用：打开操作台时停外层渲染，关掉再恢复；刚选完字体也走它。
    const bridge = {
        songKey,
        lrc,
        theme,
        fontFamily,
        pause: (flag) => post({ type: 'pause', paused: Boolean(flag) }),
        setFont: (font) => { try { syncOwnFont(font, true); } catch (error) { console.warn('[kinetic] 应用字体失败', error); } },
    };
    stageBridge = bridge;

    // Lite 上没有播放条注册表：把「一键生成」放到舞台自己的容器里，省掉一路点进更多设置。
    disposers.push(installStageChip(folium, wrap, ctx));

    /** 推工程：内容签名变了才发（引擎每收到一条就重算一遍完整 plan）。 */
    const sendProject = (force = false) => {
        if (!frame.contentWindow) return;
        const vp = viewport();
        // 字体字节可能有十几 MB，不能把 Uint8Array 整个 JSON.stringify 进签名：
        // 只记族名和长度，画面参数变了才重推。
        const signatureProject = project.fontPayload
            ? { ...project, fontPayload: { family: project.fontPayload.family, size: project.fontPayload.data?.byteLength || 0 } }
            : project;
        const signature = `${JSON.stringify(signatureProject)}|${vp.width}x${vp.height}`;
        if (!force && signature === sentSignature) return;
        sentSignature = signature;
        post({
            type: 'project',
            songKey,
            project,
            viewport: vp,
            time: ctx.lyricTime.get(),
            playing: !ctx.isPaused(),
            // 模组拿不到宿主的「帧率上限」设置，交给引擎贴屏幕刷新率跑。
            frameCap: 'off',
        });
    };

    /**
     * 自己选的歌词字体：把字节送进渲染页。
     *
     * 渲染页收到 project.fontPayload 后 new FontFace 注册，并把引擎所有字位钉到这个字体；
     * 只传族名的话它只能去远处找，手机上必然失败。
     */
    const applyOwnFont = (font) => {
        // 设置面板里选过字体时，这份选择就是最终字体：
        // 不再要求 project.fonts.display 恰好等于它，否则操作台生成的 plan
        // 一旦带上自己的 fonts，就会把用户选的字体悄悄抵掉。
        const family = String(font?.family || '');
        if (!font || !family) {
            project.fontPayload = undefined;
            return false;
        }
        project.fonts = { ...(project.fonts || {}), display: family };
        project.fontPayload = { family, data: font.buffer, weight: font.weight };
        return true;
    };

    /**
     * 换字体：启动还原、设置面板刚选完、主题字体变了都走这里。
     *
     * @param font 自选字体（null = 清除）
     * @param force true = 用户在设置面板里刚点的：即便编辑台里定过字体，也当场压过去
     */
    const syncOwnFont = (font, force = false) => {
        ownFont = font || null;
        if (ownFont) {
            // 用户选过字体就优先用它，操作台存下来的 fonts 不再抢。
            const liveFamily = resolveFontFamily(folium, ctx.getTheme(), ownFont);
            project.fonts = liveFamily ? { ...(project.fonts || {}), display: liveFamily } : undefined;
        } else if (force || !customFonts) {
            const liveFamily = resolveFontFamily(folium, ctx.getTheme(), null);
            project.fonts = liveFamily ? { ...(project.fonts || {}), display: liveFamily } : undefined;
        }
        applyOwnFont(ownFont);
        sendProject(true);
    };

    const refreshFont = () => loadFont(folium).then(syncOwnFont).catch((error) => {
        console.warn('[kinetic] 读取自选字体失败', error);
    });

    const postSeek = (time) => {
        if (!frame.contentWindow) return;
        post({ type: 'seek', time, playing: !ctx.isPaused() });
    };

    /** 存下来的 plan：与当前歌词一致、且与容器比例相符才还原。 */
    const restorePlan = () => {
        if (!ready || !saved?.plan) return;
        if (!sameLyrics(saved.sourceLyrics, lrc)) return;
        const planW = Number(saved.plan.W);
        const planH = Number(saved.plan.H);
        const vp = viewport();
        if (planW > 0 && planH > 0 && vp.width > 0 && vp.height > 0) {
            const drift = Math.abs(planW / planH - vp.width / vp.height) / (vp.width / vp.height);
            if (drift > 0.02) return;
        }
        const key = `${songKey ?? ''}|${JSON.stringify(saved.plan)}`;
        if (sentPlanKey === key) return;
        sentPlanKey = key;
        // 歌曲身份先于 plan 到达；否则渲染页仍持有上一首，会正确拒掉这份新 plan。
        sendProject(true);
        post({ type: 'plan', songKey, sourceLyrics: lrc, plan: saved.plan, time: ctx.lyricTime.get(), playing: !ctx.isPaused() });
    };

    /** 关掉操作台后强制重放最新存盘工程：不依赖广播时序，存了就一定能看到。 */
    bridge.refresh = () => {
        const latest = readKineticProjectMany(songKeys);
        if (!latest) return;
        const { plan, ...params } = latest;
        project = { ...project, ...params, lyrics: lrc, sourceLyrics: lrc };
        sendProject(true);
        if (plan) {
            post({ type: 'plan', songKey, sourceLyrics: lrc, plan, time: ctx.lyricTime.get(), playing: !ctx.isPaused() });
        }
    };

    /* ---- 接收渲染页的握手机 ---- */
    const onMessage = (event) => {
        if (event.source !== frame.contentWindow) return;
        const data = event.data;
        if (!data || data.source !== 'jizura-render') return;
        if (data.type === 'boot' || data.type === 'ready') {
            ready = true;
            sendProject(true);
            restorePlan();
        }
    };
    window.addEventListener('message', onMessage);

    /** iframe 加载完成：先发一次；没回应就每 300ms 重发，8 秒后放弃。 */
    frame.addEventListener('load', () => {
        sendProject(true);
        let tries = 0;
        const timer = window.setInterval(() => {
            tries += 1;
            if (ready || tries > 26) {
                window.clearInterval(timer);
                return;
            }
            sendProject(true);
        }, 300);
        disposers.push(() => window.clearInterval(timer));
    });

    /* ---- 编辑台改完：经 BroadcastChannel 把工程/plan 转给渲染页 ---- */
    let channel = null;
    if (typeof BroadcastChannel !== 'undefined') {
        channel = new BroadcastChannel('kinetic-project');
        channel.onmessage = (event) => {
            const data = event.data;
            if (!data) return;
            // 键可能对不上（舞台的 song 没 id、播放状态的有）：键相等，或歌词正文相同，都算同一首。
            const keyHit = songKeys.includes(String(data.songKey));
            const lyrHit = sameLyrics(
                data.type === 'plan' ? data.sourceLyrics : (data.project && data.project.sourceLyrics),
                lrc,
            );
            if (!keyHit && !lyrHit) return;

            if (data.type === 'plan' && data.plan) {
                post({
                    type: 'plan',
                    songKey,
                    sourceLyrics: lrc,
                    plan: data.plan,
                    time: ctx.lyricTime.get(),
                    playing: !ctx.isPaused(),
                });
                return;
            }
            if (data.type !== 'project' || !data.project) return;
            project = { ...project, ...data.project, lyrics: lrc, sourceLyrics: lrc };
            // 操作台存下来的工程带着自己的字体：从此这首歌的字体归它管，不再跟随主题。
            if (data.project.fonts) customFonts = true;
            sendProject(true);
        };
    }

    /* ---- 播放头：只在跨句与暂停翻转时校准（句内让引擎自己出帧） ---- */
    let lastLine = ctx.getLineIndex();
    let lastPaused = ctx.isPaused();
    const tick = (time) => {
        const index = ctx.getLineIndex();
        if (index !== lastLine) {
            lastLine = index;
            postSeek(time);
        }
        const paused = ctx.isPaused();
        if (paused !== lastPaused) {
            lastPaused = paused;
            postSeek(time);
        }
    };
    ctx.onLyricTime(tick);

    /* ---- 显示设置：showText 只改可见性，不卸载 iframe（重载 2MB 引擎等于一次长卡） ---- */
    const applyDisplay = () => {
        const display = ctx.getDisplay();
        frame.style.visibility = display.showText ? 'visible' : 'hidden';
    };
    applyDisplay();

    /* ---- 尺寸变化：重新推工程（引擎按新 viewport 重排） ---- */
    const resize = () => {
        const vp = viewport();
        if (!frame.contentWindow) return;
        post({ type: 'viewport', viewport: vp });
        sendProject(true);
    };
    ctx.onResize(resize);

    /* ---- 主题字体变了：没存过自定义字体的歌立刻跟随，不用等切歌 ---- */
    const fontSignature = (value) => (value ? [
        value.fontStyle, value.fontFamily, value.fontWeight,
        (value.fontFamilyStack || []).join('|'),
    ].join('~') : '');
    let lastFontSignature = fontSignature(theme);

    const onChange = () => {
        applyDisplay();
        const liveTheme = ctx.getTheme();
        const nextSignature = fontSignature(liveTheme);
        if (nextSignature !== lastFontSignature) {
            lastFontSignature = nextSignature;
            if (!customFonts) {
                const liveFamily = resolveFontFamily(folium, liveTheme, ownFont);
                project.fonts = liveFamily ? { display: liveFamily } : undefined;
                project.fontPayload = undefined;
                sendProject(true);
                refreshFont();
                return;
            }
            // 编辑台里自定义过字体：主题字体不抢，但字节仍要跟着设置面板的选择走。
            refreshFont();
        }
        sendProject();
    };
    ctx.onChange(onChange);

    // 挂载时若已选过字体文件，把字节也送进去（首帧先按默认字画，注册完渲染页会自己重建）。
    if (!customFonts) refreshFont();

    /* ---- 静态预览：只画一帧 ---- */
    if (ctx.staticMode && ctx.staticLineIndex !== null && ctx.staticLineIndex >= 0) {
        const line = ctx.lines[ctx.staticLineIndex];
        if (line) postSeek(line.startTime);
    }

    disposers.push(() => window.removeEventListener('message', onMessage));
    disposers.push(() => { if (channel) channel.close(); });

    return () => {
        disposers.forEach((fn) => { try { fn(); } catch { /* 忽略 */ } });
        if (stageBridge === bridge) stageBridge = null;
        wrap.remove();
    };
};

/** @param {Folium} folium */
export default function activate(folium) {
    // 先把工程库接到 folium.storage：读一次进内存，之后同步读、异步写。
    initProjectMemory(folium).catch((error) => console.warn('[kinetic] 工程库初始化失败', error));
    // 样式设置面板：宿主本来在这里渲染一排设置项，这里换成一个「文字PV 操作台」入口。
    // settingsPanel 只替换渲染，schema 仍要宿主校验，所以留一个不参与交互的字段占位。
    const settingsPanel = (container, panelCtx) => {
        const box = document.createElement('div');
        box.style.cssText = 'display:flex;flex-direction:column;gap:8px;padding:2px 0;';

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.style.cssText = [
            'display:flex',
            'align-items:center',
            'gap:10px',
            'width:100%',
            'padding:10px 12px',
            'border-radius:10px',
            'border:1px solid color-mix(in srgb, currentColor 18%, transparent)',
            'background:color-mix(in srgb, currentColor 7%, transparent)',
            'color:inherit',
            'font:inherit',
            'font-size:13px',
            'cursor:pointer',
            'text-align:left',
            'transition:background .15s ease',
        ].join(';');
        btn.addEventListener('pointerenter', () => {
            btn.style.background = 'color-mix(in srgb, currentColor 14%, transparent)';
        });
        btn.addEventListener('pointerleave', () => {
            btn.style.background = 'color-mix(in srgb, currentColor 7%, transparent)';
        });

        // 图标：三条滑杆（内联 SVG，不依赖宿主图标集，任何版本都在）。
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('viewBox', '0 0 24 24');
        svg.setAttribute('width', '16');
        svg.setAttribute('height', '16');
        svg.setAttribute('fill', 'none');
        svg.setAttribute('stroke', 'currentColor');
        svg.setAttribute('stroke-width', '1.8');
        svg.setAttribute('stroke-linecap', 'round');
        svg.innerHTML = '<line x1="4" y1="6" x2="20" y2="6"/><circle cx="9" cy="6" r="2.2" fill="none"/>'
            + '<line x1="4" y1="12" x2="20" y2="12"/><circle cx="15" cy="12" r="2.2" fill="none"/>'
            + '<line x1="4" y1="18" x2="20" y2="18"/><circle cx="11" cy="18" r="2.2" fill="none"/>';

        const text = document.createElement('div');
        text.style.cssText = 'display:flex;flex-direction:column;gap:2px;';
        const title = document.createElement('span');
        title.textContent = '文字PV 操作台';
        title.style.cssText = 'font-weight:600;line-height:1.4;';
        const hint = document.createElement('span');
        hint.textContent = '进入原版 JIZURA 编辑台：风格、配色、编排、逐句镜头';
        hint.style.cssText = 'font-size:11px;line-height:1.5;opacity:.6;';
        text.appendChild(title);
        text.appendChild(hint);

        btn.appendChild(svg);
        btn.appendChild(text);
        btn.addEventListener('click', () => openEditor(folium, { theme: panelCtx.getTheme?.() }));

        box.appendChild(btn);

        const note = document.createElement('p');
        note.textContent = '改完自动存到这首歌，回到播放页即生效。';
        note.style.cssText = 'margin:0;font-size:11px;line-height:1.6;opacity:.45;';
        box.appendChild(note);

        /* ---- 歌词字体：用户自己选一份文件，授权 id 存进 folium.storage ---- */
        const smallButton = (label) => {
            const button = document.createElement('button');
            button.type = 'button';
            button.textContent = label;
            button.style.cssText = [
                'padding:5px 10px',
                'border-radius:8px',
                'border:1px solid color-mix(in srgb, currentColor 20%, transparent)',
                'background:transparent',
                'color:inherit',
                'font:inherit',
                'font-size:12px',
                'line-height:1.5',
                'cursor:pointer',
            ].join(';');
            return button;
        };

        /* ---- 一键生成：入口放自己的设置面板里，不去宿主那一排插节点 ---- */
        const genRow = document.createElement('div');
        genRow.style.cssText = 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;';
        const genBtn = smallButton('一键生成');
        const genHint = document.createElement('span');
        genHint.textContent = '按上次勾选直接重出一版，不用进操作台';
        genHint.style.cssText = 'font-size:11px;line-height:1.5;opacity:.45;';
        genBtn.addEventListener('click', () => {
            if (omakaseRunning) return;
            // Lite 宿主的 toast 是空桩，至少让这一行自己把进度说出来。
            genBtn.disabled = true;
            genHint.textContent = '正在生成…首次会慢一点';
            const started = runOmakaseInBackground(folium, (ok) => {
                genBtn.disabled = false;
                genHint.textContent = ok
                    ? '已重新生成，画面稍后刷新'
                    : '没生成出来：先确认有歌在播，或进操作台手动点一次';
            });
            if (!started) {
                genBtn.disabled = false;
                genHint.textContent = '操作台开着，去里面点「一键生成」';
            }
        });
        genRow.appendChild(genBtn);
        genRow.appendChild(genHint);
        box.appendChild(genRow);

        const fontBox = document.createElement('div');
        fontBox.style.cssText = 'display:flex;flex-direction:column;gap:6px;padding:8px 0 2px;'
            + 'border-top:1px solid color-mix(in srgb, currentColor 10%, transparent);';

        const fontHead = document.createElement('div');
        fontHead.style.cssText = 'display:flex;align-items:baseline;justify-content:space-between;gap:8px;';
        const fontTitle = document.createElement('span');
        fontTitle.textContent = '歌词字体';
        fontTitle.style.cssText = 'font-weight:600;font-size:13px;line-height:1.4;';
        const fontStatus = document.createElement('span');
        fontStatus.style.cssText = 'font-size:11px;line-height:1.5;opacity:.55;'
            + 'max-width:65%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
        fontHead.appendChild(fontTitle);
        fontHead.appendChild(fontStatus);

        const fontHint = document.createElement('p');
        fontHint.textContent = '选一份本机字体文件（ttf / otf / woff2）。只记文件名与授权，不读其它模组或宿主的存储。';
        fontHint.style.cssText = 'margin:0;font-size:11px;line-height:1.6;opacity:.45;';

        const fontActions = document.createElement('div');
        fontActions.style.cssText = 'display:flex;gap:8px;flex-wrap:wrap;';
        const pickBtn = smallButton('选择字体文件');
        const clearBtn = smallButton('清除');
        fontActions.appendChild(pickBtn);
        fontActions.appendChild(clearBtn);

        let fontBusy = false;
        const fontLabel = (meta) => {
            const name = String(meta?.name || '');
            if (!name) return '未选择 · 跟随主题字体';
            // Lite 宿主复制字体时会改成 UUID 文件名，对人没意义；只报大小。
            if (/^[0-9a-f]{8}-[0-9a-f-]{27,}\.(ttf|otf|woff|woff2)$/i.test(name)) {
                const mb = Number(meta?.size) / 1048576;
                return mb > 0 ? `已选择 · ${mb.toFixed(1)} MB` : '已选择';
            }
            return name;
        };
        const refreshFontStatus = () => {
            readFontMeta(folium).then((meta) => {
                const has = String(meta?.name || '');
                fontStatus.textContent = fontLabel(meta);
                clearBtn.style.display = has ? '' : 'none';
            }).catch(() => {
                fontStatus.textContent = '未选择 · 跟随主题字体';
                clearBtn.style.display = 'none';
            });
        };
        refreshFontStatus();

        pickBtn.addEventListener('click', () => {
            if (fontBusy) return;
            fontBusy = true;
            pickBtn.disabled = true;
            pickFont(folium).then((font) => {
                if (font) {
                    stageBridge?.setFont?.(font);
                    try { folium.ui?.toast?.('歌词字体已换', { type: 'success' }); } catch { /* 老宿主没有 toast */ }
                }
            }).catch((error) => {
                console.warn('[kinetic] 选字体失败', error);
                const reason = error?.message === 'font-unsupported'
                    ? '只认 ttf / otf / woff / woff2，ttc 字体集读不了'
                    : error?.message === 'font-too-large' ? '字体文件超过 24 MB' : '这个字体读不出来';
                try { folium.ui?.toast?.(reason, { type: 'error' }); } catch { /* 忽略 */ }
            }).finally(() => {
                fontBusy = false;
                pickBtn.disabled = false;
                refreshFontStatus();
            });
        });

        clearBtn.addEventListener('click', () => {
            if (fontBusy) return;
            fontBusy = true;
            clearBtn.disabled = true;
            clearFont(folium).then(() => {
                stageBridge?.setFont?.(null);
            }).catch((error) => {
                console.warn('[kinetic] 清除字体失败', error);
            }).finally(() => {
                fontBusy = false;
                clearBtn.disabled = false;
                refreshFontStatus();
            });
        });

        fontBox.appendChild(fontHead);
        fontBox.appendChild(fontHint);
        fontBox.appendChild(fontActions);
        box.appendChild(fontBox);

        // 面板一挂上来：顺手把后台那份预热引擎装上，点「一键生成」时只差一次注入。
        prewarmOmakase(folium);

        container.appendChild(box);
        return () => box.remove();
    };

    folium.registries.visualizers.register({
        id: 'kinetic',
        label: { 'zh-CN': '文字PV', en: 'Text PV' },
        // 与内建模式的位置一致：排在其他内建样式之后。
        order: 55,
        mount: (container, ctx) => mountKinetic(folium, container, ctx),
        settings: [
            {
                key: 'editorHint',
                type: 'text',
                label: { 'zh-CN': '文字PV 操作台', en: 'Text PV console' },
                description: {
                    'zh-CN': '占位字段：操作台入口由 settingsPanel 自己画。',
                    en: 'Placeholder: the console entry is drawn by settingsPanel.',
                },
                defaultValue: '',
            },
        ],
        settingsPanel,
        // 画面完全由 JIZURA 引擎自带（含背景）：让宿主别再挂共享背景层，否则两份 canvas 一起跑。
        hostLayers: { background: false, subtitles: true },
    });

    // 命令面板里的入口：不进导航，但随手能用。
    try {
        folium.registries.commands?.register({
            id: 'editor',
            label: { 'zh-CN': '文字PV 操作台', en: 'Text PV console' },
            run: () => openEditor(folium, null),
        });
    } catch (error) {
        console.warn('[kinetic] 操作台命令注册失败', error);
    }

    // 播放页面板行的小按钮：切到文字PV 就挂上去，点一下后台跑生成。
    return installOmakaseChip(folium);
}



