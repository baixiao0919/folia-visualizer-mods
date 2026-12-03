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
}
