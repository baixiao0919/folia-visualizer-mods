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

import { readKineticProject, readKineticProjectMany } from './projectMemory.mjs';
import { mountEditorOverlay } from './editorPage.mjs';
import { renderHtml } from './renderPage.mjs';

/** 图片里相对资源的落点：模组自己目录下的 jizura/。 */
const JIZURA_BASE = new URL('./jizura/', import.meta.url).href;

/** srcdoc 没有自己的地址，相对路径只能靠 <base> 指路。 */
const withBase = (html) => {
    const tag = `<base href="${JIZURA_BASE}">`;
    if (/<head[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, (match) => match + tag);
    return tag + html;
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

/** 主题里的族名和库里那份上传字体是不是同一个（族名 / 标签 / 文件名三种写法都认）。 */
const matchesUploaded = (raw, uploaded) => {
    if (!raw || !uploaded) return false;
    const wanted = raw.trim().toLowerCase();
    const label = String(uploaded.label || '').trim().toLowerCase();
    const fileName = String(uploaded.name || '').trim().toLowerCase().replace(/\.[^.]+$/, '');
    return wanted === String(uploaded.family || '').toLowerCase()
        || (Boolean(label) && wanted === label)
        || (Boolean(fileName) && wanted === fileName);
};

/**
 * 主题最终该用哪个字体族名。
 *
 * - 上传字体：主题可能给 FoliaUploadedLyricsFont_xxx，也可能给用户看的字体名；认出来（或
 *   这个族名在宿主里根本不可用）就用库里那份的族名，字节另走 fontPayload；
 * - 衬线：换成渲染页里挂好的 Folia 衬线字体；
 * - 其余：第一个具体族名（安卓的黑体有 Noto Sans CJK 兜底）。
 */
const resolveFontFamily = (folium, theme, uploaded) => {
    if (!theme) return '';
    const raw = String(theme.fontFamily || '').trim();
    if (raw) {
        if (uploaded && (
            raw.toLowerCase().startsWith('foliauploadedlyricsfont')
            || matchesUploaded(raw, uploaded)
        )) {
            return uploaded.family;
        }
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

const FONT_CACHE_KEY = 'lyrics_uploaded_font';
const FONT_DB_HINT = 'KineticPlayerDB';
const FONT_STORE_HINTS = ['api_cache', 'user_cache', 'metadata_cache', 'media_cache', 'session'];

const fontRecordToPayload = (record) => {
    if (!record || !record.family || !(record.blob instanceof Blob)) return Promise.resolve(null);
    return record.blob.arrayBuffer()
        .then((buffer) => ({
            family: String(record.family),
            label: String(record.label || ''),
            name: String(record.name || ''),
            weight: 400,
            buffer,
        }))
        .catch(() => null);
};

/** 在一个库里按缓存键找上传字体；store 名字按常见顺序试，不认识的也试一遍。 */
const readFontFromDb = (name) => new Promise((resolve) => {
    let request;
    try {
        request = indexedDB.open(name);
    } catch {
        resolve(null);
        return;
    }
    request.onerror = () => resolve(null);
    request.onupgradeneeded = () => {
        try { request.transaction?.abort(); } catch { /* 忽略 */ }
        resolve(null);
    };
    request.onsuccess = () => {
        const db = request.result;
        let settled = false;
        const done = (value) => {
            if (settled) return;
            settled = true;
            try { db.close(); } catch { /* 忽略 */ }
            resolve(value);
        };
        const rank = (store) => {
            const index = FONT_STORE_HINTS.indexOf(store);
            return index < 0 ? FONT_STORE_HINTS.length + 1 : index;
        };
        const stores = [...db.objectStoreNames].sort((a, b) => rank(a) - rank(b));
        const step = (index) => {
            if (index >= stores.length) { done(null); return; }
            try {
                const tx = db.transaction(stores[index], 'readonly');
                const get = tx.objectStore(stores[index]).get(FONT_CACHE_KEY);
                get.onerror = () => step(index + 1);
                get.onsuccess = () => {
                    const entry = get.result;
                    const record = entry && (entry.data || entry);
                    if (!record || !record.blob) { step(index + 1); return; }
                    fontRecordToPayload(record).then((payload) => {
                        if (payload) done(payload);
                        else step(index + 1);
                    }).catch(() => step(index + 1));
                };
            } catch {
                step(index + 1);
            }
        };
        step(0);
    };
});

/**
 * 从 Folia 的缓存库读用户上传的字体字节。
 *
 * 渲染页是独立文档，宿主注册的 @font-face 它看不到；只有把字节送过去、由它 new FontFace
 * 注册，手机上的上传字体才可能生效（renderPage 的 project.fontPayload 就是为此留的）。
 */
const readUploadedFont = async () => {
    const names = [FONT_DB_HINT];
    try {
        const listed = await indexedDB.databases?.();
        for (const info of listed || []) {
            if (info?.name && !names.includes(info.name)) names.push(info.name);
        }
    } catch {
        /* 浏览器不给枚举也没关系：只试已知库名 */
    }
    for (const name of names) {
        const found = await readFontFromDb(name);
        if (found) {
            console.log('[kinetic] 读到上传字体', { db: name, family: found.family, label: found.label });
            return found;
        }
    }
    return null;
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

/** 播放页面板行里那枚「一键生成」小按钮的属性标记（同一行可能有多个实例）。 */
const OMAKASE_CHIP_ATTR = 'data-kinetic-omakase-chip';
/** 当前是不是文字PV；用来决定小按钮显不显示。 */
const KINETIC_MODE_ID = 'mod:visualizer-kinetic:kinetic';

/** 与宿主面板同一套观感：28px 方角小图标按钮，底色/字色抄面板变量，hover 跟着亮。 */
const CHIP_CLASS = [
    'st-t-fast', 'st-focus-inside', 'inline-flex', 'h-7', 'shrink-0', 'items-center', 'justify-center',
    'rounded-lg', 'whitespace-nowrap', 'text-xs', 'bg-[var(--st-fill)]', 'text-[color:var(--st-t2)]',
    'transition-[background-color,color,box-shadow,scale,opacity]', 'enabled:active:scale-[0.96]',
    'enabled:hover:text-[color:var(--st-t1)]', 'enabled:hover:bg-[var(--st-fill2)]',
    'disabled:cursor-not-allowed',
].join(' ');

/** 面板变量抄不到时的兜底（与当前面板这套观感一致：7% 底、12% 悬停底、62% 字）。 */
const PANEL_VAR_FALLBACK = {
    '--st-fill': 'color-mix(in srgb, #f6f0f0 7%, transparent)',
    '--st-fill2': 'color-mix(in srgb, #f6f0f0 12%, transparent)',
    '--st-t1': '#f6f0f0',
    '--st-t2': 'color-mix(in srgb, #f6f0f0 62%, transparent)',
};

/** 空闲态：一枚星芒图标（和播放条那排小按钮同尺寸）。 */const CHIP_ICON = `<svg aria-hidden="true" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4.2l1.35 3.85L16.2 9.4l-3.85 1.35L11 14.6l-1.35-3.85L5.8 9.4l3.85-1.35L11 4.2z"/><path d="M17.6 13.6l.85 2.35 2.35.85-2.35.85-.85 2.35-.85-2.35-2.35-.85 2.35-.85.85-2.35z"/></svg>`;
/** 播放条里那枚跟旁边图标按钮同尺寸，图标也放大到 18。 */
const CHIP_ICON_BAR = CHIP_ICON.replace('width="15" height="15"', 'width="18" height="18"');
/** 生成中：一圈转动的弧。 */
const CHIP_SPINNER = `<svg aria-hidden="true" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" style="animation:kinetic-chip-spin 0.9s linear infinite"><path d="M12 4.2a7.8 7.8 0 1 1-5.52 2.28"/></svg>`;

const ensureChipStyles = () => {
    if (document.getElementById('kinetic-chip-style')) return;
    const style = document.createElement('style');
    style.id = 'kinetic-chip-style';
    style.textContent = '@keyframes kinetic-chip-spin{to{transform:rotate(360deg)}}';
    document.head.appendChild(style);
};

let omakaseRunning = false;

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

/** 当前挂着的所有「一键生成」入口（面板里那枚 + 播放条那枚），跑的时候一起转圈。 */
const activeChips = new Set();

const setIdleChip = (chip) => {
    chip.disabled = false;
    if (chip.dataset.kineticLabel === '1') {
        // 面板里那枚是带字的长胶囊（和内置样式的快捷参数同一排同一套形），不是方图标。
        chip.innerHTML = CHIP_ICON + '<span>一键生成</span>';
        chip.style.width = 'auto';
        chip.style.padding = '0 9px';
        chip.style.gap = '5px';
    } else {
        chip.innerHTML = Number(chip.dataset.kineticSize) >= 30 ? CHIP_ICON_BAR : CHIP_ICON;
        chip.style.width = `${chip.dataset.kineticSize || 28}px`;
        chip.style.padding = '0';
        chip.style.gap = '0';
    }
    chip.setAttribute('aria-label', '一键生成');
    chip.title = '按当前勾选项直接重新生成这版排版';
};

const setRunningChip = (chip, elapsedMs) => {
    chip.disabled = true;
    if (chip.dataset.kineticLabel === '1') {
        chip.innerHTML = CHIP_SPINNER + '<span>生成中</span>';
        chip.style.width = 'auto';
        chip.style.padding = '0 9px';
        chip.style.gap = '5px';
    } else {
        chip.innerHTML = CHIP_SPINNER;
        chip.style.width = `${chip.dataset.kineticSize || 28}px`;
        chip.style.padding = '0';
    }
    chip.title = `正在按当前勾选项生成 ${(elapsedMs / 1000).toFixed(1)}s，完成后自动回到播放页`;
};

/**
 * 后台跑一次「一键生成」：用预热好的那份操作台注一次歌词、点那颗大按钮，
 * 快照照原路落库并广播。全程不弹浮层、不压历史、不暂停舞台。
 *
 * @param {any} folium
 * @param {HTMLElement | null} chip 触发它的那枚小按钮（跑的时候显示转圈和秒数）
 */
const runOmakaseInBackground = (folium) => {
    if (omakaseRunning) return;
    if (editorOverlay) {
        // 操作台已经开着：让用户在里面点，别开第二份引擎抢资源。
        try { folium.ui?.toast?.('操作台已打开，在里面点「一键生成」就行', { type: 'info' }); } catch { /* 忽略 */ }
        return;
    }
    omakaseRunning = true;

    const startedAt = Date.now();
    const entry = ensureWarmEditor(folium);
    entry.usedAt = startedAt;
    window.__kineticOmakase = { startedAt, warm: entry.ready, ms: null, ok: null };

    let settled = false;
    const label = () => { if (!settled) activeChips.forEach((item) => setRunningChip(item, Date.now() - startedAt)); };
    label();
    const tick = window.setInterval(label, 100);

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
        } catch { /* 没有 toast 权限就静默：按钮本身已经给了反馈 */ }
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
};

/**
 * 在播放页面板「歌词样式 / 文字PV」这一行里，真嵌一枚快捷胶囊（跟内置那颗同排）。
 *
 * 位置来源是「行内文案」而不是 getMode()（安卓 Lite 壳里 getMode() 读不到）；插入点是宿主
 * 那一排的容器：桌面插在「标准」前，手机插在「拆词」前。宿主是 React 画的，重绘会把节点
 * 带走，所以每帧检查父节点、丢了就补插回去。
 *
 * @param {any} folium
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

    const chip = document.createElement('button');
    ensureChipStyles();
    chip.type = 'button';
    chip.setAttribute(OMAKASE_CHIP_ATTR, '1');
    chip.className = CHIP_CLASS;
    // 带字长胶囊，嵌进面板那一排；28px 是旧方形版的高度，这里按 26 走。
    chip.style.cssText = 'position:absolute;display:none;z-index:2147482000;height:26px;';
    chip.dataset.kineticLabel = '1';
    chip.dataset.kineticSize = '26';
    setIdleChip(chip);
    chip.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        runOmakaseInBackground(folium);
    });
    document.body.appendChild(chip);
    activeChips.add(chip);

    /* ---- 底部播放条右侧：跟「播放MV」一样，走宿主的 progressButtons 注册表 ---- */

    /**
     * 面板那一行：整行、名称区、右边的「标准」。
     *
     * 桌面端名称是一颗 `aria-haspopup` 按钮，手机（安卓壳/窄面板）上同一行换成了标题文字 +
     * 「标准」，ARIA 结构全变，按 aria-label 找会直接找不到（这就是手机上不显示的原因）。
     * 所以改成按**文案**找：先找「歌词样式」这行标题，再往上找到同时含「标准」的那个容器。
     */
    const findRow = () => {
        const visible = (el) => Boolean(el) && el.offsetParent !== null;
        const textOf = (el) => (el.textContent || '').replace(/\s+/g, ' ').trim();

        const captions = [...document.querySelectorAll('span,div,p,label')]
            .filter((el) => el.children.length === 0 && visible(el))
            .filter((el) => /^(歌词样式|动画模式|Lyric style)$/i.test(textOf(el)));
        const caption = captions[0] || null;

        const standard = [...document.querySelectorAll('button,div,span')]
            .filter((el) => el.children.length === 0 && visible(el))
            .find((el) => textOf(el) === '标准') || null;

        let row = null;
        if (caption) {
            let el = caption.parentElement;
            for (let depth = 0; depth < 6 && el; depth += 1) {
                if (standard && el.contains(standard)) { row = el; break; }
                el = el.parentElement;
            }
            if (!row) row = caption.parentElement?.parentElement || caption.parentElement;
        } else if (standard) {
            row = standard.parentElement?.parentElement || standard.parentElement;
        }
        if (!row) return null;

        // 手机（Lite 壳）上这一行不是「名称 + 标准」，而是卡片 + 一串快捷参数胶囊（例如「拆词」）。
        // 找这排里最靠右的那颗宿主胶囊，我方按钮贴在它左边，位置就跟内置胶囊同一排。
        const hostChips = [...document.querySelectorAll('button,div,span,a')]
            .filter((el) => visible(el))
            .filter((el) => /^(拆词|分词|逐词|单字|逐字)$/.test(textOf(el)))
            .filter((el) => {
                const r = el.getBoundingClientRect();
                return r.width > 30 && r.width < 220 && r.height > 16 && r.height < 64;
            })
            .sort((a, b) => {
                const ra = a.getBoundingClientRect();
                const rb = b.getBoundingClientRect();
                return ra.width * ra.height - rb.width * rb.height;
            });
        const captionRect = caption ? caption.getBoundingClientRect() : null;
        const nearby = hostChips
            .map((el) => ({ el, rect: el.getBoundingClientRect() }))
            .filter(({ rect }) => !captionRect || Math.abs(rect.top - captionRect.bottom) < 160)
            .sort((a, b) => b.rect.right - a.rect.right);
        const hostChip = nearby.length ? nearby[0].el : null;

        const nameButton = (caption && caption.closest('button')) || caption || row;
        return {
            row,
            nameButton,
            standard: standard && row.contains(standard) ? standard : null,
            hostChip,
        };
    };

    let targets = null;
    let lastQueryAt = 0;
    let lastKey = '';
    let visible = false;
    let prewarmTimer = null;
    let hideTimer = null;

    /**
     * 桌面端：名称区是 flex-1，它的悬停底色一直铺到「标准」左边，chip 浮在里面像还圈在一个框里。
     * 给它右边留一枚 chip 的宽度 + 8px，chip 就真正独立出来了；挪走/换样式时必须还回去。
     * （手机端 Chip 直接嵌进行里，不靠这个占位。）
     */
    let gapNode = null;
    const reserveGap = (node, gap) => {
        if (gapNode && gapNode !== node) releaseGap();
        gapNode = node;
        const value = `${gap}px`;
        if (node.style.marginRight === value) return;
        node.style.marginRight = value;
    };
    const releaseGap = () => {
        if (!gapNode) return;
        gapNode.style.marginRight = '';
        gapNode = null;
    };

    /**
     * 面板那套 --st-* 变量定义在面板子树里，挂在 body 上的按钮看不到；抄到按钮自己身上。
     */
    const copyPanelVars = (found) => {
        const panelStyle = window.getComputedStyle(found.row);
        ['--st-fill', '--st-fill2', '--st-t1', '--st-t2', '--st-t3', '--st-line'].forEach((name) => {
            const value = panelStyle.getPropertyValue(name).trim();
            if (value) chip.style.setProperty(name, value);
        });
        // 面板换了套实现、变量抄不到时，用面板同一套观感的兜底值补上（同样是变量，不写死行内底色）。
        Object.entries(PANEL_VAR_FALLBACK).forEach(([name, value]) => {
            if (!chip.style.getPropertyValue(name).trim()) chip.style.setProperty(name, value);
        });
        // 行内 background/color 一律不写：行内会盖掉 CHIP_CLASS 里的 :hover（移上去不亮）；
        // 而且刷新时若指针正停在「标准」上，会把它的悬停亮色抄成常态，挪开也不落回去（两颗一起亮）。
        chip.style.background = '';
        chip.style.color = '';
    };

    const refreshTargets = () => {
        targets = findRow();
        if (targets) {
            try { copyPanelVars(targets); } catch { /* 面板换实现也不让按钮消失 */ }
        }
        return targets;
    };

    const schedulePrewarm = () => {
        if (warmEditor || omakaseRunning || prewarmTimer !== null) return;
        // 面板刚滑出来时别立刻拉引擎，等它停稳一点再装，避免和动画抢主线程。
        prewarmTimer = window.setTimeout(() => {
            prewarmTimer = null;
            if ((!visible && !barVisible) || warmEditor || omakaseRunning || editorOverlay) return;
            try { ensureWarmEditor(folium); } catch (error) { console.warn('[kinetic] 预热操作台失败', error); }
        }, 800);
    };

    const show = () => {
        if (hideTimer !== null) {
            window.clearTimeout(hideTimer);
            hideTimer = null;
        }
        if (visible) return;
        visible = true;
        lastKey = '';
        chip.style.visibility = 'hidden';
        chip.style.display = 'inline-flex';
        schedulePrewarm();
    };

    const hide = () => {
        if (prewarmTimer !== null) {
            window.clearTimeout(prewarmTimer);
            prewarmTimer = null;
        }
        if (!visible) return;
        visible = false;
        settled = false;
        chip.style.display = 'none';
        // 手机上 chip 是嵌在宿主行里的：收起来时挪回 body，别在 React 那一排里留个隐形节点。
        if (chip.parentElement && chip.parentElement !== document.body) document.body.appendChild(chip);
        releaseGap();
        // 收起面板一秒内常常又会打开：等 4 秒再拆预热引擎，避免来回开关反复装页面。
        if (hideTimer === null) {
            hideTimer = window.setTimeout(() => {
                hideTimer = null;
                if (!visible && !barVisible) destroyWarmEditor();
            }, 4000);
        }
    };

    /** 每帧跟着面板走：之前 100ms 轮询在面板滑动时会让按钮 visibly 拖在后面。 */
    let rafId = 0;

    /* ---- 播放条那枚：注册进宿主，跟着条一起长出来 ---- */
    let barEntry = null;
    const barHosts = new Set();
    let barVisible = false;

    /**
     * 「播放MV」不是自己往页面里塞节点：它把按钮注册到 `folium.registries.progressButtons`，
     * 宿主按 order 在 `progress.trailing` 槽里排好，条展开就挂、收起就摘（hideWhenCollapsed），
     * 配色也由宿主把 `getColors().text` 递进来——所以它天生就在条上，没有「后贴上去」那一下。
     *
     * 我们照同一套走：注册一个 order 390 的按钮（MV 是 380，排在它右边）。
     * 唯一跟宿主默认排布不同的地方：宿主把兄弟节点摆进 flex 流，那会让槽从 26 涨到 56、
     * MV 和时间一起左移。所以我们把宿主给我们的那层容器脱流，绝对定位到槽右缘——
     * 槽的宽度不变，MV 与右侧时间一颗像素都不动。
     */
    const registerBarChip = () => {
        const registry = folium.registries && folium.registries.progressButtons;
        if (!registry || typeof registry.register !== 'function') {
            console.warn('[kinetic] 宿主没有 progressButtons 注册表，播放条按钮不挂');
            return null;
        }
        try {
            return registry.register({
                id: 'omakase',
                slot: 'progress.trailing',
                order: 390,
                hideWhenCollapsed: true,
                mount(container, ctx) {
                    const hostEl = (container.getRootNode && container.getRootNode().host) || container;
                    const parentSlot = hostEl.parentElement;
                    if (parentSlot && window.getComputedStyle(parentSlot).position === 'static') {
                        parentSlot.style.position = 'relative';
                    }
                    hostEl.style.cssText = 'position:absolute;left:calc(100% + 1px);top:50%;transform:translateY(-50%);'
                        + 'display:block;width:22px;height:22px;margin:0;pointer-events:auto;';

                    const color = (ctx && typeof ctx.getColors === 'function') ? ctx.getColors().text : '';
                    const button = document.createElement('button');
                    button.type = 'button';
                    button.setAttribute(OMAKASE_CHIP_ATTR, '1');
                    button.dataset.kineticSize = '22';
                    button.dataset.kineticBar = '1';
                    button.title = '一键生成文字PV';
                    // 骨相照「播放MV」：透明底、7px 圆角、字色用宿主的 --text-secondary，hover 才浮一层浅灰。
                    button.style.cssText = 'display:flex;align-items:center;justify-content:center;'
                        + 'width:22px;height:22px;padding:0;border:0;border-radius:7px;background:transparent;'
                        + `color:${color || 'currentColor'};font:inherit;cursor:pointer;transition:background .15s,opacity .15s;`;
                    button.addEventListener('mouseenter', () => { button.style.background = 'rgba(127,127,127,.16)'; });
                    button.addEventListener('mouseleave', () => { button.style.background = 'transparent'; });
                    button.addEventListener('click', (event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        runOmakaseInBackground(folium);
                    });
                    container.appendChild(button);
                    setIdleChip(button);
                    activeChips.add(button);
                    barHosts.add(hostEl);
                    barVisible = true;
                    schedulePrewarm();

                    // 换歌/换主题时宿主会通知，颜色跟着重刷（跟 MV 同一个来源）。
                    let offColor = null;
                    if (ctx && typeof ctx.onChange === 'function') {
                        offColor = ctx.onChange(() => {
                            const next = (ctx.getColors && ctx.getColors().text) || '';
                            if (next) button.style.color = next;
                        });
                    }
                    return () => {
                        if (typeof offColor === 'function') offColor();
                        activeChips.delete(button);
                        barHosts.delete(hostEl);
                        button.remove();
                    };
                },
            });
        } catch (error) {
            console.warn('[kinetic] 注册播放条按钮失败', error);
            return null;
        }
    };

    /** 只有「文字PV」样式下这枚按钮才有意义；切走时把宿主那层藏起来，不摘注册（摘了下次还得重注册）。 */
    const syncBarChip = () => {
        const kinetic = isKinetic();
        barHosts.forEach((host) => {
            const want = kinetic ? '' : 'none';
            if (host.style.display !== want) host.style.display = want;
        });
        if (barHosts.size === 0) barVisible = false;
    };

    const minOpacity = (node) => {
        let el = node;
        let op = 1;
        while (el && el !== document.body) {
            const value = Number(window.getComputedStyle(el).opacity);
            if (value < op) op = value;
            el = el.parentElement;
        }
        return op;
    };

    /**
     * 面板收起后 React 未必立刻卸载这一行：有时只是把整块透明度拉到 0 或平移到屏幕外。
     * 但面板也是「淡入」打开的——淡入途中透明度一路低于阈值，用同一个门槛会把刚摆好的按钮收回去，
     * 于是就出现了「先闪一下、等面板停稳再出现」的观感。所以分两档：还没停稳时只看「几乎全透明」，
     * 停稳过（透明度到过 0.9）之后才按 0.55 判淡出。
     */
    let settled = false;
    const stillOnScreen = (node, floor) => {
        if (!node || !node.isConnected) return false;
        let el = node;
        while (el && el !== document.body) {
            const style = window.getComputedStyle(el);
            if (style.display === 'none' || style.visibility === 'hidden') return false;
            if (Number(style.opacity) < floor) return false;
            el = el.parentElement;
        }
        const rect = node.getBoundingClientRect();
        if (rect.width < 6 || rect.height < 6) return false;
        if (rect.right < 4 || rect.bottom < 4 || rect.left > window.innerWidth - 4 || rect.top > window.innerHeight - 4) return false;
        return true;
    };

    /**
     * 几何上还在屏里，但已经被别的层盖住（手机上点开样式下拉，那一排胶囊就压在列表底下）。
     * 这种时候也要把按钮收走，否则它会浮在展开的列表上。
     */
    const covered = (node) => {
        try {
            const rect = node.getBoundingClientRect();
            const stack = document.elementsFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
            const top = stack.find((el) => el !== node && el !== chip);
            if (!top) return false;
            return !(top === node || top.contains(node) || node.contains(top));
        } catch {
            return false;
        }
    };

    /** 面板里那枚在两种形态间切：手机是带字胶囊（跟「拆词」同形），桌面是 28px 方图标。 */
    let chipShape = 'text';
    const applyShape = (shape) => {
        if (chipShape === shape) return;
        chipShape = shape;
        if (shape === 'icon') {
            chip.dataset.kineticLabel = '0';
            chip.dataset.kineticSize = '28';
            chip.style.height = '28px';
        } else {
            chip.dataset.kineticLabel = '1';
            chip.dataset.kineticSize = '26';
            chip.style.height = '26px';
        }
        lastKey = '';
        // 生成中转圈时别重画，等这轮结束再换形。
        if (!omakaseRunning) setIdleChip(chip);
    };

    /**
     * 手机端：把 chip 真塞进那排快捷胶囊里（宿主「拆词」左边），高度/圆角/字号跟「拆词」对齐。
     * 宿主是 React 画的，重绘可能把它带走，所以每次刷新都检查一遍父节点、丢了就补插回去。
     */
    const embedPhone = (found) => {
        const hostChip = found.hostChip;
        if (!hostChip) return false;
        const slot = hostChip.parentElement;
        if (!slot) return false;
        applyShape('text');
        if (chip.parentElement !== slot || chip.nextElementSibling !== hostChip) {
            slot.insertBefore(chip, hostChip);
        }
        releaseGap();
        const hostRect = hostChip.getBoundingClientRect();
        const hostStyle = window.getComputedStyle(hostChip);
        // 跟旁边那颗同高、同圆角、同字号；间距照那排自己的 gap 走。
        if (hostRect.height >= 18) chip.style.height = `${Math.round(hostRect.height)}px`;
        if (hostStyle.borderRadius) chip.style.borderRadius = hostStyle.borderRadius;
        const fontSize = Number.parseFloat(hostStyle.fontSize);
        if (fontSize >= 9 && fontSize <= 18) chip.style.fontSize = `${fontSize}px`;
        const rowGap = Number.parseFloat(window.getComputedStyle(slot).columnGap || '') || 0;
        chip.style.position = 'static';
        chip.style.left = '';
        chip.style.top = '';
        chip.style.marginLeft = '0';
        chip.style.marginRight = rowGap > 0 ? `${Math.round(rowGap)}px` : '8px';
        chip.style.visibility = 'visible';
        return true;
    };

    /**
     * 桌面端：同样是真嵌进去——28px 小图标直接插在「标准」前面，成为那一排 flex 里的一个成员，
     * 不再按坐标浮在行上面（那看起来就是贴图）。
     */
    const embedDesktop = (found) => {
        const anchor = found.standard;
        if (!anchor) return false;
        applyShape('icon');
        const buttonish = (el) => Boolean(el) && (el.tagName === 'BUTTON' || el.getAttribute('role') === 'button');
        let slot = anchor.parentElement;
        // 「标准」若长在名称按钮里面，就别把按钮塞进按钮，退回整行。
        if (buttonish(slot)) slot = found.row || slot.parentElement;
        if (!slot) return false;
        if (chip.parentElement !== slot || (slot.contains(anchor) && chip.nextElementSibling !== anchor)) {
            slot.insertBefore(chip, slot.contains(anchor) ? anchor : null);
        }
        releaseGap();
        const rowGap = Number.parseFloat(window.getComputedStyle(slot).columnGap || '') || 0;
        chip.style.position = 'static';
        chip.style.left = '';
        chip.style.top = '';
        chip.style.height = '28px';
        chip.style.borderRadius = '';
        chip.style.fontSize = '';
        chip.style.marginLeft = '0';
        chip.style.marginRight = rowGap > 0 ? `${Math.round(rowGap)}px` : '8px';
        chip.style.visibility = 'visible';
        return true;
    };



    /** 手机上读不到 getMode()，就看这一行当前显示的名字是不是「文字PV」。 */
    const rowLabelOurs = (found) => {
        const leaves = [...found.row.querySelectorAll('span,div,p,button,label,a')]
            .filter((el) => el.children.length === 0);
        return leaves.some((el) => /^文字\s?PV$/i.test((el.textContent || '').replace(/\s+/g, ' ').trim()));
    };

    const styleOurs = (found) => {
        try {
            const mode = folium.visualizer.getMode();
            if (typeof mode === 'string') return mode === KINETIC_MODE_ID;
        } catch { /* 忽略 */ }
        return rowLabelOurs(found);
    };

    const frameStep = () => {
        rafId = window.requestAnimationFrame(frameStep);
        const now = performance.now();
        try { syncBarChip(); } catch (error) { console.warn('[kinetic] 播放条按钮同步失败', error); }
        if (!visible) {
            // 面板没开时兜底低频瞄一眼（真正的即时性由下面的 MutationObserver 负责）。
            if (now - lastQueryAt < 80) return;
            lastQueryAt = now;
            try { place(); } catch (error) { console.warn('[kinetic] 一键生成按钮定位失败', error); }
            return;
        }
        if (!targets || now - lastQueryAt > 300) {
            lastQueryAt = now;
            refreshTargets();
        }
        const found = targets;
        const floor = settled ? 0.55 : 0;
        if (!found || !stillOnScreen(found.row, floor)) {
            settled = false;
            hide();
            return;
        }
        if (!styleOurs(found)) {
            settled = false;
            hide();
            return;
        }
        // 手机（有宿主胶囊）和桌面（有「标准」）都真嵌进那一排，只是外形不同：手机带字、桌面 28px 图标。
        if (found.hostChip) {
            if (!stillOnScreen(found.hostChip, 0.05) || covered(found.hostChip)) {
                settled = false;
                hide();
                return;
            }
            if (!settled && minOpacity(found.row) >= 0.9) settled = true;
            show();
            if (!embedPhone(found)) {
                settled = false;
                hide();
            }
            return;
        }
        if (!found.standard) {
            settled = false;
            hide();
            return;
        }
        if (!settled && minOpacity(found.row) >= 0.9) settled = true;
        show();
        if (!embedDesktop(found)) {
            settled = false;
            hide();
        }
    };

    rafId = window.requestAnimationFrame(frameStep);

    // 先注册进宿主：条一展开，宿主自己就把按钮渲染出来，跟「播放MV」同一时刻。
    barEntry = registerBarChip();

    const place = () => {
        const found = refreshTargets();
        if (!found) {
            hide();
            return;
        }
        if (!styleOurs(found)) {
            hide();
            return;
        }
        if (found.hostChip) {
            if (!stillOnScreen(found.hostChip, 0.05) || covered(found.hostChip)) {
                hide();
                return;
            }
            show();
            // 面板行一出现就当场挂进去、当场可见，不再等下一帧。
            if (!embedPhone(found)) hide();
            return;
        }
        if (!found.standard) {
            hide();
            return;
        }
        show();
        if (!embedDesktop(found)) hide();
    };

    const schedule = () => { try { place(); } catch (error) { console.warn('[kinetic] 一键生成按钮定位失败', error); } };
    schedule();
    // 面板是点开才挂进 DOM 的：盯着 body 的新增节点，行一插进来就在同一拍把按钮摆上去，
    // 不再靠定时器去「之后」发现它。
    let mutQueued = false;
    const observer = new MutationObserver(() => {
        if (visible || mutQueued) return;
        mutQueued = true;
        window.requestAnimationFrame(() => {
            mutQueued = false;
            if (visible) return;
            schedule();
        });
    });
    try { observer.observe(document.body, { childList: true, subtree: true }); } catch (error) { console.warn('[kinetic] 监听面板挂载失败', error); }
    try {
        folium.events.on('visualizer.modeChanged', schedule);
    } catch (error) {
        console.warn('[kinetic] 监听样式切换失败', error);
    }
    window.addEventListener('resize', schedule);

    return () => {
        window.cancelAnimationFrame(rafId);
        try { observer.disconnect(); } catch { /* 已断开 */ }
        if (prewarmTimer !== null) window.clearTimeout(prewarmTimer);
        if (hideTimer !== null) window.clearTimeout(hideTimer);
        window.removeEventListener('resize', schedule);
        activeChips.delete(chip);
        chip.remove();
        if (barEntry && typeof barEntry.unregister === 'function') {
            try { barEntry.unregister(); } catch { /* 宿主收尾时自己也会清 */ }
        }
        barHosts.clear();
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
const mountKinetic = (folium, container, ctx) => {
    console.log('[kinetic] mount start; renderHtml len=' + renderHtml.length + ' base=' + JIZURA_BASE);
    const disposers = [];

    const wrap = document.createElement('div');
    wrap.style.cssText = 'position:absolute;inset:0;overflow:hidden;';
    container.appendChild(wrap);

    const frame = document.createElement('iframe');
    frame.title = '文字PV';
    frame.removeAttribute('allow');
    // 页面本体走 srcdoc（协议不放行 .html），<base> 负责让 ./jizura.engine.js 找得到。
    frame.srcdoc = withBase(renderHtml);
    // 舞台只负责显示：pointer-events 交给下层，否则铺满屏幕的 iframe 会吃掉点击。
    frame.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;border:0;pointer-events:none;';
    wrap.appendChild(frame);

    const songKeys = resolveSongKeys(ctx.song);
    const songKey = songKeys[0] || null;
    const lrc = toLrc(ctx.lines);
    const theme = ctx.getTheme();
    /** 用户上传的字体（IndexedDB 里读到的那份），渲染页要用它的字节注册字形。 */
    let uploadedFont = null;
    const fontFamily = resolveFontFamily(folium, theme, uploadedFont);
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

    // 这一份桥给设置面板用：打开操作台时停外层渲染，关掉再恢复。
    const bridge = {
        songKey,
        lrc,
        theme,
        fontFamily,
        pause: (flag) => post({ type: 'pause', paused: Boolean(flag) }),
    };
    stageBridge = bridge;

    /** 推工程：内容签名变了才发（引擎每收到一条就重算一遍完整 plan）。 */
    const sendProject = (force = false) => {
        if (!frame.contentWindow) return;
        const vp = viewport();
        const signature = `${JSON.stringify(project)}|${vp.width}x${vp.height}`;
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
     * 上传字体：把字节送进渲染页。
     *
     * 渲染页收到 project.fontPayload 后 new FontFace 注册，并把引擎所有字位钉到这个字体；
     * 只传族名的话它只能去 Google Fonts 找，手机上必然失败。
     */
    const applyUploadedFont = (font) => {
        if (!font) return false;
        const raw = String(ctx.getTheme()?.fontFamily || '').trim();
        // 主题选的就是这个上传字体（三种写法都认），或者这个族名在宿主里根本不存在。
        const picked = Boolean(raw) && (
            raw.toLowerCase().startsWith('foliauploadedlyricsfont')
            || matchesUploaded(raw, font)
            || !familyAvailableHere(raw)
        );
        if (!customFonts && picked) {
            project.fonts = { ...(project.fonts || {}), display: font.family };
        }
        const display = String(project.fonts?.display || '');
        if (display && (display === font.family || matchesUploaded(display, font))) {
            project.fontPayload = { family: display, data: font.buffer, weight: font.weight };
            return true;
        }
        project.fontPayload = undefined;
        return false;
    };

    /** 重新读库再套用（字体刚上传时，之前读到的还是空的）。 */
    const refreshUploadedFont = () => readUploadedFont().then((font) => {
        if (!font) {
            if (project.fontPayload) {
                project.fontPayload = undefined;
                sendProject(true);
            }
            return;
        }
        uploadedFont = font;
        if (applyUploadedFont(font)) sendProject(true);
    }).catch((error) => {
        console.warn('[kinetic] 读取上传字体失败', error);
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
                const liveFamily = resolveFontFamily(folium, liveTheme, uploadedFont);
                project.fonts = liveFamily ? { display: liveFamily } : undefined;
                project.fontPayload = undefined;
                sendProject(true);
                refreshUploadedFont();
                return;
            }
            // 编辑台里自定义过字体：也可能刚换成上传字体，同样要补字节。
            refreshUploadedFont();
        }
        sendProject();
    };
    ctx.onChange(onChange);

    // 挂载时若是上传字体，把字节也送进去（首帧先按默认字画，注册完渲染页会自己重建）。
    if (!customFonts) refreshUploadedFont();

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
