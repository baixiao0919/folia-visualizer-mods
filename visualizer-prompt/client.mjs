// mods/visualizer-prompt/client.mjs
// 提示词：一句一个小窗，逐词打字并划下划线，镜头跟着唱到的位置推近、横移。
//
// 这个样式在 Folia 里原本是内建模式（src/components/visualizer/prompt），视觉与排版
// 全部留在原实现里，模组只做两件事：
//   1. 建一个 iframe 装舞台页（页面由 rolldown 把 Pixi 运行时打成单文件 stage/stage.js）；
//   2. 把歌词、主题、种子与播放时间推给它，播放中每秒十次足够 —— 页面自己按时钟外推。
//
// 坑：folia-mod:// 只放行 .js / .mjs，iframe.src 直接指 index.html 会 403。
// 所以页面本体由 promptPage.mjs 带进来塞 srcdoc，<base> 负责让 ./stage.js 找得到。

import { stageHtml } from './promptPage.mjs';

/** 页内相对资源的落点：模组自己目录下的 stage/。 */
const STAGE_BASE = new URL('./stage/', import.meta.url).href;
const STAGE_SOURCE = 'folia-prompt';
const STAGE_READY = 'jizura-prompt-stage';

/**
 * 舞台里能真正用上的衬线字体。
 *
 * Folia 自己的主体用的是 'Folia Noto Serif SC'（index.css 里挂在 CDN 上的 woff2），
 * 但那是宿主文档的 @font-face，iframe 看不到；手机系统又基本没有思源宋体/宋体，
 * 于是「改成宋体」在手机上看不出变化。这里把同一份字体在舞台页里再挂一次。
 */
const FOLIA_SERIF_FAMILY = 'Folia Noto Serif SC';
const SERIF_CDN = 'https://cdn.jsdmirror.cn/npm/@fontsource/noto-serif-sc@5.2.9/files/noto-serif-sc-chinese-simplified-';
const FONT_CSS = `<style>
@font-face{font-family:'${FOLIA_SERIF_FAMILY}';font-style:normal;font-weight:400;font-display:swap;src:url('${SERIF_CDN}400-normal.woff2') format('woff2');}
@font-face{font-family:'${FOLIA_SERIF_FAMILY}';font-style:normal;font-weight:500;font-display:swap;src:url('${SERIF_CDN}500-normal.woff2') format('woff2');}
@font-face{font-family:'${FOLIA_SERIF_FAMILY}';font-style:normal;font-weight:700;font-display:swap;src:url('${SERIF_CDN}500-normal.woff2') format('woff2');}
</style>`;

/** srcdoc 没有自己的地址，相对路径只能靠 <base> 指路。 */
const withBase = (html) => {
    const tag = `<base href="${STAGE_BASE}">${FONT_CSS}`;
    if (/<head[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, (match) => match + tag);
    return tag + html;
};

/** 通用族名注册不进 Pixi，得跳过。 */
const GENERIC_FONTS = new Set([
    'serif', 'sans-serif', 'monospace', 'cursive', 'fantasy', 'system-ui',
    'ui-serif', 'ui-sans-serif', 'ui-monospace', 'ui-rounded', 'emoji', 'math', 'fangsong',
    'inherit', 'initial', 'unset', 'revert',
]);

/** 认得出「这些名字在手机上一定不存在」，统一落到舞台里挂好的衬线字体。 */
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
 * 这一份主题最终该用哪个字体族名。
 *
 * - 上传字体：主题可能给 FoliaUploadedLyricsFont_xxx，也可能给用户看到的字体名；
 *   只要认得出来（或这个族名在宿主里根本不可用），就换成库里那份的族名，字节随后塞进舞台；
 * - 衬线：主题栈里第一个真字体名（獅尾四季春/思源宋体/宋体…）手机上都没有，换成 Folia 自带的那份；
 * - 其余（黑体/等宽/自定义系统字体）：原样用，黑体在安卓上有 Noto Sans CJK 兜着。
 */
const fontFamilyFor = (folium, theme, uploaded) => {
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

/** 字体栈前面补上最终选定的族名，让舞台的第一顺位一定是它。 */
const effectiveTheme = (folium, theme, uploaded) => {
    if (!theme) return theme;
    const family = fontFamilyFor(folium, theme, uploaded);
    if (!family) return theme;
    const rest = (theme.fontFamilyStack || []).filter((name) => name && name !== family);
    return { ...theme, fontFamily: family, fontFamilyStack: [family, ...rest] };
};

const FONT_CACHE_KEY = 'lyrics_uploaded_font';
const FONT_DB_HINT = 'KineticPlayerDB';
const FONT_STORE_HINTS = ['api_cache', 'user_cache', 'metadata_cache', 'media_cache', 'session'];

/** 缓存记录 → 舞台能用的 data URL。 */
const fontRecordToPayload = (record) => new Promise((resolve) => {
    if (!record || !record.family || !(record.blob instanceof Blob)) {
        resolve(null);
        return;
    }
    const reader = new FileReader();
    reader.onerror = () => resolve(null);
    reader.onload = () => resolve({
        family: String(record.family),
        label: String(record.label || ''),
        name: String(record.name || ''),
        dataUrl: String(reader.result || ''),
        format: record.name?.toLowerCase().endsWith('.ttf') ? 'truetype'
            : record.name?.toLowerCase().endsWith('.otf') ? 'opentype' : 'woff2',
    });
    reader.readAsDataURL(record.blob);
});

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
 * 从 Folia 的缓存库读用户上传的字体。
 *
 * 上传字体以 Blob 存在 IndexedDB 的 'lyrics_uploaded_font' 里（services/customLyricsFont.ts），
 * 库里默认落 api_cache。手机上库名/表名若有偏差，就把所有库都按同一个键试一遍。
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
            console.log('[prompt] 读到上传字体', { db: name, family: found.family, label: found.label });
            return found;
        }
    }
    return null;
};

/** 把上传字体挂进舞台文档（srcdoc 与宿主同源，document 直接可写）。 */
const injectUploadedFont = async (frame, uploaded) => {
    if (!uploaded?.dataUrl) return false;
    // 字体是在 iframe 加载前读到的：等文档建好再挂，否则 head 还不存在。
    if (!frame.contentDocument?.head) {
        await new Promise((resolve) => {
            frame.addEventListener('load', resolve, { once: true });
            window.setTimeout(resolve, 3000);
        });
    }
    const doc = frame.contentDocument;
    if (!doc?.head) return false;
    const id = `mod-font-${uploaded.family.replace(/[^\w]/g, '_')}`;
    if (!doc.getElementById(id)) {
        const style = doc.createElement('style');
        style.id = id;
        style.textContent = `@font-face{font-family:'${uploaded.family}';font-style:normal;font-weight:400 700;font-display:swap;src:url('${uploaded.dataUrl}') format('${uploaded.format}');}`;
        doc.head.appendChild(style);
    }
    try {
        await doc.fonts?.load?.(`700 40px "${uploaded.family}"`);
        return true;
    } catch {
        return false;
    }
};

/** 只带引擎读得到的纯数据：结构化克隆不接受实例与函数。 */
const plainLine = (line) => ({
    fullText: line.fullText,
    startTime: line.startTime,
    endTime: line.endTime,
    words: (line.words || []).map((word) => ({
        text: word.text,
        startTime: word.startTime,
        endTime: word.endTime,
        wordSegments: word.wordSegments,
    })),
    renderHints: line.renderHints ? {
        rawDuration: line.renderHints.rawDuration,
        timingClass: line.renderHints.timingClass,
        renderEndTime: line.renderHints.renderEndTime,
        lineTransitionMode: line.renderHints.lineTransitionMode,
        wordRevealMode: line.renderHints.wordRevealMode,
    } : null,
    translation: line.translation,
    romanization: line.romanization,
    wordSegments: line.wordSegments,
    isChorus: line.isChorus,
});

const themePayload = (theme) => (theme ? {
    name: theme.name,
    backgroundColor: theme.backgroundColor,
    primaryColor: theme.primaryColor,
    secondaryColor: theme.secondaryColor,
    accentColor: theme.accentColor,
    fontStyle: theme.fontStyle,
    fontFamily: theme.fontFamily,
    fontFamilyStack: theme.fontFamilyStack,
    fontWeight: theme.fontWeight,
    animationIntensity: theme.animationIntensity,
    wordColors: theme.wordColors,
    isDaylight: theme.isDaylight,
} : null);

/**
 * @param {import('../folia').FoliumClientApi} folium
 * @param {HTMLElement} container
 * @param {import('../folia').FoliumStageContext} ctx
 */
const mountPrompt = (folium, container, ctx) => {
    const wrap = document.createElement('div');
    wrap.style.cssText = 'position:absolute;inset:0;overflow:hidden;';
    container.appendChild(wrap);

    const frame = document.createElement('iframe');
    frame.title = '提示词';
    // 画面不吃点击：播放页的按钮得能按到。
    frame.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;border:0;pointer-events:none;background:transparent;';
    frame.srcdoc = withBase(stageHtml);
    wrap.appendChild(frame);

    const disposers = [];
    let ready = false;
    let lastPush = 0;
    /** 用户上传的字体（IndexedDB 里捞出来的），读到后舞台里再挂一份。 */
    let uploadedFont = null;

    const post = (message) => {
        frame.contentWindow?.postMessage({ source: STAGE_SOURCE, ...message }, '*');
    };

    const sendSong = () => {
        if (!ready) return;
        post({
            type: 'song',
            lines: ctx.lines.map(plainLine),
            theme: themePayload(effectiveTheme(folium, ctx.getTheme(), uploadedFont)),
            seed: ctx.seed ?? 'prompt',
            // 宿主的「歌词字号」系数不在舞台上下文里，这里按 1 走（页面自身按屏宽分档）。
            fontScale: 1,
            staticMode: Boolean(ctx.staticMode),
            time: ctx.lyricTime.get(),
            playing: !ctx.isPaused(),
        });
    };

    const time = (t) => {
        if (!ready) return;
        const now = performance.now();
        // 10Hz 足够：页面自己按 clock 往前走，插值的平滑度由它负责。
        if (now - lastPush < 100) return;
        lastPush = now;
        post({ type: 'time', time: t, playing: !ctx.isPaused() });
    };
    ctx.onLyricTime(time);

    const onMessage = (event) => {
        if (event.source !== frame.contentWindow) return;
        const data = event.data;
        if (!data || data.source !== STAGE_READY) return;
        if (data.type === 'boot') {
            ready = true;
            sendSong();
            return;
        }
        if (data.type === 'error') {
            console.warn('[prompt] 舞台报错：', data.message);
        }
    };
    window.addEventListener('message', onMessage);
    disposers.push(() => window.removeEventListener('message', onMessage));

    // 舞台加载完可能先发 boot（脚本在页面里就发了一次）；漏了就补一次。
    frame.addEventListener('load', () => {
        window.setTimeout(() => {
            if (!ready) {
                ready = true;
                sendSong();
            }
        }, 400);
    });

    const applyDisplay = () => {
        frame.style.visibility = ctx.getDisplay().showText ? 'visible' : 'hidden';
    };
    applyDisplay();

    /** 主题里和字体有关的这一串：变了就重推，不能等切歌。 */
    const fontSignature = (theme) => (theme ? [
        theme.fontStyle, theme.fontFamily, theme.fontWeight,
        (theme.fontFamilyStack || []).join('|'),
    ].join('~') : '');
    let lastFontSignature = fontSignature(ctx.getTheme());

    ctx.onChange(() => {
        applyDisplay();
        const next = fontSignature(ctx.getTheme());
        if (next !== lastFontSignature) {
            lastFontSignature = next;
            // 字体刚换过：可能刚上传，重新读一次库再挂进舞台，最后才重推整份。
            readUploadedFont().then(async (font) => {
                if (font) {
                    uploadedFont = font;
                    await injectUploadedFont(frame, font);
                }
                sendSong();
            }).catch((error) => {
                console.warn('[prompt] 换字体后读取失败', error);
                sendSong();
            });
        }
    });

    // 上传字体：字节读出来，挂进舞台文档，再重推一次整份（这次拿的是真字形）。
    readUploadedFont().then(async (font) => {
        if (!font) return;
        uploadedFont = font;
        await injectUploadedFont(frame, font);
        if (ready) sendSong();
    }).catch((error) => {
        console.warn('[prompt] 读取上传字体失败', error);
    });

    // 歌词换了（同一首歌重新解析、加翻译）：重推一次整份。
    const reload = () => sendSong();
    if (typeof folium.events?.on === 'function') {
        const off = folium.events.on('lyrics.loaded', reload);
        if (typeof off === 'function') disposers.push(off);
    }

    return () => {
        disposers.forEach((fn) => { try { fn(); } catch { /* 忽略 */ } });
        wrap.remove();
    };
};

/** @param {import('../folia').FoliumClientApi} folium */
export default function activate(folium) {
    folium.registries.visualizers.register({
        id: 'prompt',
        label: { 'zh-CN': '提示词', en: 'Prompt' },
        order: 54,
        mount: (container, ctx) => mountPrompt(folium, container, ctx),
        settings: [],
    });
}
