/*
 * 歌词卡（lyric-card）
 *
 * 播放器面板里加一个「歌词卡」标签页：把正在播的这句歌词画成一张图，实时预览，一键存 PNG。
 * 画面全在本地画：封面只在画面里读宿主已经缓存好的本地封面（自订协议），远程链接一律不读，
 * 直接回退主题渐变；频段条读宿主分析器。
 */

const SIZES = [
    { id: 'story', label: '9:16', w: 1080, h: 1440 },
    { id: 'square', label: '1:1', w: 1080, h: 1080 },
    { id: 'wide', label: '16:9', w: 1920, h: 1080 },
];

const BGS = [
    { id: 'cover', label: '封面' },
    { id: 'theme', label: '主题' },
];

const FONT = '"Segoe UI","Microsoft YaHei","PingFang SC","Hiragino Sans GB",sans-serif';

const clamp01 = (n) => Math.max(0, Math.min(1, Number(n) || 0));

const fmtDate = (d) =>
    `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`;

/** 当前该显示哪一句：最后一个已经开始的句子；还没开始就取第一句要来的。 */
const pickLine = (lines, position) => {
    let active = null;
    let upcoming = null;
    for (const line of lines) {
        if (!line) continue;
        if (line.startTime <= position + 0.15) active = line;
        else { upcoming = line; break; }
    }
    return active || upcoming;
};

/** 把一段文字按宽度折断，最多 maxLines 行：中文按字、西文按词，超出用省略号。 */
const wrapText = (ctx, text, maxWidth, maxLines) => {
    const src = String(text || '').replace(/\s+/g, ' ').trim();
    if (!src) return [];
    const TOKEN = /^([A-Za-z0-9\u00C0-\u024F'’.\-]+|[\u4E00-\u9FFF\u3040-\u30FF\uAC00-\uD7AF]|\s+)/;
    const out = [];
    let cur = '';
    let i = 0;
    while (i < src.length && out.length < maxLines) {
        const m = TOKEN.exec(src.slice(i));
        const token = m ? m[1] : src[i];
        i += token.length;
        const candidate = cur + token;
        if (ctx.measureText(candidate).width > maxWidth && cur) {
            out.push(cur.trim());
            cur = /^\s+$/.test(token) ? '' : token;
        } else {
            cur = candidate;
        }
    }
    if (out.length < maxLines && cur.trim()) out.push(cur.trim());
    if (i < src.length && out.length) {
        const last = out.length - 1;
        let text_ = out[last];
        while (text_ && ctx.measureText(text_ + '…').width > maxWidth) text_ = text_.slice(0, -1);
        out[last] = text_ + '…';
    }
    return out;
};

/**
 * 歌词开头的制作信息行（歌名、作词作曲、编曲混音这些）不能当成要显示的那一句。
 * 之前 MV 导出就踩过这个坑：成片第一屏是署名块。
 */
const CREDIT = /^(作词|作曲|编曲|制作人|制作|演唱|原唱|词|曲|混音|母带|监制|出品|录音|和声|吉他|贝斯|鼓|键盘|弦乐|统筹|策划|发行|OP|SP)\s*[:：]/i;
const isCredit = (line, song) => {
    const text = String(line?.fullText || '').trim();
    if (!text) return true;
    if (CREDIT.test(text)) return true;
    if (/^[\[【(（].*(纯音乐|instrumental|间奏|前奏|尾奏).*[\]】)）]$/i.test(text)) return true;
    if (song) {
        const title = String(song.title || '').trim();
        const artist = String(song.artist || '').trim();
        if (title && text === title) return true;
        if (title && artist && (text === `${title} - ${artist}` || text === `${title}-${artist}`)) return true;
        if (title && artist && text.includes(title) && text.includes(artist) && text.length < title.length + artist.length + 6) return true;
    }
    return false;
};

export default function activate(folium) {
    const toast = (text, type = 'info') => {
        try { folium.ui?.toast?.(text, { type }); } catch { /* 没 toast 就静默 */ }
    };

    // 模组自己的设置：署名，会画在卡片右下角
    let section = null;
    try {
        section = folium.registries?.settingsSections?.register?.({
            id: 'lyric-card',
            label: { 'zh-CN': '歌词卡', en: 'Lyric card' },
            description: {
                'zh-CN': '在播放器面板的「歌词卡」标签页里生成图片，这里只管卡片上的署名。',
                en: 'Generates the card in the player panel tab; this only sets the signature drawn on it.',
            },
            settings: [
                {
                    key: 'signature',
                    type: 'text',
                    label: { 'zh-CN': '卡片署名', en: 'Signature' },
                    description: {
                        'zh-CN': '画在卡片右下角的一行小字，留空就不画。',
                        en: 'Drawn in the bottom-right corner; empty draws nothing.',
                    },
                    defaultValue: 'baixiao',
                },
            ],
        });
    } catch { /* 老宿主没有这个注册表也照样出卡片 */ }

    const signature = () => {
        try { return String(section?.settings?.get?.()?.signature ?? '').trim(); } catch { return ''; }
    };

    /**
     * 封面两条路，都不碰画布的同源规则：
     * - 本地协议（folia-cover:// / file: / blob: / data:）：画面里 fetch 成 ImageBitmap 直接画，同源，不会被污染；
     * - 远程 https：交给主进程按「公开 HTTPS 图片、逐跳核验、限类型大小超时」的规则取回 data URL，再当本地图用。
     * 两条都失败就返回 null，由主题渐变兜底。
     */
    const LOCAL_COVER = /^(data:|blob:|file:|folia-cover:|folia-transcode:|folia-mod:|folia-fnmusic:)/i;
    const COVER_CACHE_MAX = 6;
    const coverCache = new Map();

    const imageFromSrc = (src) => new Promise((resolve) => {
        if (!src) { resolve(null); return; }
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => resolve(null);
        img.src = src;
    });

    const loadCover = async (url) => {
        if (!url) return null;
        if (coverCache.has(url)) return coverCache.get(url);
        let image = null;
        if (LOCAL_COVER.test(url)) {
            try {
                const res = await fetch(url, { cache: 'force-cache' });
                if (res.ok) {
                    const blob = await res.blob();
                    if (blob && /^image\//i.test(blob.type || '')) image = await createImageBitmap(blob);
                }
            } catch { image = null; }
        } else if (/^https:/i.test(url)) {
            try {
                const res = await folium.rpc.call('cover', { url });
                if (res && res.ok && typeof res.dataUrl === 'string' && res.dataUrl.startsWith('data:image/')) {
                    image = await imageFromSrc(res.dataUrl);
                }
            } catch { image = null; }
        }
        if (coverCache.size >= COVER_CACHE_MAX) {
            const oldest = coverCache.keys().next().value;
            const stale = coverCache.get(oldest);
            coverCache.delete(oldest);
            try { stale?.close?.(); } catch { /* 已经在用了就算了 */ }
        }
        coverCache.set(url, image);
        return image;
    };

    const mountTab = (container, ctx) => {
        const state = { sizeId: 'story', bgId: 'cover', spectrum: true, translation: true };
        let disposed = false;
        let bgKey = '';
        let bgCanvas = null;
        let coverImg = null;
        let coverFor = '';
        let painting = false;
        let repaintQueued = false;

        container.innerHTML = '';

        const root = document.createElement('div');
        root.style.cssText = [
            'display:flex', 'flex-direction:column', 'gap:10px',
            'padding:12px', 'box-sizing:border-box', 'width:100%', 'height:100%',
            'overflow:auto', `font:400 13px/1.5 ${FONT}`, 'color:var(--folium-text, #f2f2f4)',
        ].join(';');

        const canvas = document.createElement('canvas');
        canvas.style.cssText = [
            'width:100%', 'height:auto', 'display:block', 'border-radius:12px',
            'background:rgba(255,255,255,0.04)', 'box-shadow:0 10px 30px rgba(0,0,0,0.35)',
        ].join(';');

        const chipRow = (items, current, onPick) => {
            const row = document.createElement('div');
            row.style.cssText = 'display:flex;gap:6px;flex-wrap:wrap';
            const chips = items.map((item) => {
                const b = document.createElement('button');
                b.type = 'button';
                b.textContent = item.label;
                b.style.cssText = chipStyle(item.id === current);
                b.addEventListener('click', () => {
                    items.forEach((_, i) => { chips[i].style.cssText = chipStyle(items[i].id === item.id); });
                    onPick(item.id);
                });
                row.appendChild(b);
                return b;
            });
            return { row, sync: (id) => items.forEach((it, i) => { chips[i].style.cssText = chipStyle(it.id === id); }) };
        };

        const chipStyle = (on) => [
            'appearance:none', 'border:1px solid ' + (on ? 'var(--folium-accent, #7aa2ff)' : 'rgba(255,255,255,0.14)'),
            'background:' + (on ? 'rgba(122,162,255,0.18)' : 'rgba(255,255,255,0.05)'),
            'color:inherit', 'padding:6px 12px', 'border-radius:999px', 'cursor:pointer',
            `font:600 12px/1 ${FONT}`, 'transition:background .15s ease,border-color .15s ease',
        ].join(';');

        const sizeChips = chipRow(SIZES, state.sizeId, (id) => { state.sizeId = id; schedule(true); });
        const bgChips = chipRow(BGS, state.bgId, (id) => { state.bgId = id; schedule(true); });

        const toggle = (label, initial, onChange) => {
            const wrap = document.createElement('label');
            wrap.style.cssText = 'display:flex;align-items:center;gap:7px;cursor:pointer;font-size:12px;opacity:.9';
            const box = document.createElement('input');
            box.type = 'checkbox';
            box.checked = initial;
            box.style.cssText = 'accent-color:var(--folium-accent, #7aa2ff);width:14px;height:14px;margin:0';
            box.addEventListener('change', () => onChange(box.checked));
            wrap.appendChild(box);
            wrap.appendChild(document.createTextNode(label));
            return wrap;
        };

        const toggles = document.createElement('div');
        toggles.style.cssText = 'display:flex;gap:14px;flex-wrap:wrap;padding:2px 0';
        toggles.appendChild(toggle('频段条', state.spectrum, (v) => { state.spectrum = v; schedule(true); }));
        toggles.appendChild(toggle('译文', state.translation, (v) => { state.translation = v; schedule(true); }));

        const save = document.createElement('button');
        save.type = 'button';
        save.textContent = '保存 PNG';
        save.style.cssText = [
            'appearance:none', 'border:none', 'border-radius:10px', 'padding:10px 18px', 'cursor:pointer',
            'background:linear-gradient(135deg,var(--folium-accent, #7aa2ff),#9d7aff)', 'color:#0d0f14',
            `font:700 13px/1 ${FONT}`, 'letter-spacing:.2px',
        ].join(';');

        const hint = document.createElement('div');
        hint.style.cssText = 'font-size:11px;opacity:.55;line-height:1.4';
        hint.textContent = '存到「图片\\Folia 歌词卡」，存完会自动定位到文件。';

        root.appendChild(canvas);
        root.appendChild(sizeChips.row);
        root.appendChild(bgChips.row);
        root.appendChild(toggles);
        root.appendChild(save);
        root.appendChild(hint);
        container.appendChild(root);

        const size = () => SIZES.find((s) => s.id === state.sizeId) || SIZES[0];

        const theme = () => {
            try { return ctx.getTheme?.() || {}; } catch { return {}; }
        };

        const paintBackground = (w, h, img) => {
            const layer = document.createElement('canvas');
            layer.width = w;
            layer.height = h;
            const g = layer.getContext('2d');
            const t = theme();
            if (state.bgId === 'cover' && img) {
                const scale = Math.max(w / img.width, h / img.height) * 1.12;
                const dw = img.width * scale;
                const dh = img.height * scale;
                g.save();
                g.filter = `blur(${Math.round(w * 0.028)}px) saturate(1.15)`;
                g.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh);
                g.restore();
                // 压暗 + 上下渐隐，保证文字可读
                g.fillStyle = 'rgba(8,9,12,0.52)';
                g.fillRect(0, 0, w, h);
                const grad = g.createLinearGradient(0, 0, 0, h);
                grad.addColorStop(0, 'rgba(8,9,12,0.55)');
                grad.addColorStop(0.45, 'rgba(8,9,12,0.18)');
                grad.addColorStop(1, 'rgba(8,9,12,0.82)');
                g.fillStyle = grad;
                g.fillRect(0, 0, w, h);
            } else {
                const base = String(t.backgroundColor || '#14161c');
                const accent = String(t.accentColor || '#7aa2ff');
                g.fillStyle = base;
                g.fillRect(0, 0, w, h);
                const grad = g.createLinearGradient(0, 0, w, h);
                grad.addColorStop(0, hexAlpha(accent, 0.42));
                grad.addColorStop(0.55, hexAlpha(String(t.primaryColor || '#8fa8ff'), 0.16));
                grad.addColorStop(1, 'rgba(0,0,0,0.55)');
                g.fillStyle = grad;
                g.fillRect(0, 0, w, h);
            }
            return layer;
        };

        const hexAlpha = (color, alpha) => {
            const m = /^#([0-9a-f]{6})$/i.exec(String(color).trim());
            if (!m) return `rgba(122,162,255,${alpha})`;
            const n = parseInt(m[1], 16);
            return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
        };

        const paint = () => {
            if (disposed) return;
            const { w, h } = size();
            if (canvas.width !== w || canvas.height !== h) {
                canvas.width = w;
                canvas.height = h;
                bgKey = '';
            }
            const g = canvas.getContext('2d');
            if (!g) return;

            let playback = null;
            try { playback = folium.playback.getState(); } catch { playback = null; }
            const song = playback?.song || null;
            let lines = [];
            try { lines = folium.lyrics.getLines() || []; } catch { lines = []; }
            const position = Number(playback?.position) || 0;
            const active = pickLine(lines.filter((l) => !isCredit(l, song)), position);

            const coverUrl = (song && song.coverUrl) || playback?.coverUrl || null;
            const key = `${state.sizeId}|${state.bgId}|${coverUrl || ''}|${coverFor}`;
            if (key !== bgKey) {
                bgKey = key;
                bgCanvas = paintBackground(w, h, state.bgId === 'cover' ? coverImg : null);
            }
            if (bgCanvas) g.drawImage(bgCanvas, 0, 0, w, h);

            const t = theme();
            // 字号以短边为准：横版和竖版看起来才一样大
            const unit = Math.min(w, h);
            const pad = Math.round(unit * 0.075);
            const textColor = '#ffffff';
            const dim = 'rgba(255,255,255,0.72)';
            const fontFamily = t.fontFamily ? `"${t.fontFamily}", ${FONT}` : FONT;

            // 顶部：日期
            g.save();
            g.fillStyle = 'rgba(255,255,255,0.55)';
            g.font = `500 ${Math.round(unit * 0.022)}px ${fontFamily}`;
            g.textBaseline = 'top';
            g.fillText(fmtDate(new Date()), pad, pad * 0.7);
            g.restore();

            // 主体：歌词
            const lyricSize = Math.round(unit * 0.08);
            const lyricMax = w - pad * 2;
            const body = active?.fullText || (song ? '暂无歌词' : '还没有在播的歌');
            g.save();
            g.font = `700 ${lyricSize}px ${fontFamily}`;
            g.fillStyle = textColor;
            g.textBaseline = 'alphabetic';
            g.shadowColor = 'rgba(0,0,0,0.45)';
            g.shadowBlur = Math.round(unit * 0.018);
            const rows = wrapText(g, body, lyricMax, 3);
            const lineHeight = lyricSize * 1.26;
            const blockH = rows.length * lineHeight;
            // 竖向居中，但底部要给频段条和歌名让出位置
            const baselineLimit = h - pad * 2.75;
            let y = h * 0.5 - blockH / 2 + lyricSize * 0.8;
            if (y + blockH - lineHeight * 0.35 > baselineLimit) y = baselineLimit - blockH + lineHeight * 0.35;
            for (const row of rows) {
                g.fillText(row, pad, y);
                y += lineHeight;
            }
            g.restore();

            // 译文
            let cursor = y - lineHeight + lyricSize * 1.15;
            if (state.translation && active?.translation) {
                g.save();
                g.font = `400 ${Math.round(unit * 0.032)}px ${fontFamily}`;
                g.fillStyle = dim;
                const tRows = wrapText(g, active.translation, lyricMax, 2);
                for (const row of tRows) {
                    g.fillText(row, pad, cursor);
                    cursor += Math.round(unit * 0.032) * 1.5;
                }
                g.restore();
            }

            // 频段条
            if (state.spectrum) {
                let spectrum = null;
                try { spectrum = folium.audio?.getSpectrum?.() || null; } catch { spectrum = null; }
                const bars = 48;
                const barW = (w - pad * 2) / bars * 0.62;
                const gap = (w - pad * 2) / bars * 0.38;
                const baseY = h - pad * 2.35;
                const maxH = unit * 0.13;
                const r = Math.min(barW / 2, Math.max(2, barW * 0.22));
                g.save();
                for (let i = 0; i < bars; i += 1) {
                    let v = 0;
                    if (spectrum && spectrum.length) {
                        const from = Math.floor((i / bars) * spectrum.length);
                        const to = Math.max(from + 1, Math.floor(((i + 1) / bars) * spectrum.length));
                        let sum = 0;
                        for (let k = from; k < to; k += 1) sum += spectrum[k] || 0;
                        v = clamp01(sum / (to - from) / 255 * 1.7);
                    }
                    // 安静时留一条短横线，别画成一排圆点
                    const bh = Math.max(w * 0.0035, v * maxH);
                    g.fillStyle = `rgba(255,255,255,${0.22 + v * 0.58})`;
                    const x = pad + i * (barW + gap);
                    g.beginPath();
                    g.moveTo(x + r, baseY - bh);
                    g.arcTo(x + barW, baseY - bh, x + barW, baseY, r);
                    g.arcTo(x + barW, baseY, x, baseY, r);
                    g.arcTo(x, baseY, x, baseY - bh, r);
                    g.arcTo(x, baseY - bh, x + barW, baseY - bh, r);
                    g.closePath();
                    g.fill();
                }
                g.restore();
            }

            // 底部：歌名 / 歌手 / 署名
            const titleSize = Math.round(unit * 0.034);
            const metaSize = Math.round(unit * 0.026);
            const bottom = h - pad * 0.72;
            g.save();
            g.textBaseline = 'alphabetic';
            g.font = `600 ${titleSize}px ${fontFamily}`;
            g.fillStyle = textColor;
            const titleText = song ? String(song.title || '') : '';
            const titleRows = wrapText(g, titleText, w - pad * 2 - unit * 0.16, 1);
            g.fillText(titleRows[0] || '', pad, bottom - metaSize * 1.7);
            g.font = `400 ${metaSize}px ${fontFamily}`;
            g.fillStyle = dim;
            const meta = [song?.artist, song?.album].filter(Boolean).join(' · ');
            g.fillText(wrapText(g, meta, w - pad * 2 - unit * 0.16, 1)[0] || '', pad, bottom);

            const sign = signature();
            if (sign) {
                g.font = `500 ${Math.round(unit * 0.022)}px ${fontFamily}`;
                g.fillStyle = 'rgba(255,255,255,0.5)';
                g.textAlign = 'right';
                g.fillText(sign, w - pad, bottom);
                g.textAlign = 'left';
            }
            g.restore();
        };

        const schedule = (reloadCover = false) => {
            if (disposed) return;
            if (reloadCover) {
                const playback = (() => { try { return folium.playback.getState(); } catch { return null; } })();
                const url = (playback?.song && playback.song.coverUrl) || playback?.coverUrl || null;
                if (url && url !== coverFor) {
                    coverFor = url;
                    loadCover(url).then((img) => {
                        if (disposed) return;
                        if (url === coverFor) { coverImg = img; bgKey = ''; }
                        queue();
                    });
                }
            }
            queue();
        };

        const queue = () => {
            if (disposed || repaintQueued) return;
            repaintQueued = true;
            requestAnimationFrame(() => {
                repaintQueued = false;
                if (disposed || painting) return;
                painting = true;
                try { paint(); } catch { /* 画崩一次不拖死面板 */ }
                painting = false;
            });
        };

        save.addEventListener('click', async () => {
            save.disabled = true;
            const label = save.textContent;
            save.textContent = '保存中…';
            try {
                paint();
                const dataUrl = canvas.toDataURL('image/png');
                let song = null;
                try { song = folium.playback.getState()?.song || null; } catch { song = null; }
                const name = song ? `${song.title} - ${song.artist}` : '歌词卡';
                const res = await folium.rpc.call('save', { dataUrl, name });
                if (res && res.ok) toast(`已保存：${res.name}`, 'success');
                else toast('保存失败：' + String(res?.error || '未知原因'), 'error');
            } catch (err) {
                toast('保存失败：' + String(err?.message || err), 'error');
            } finally {
                save.disabled = false;
                save.textContent = label;
            }
        });

        // 面板开着的时候跟着播放走：每 400ms 重画一次，只在显示的内容变了时才真的重画
        let lastSig = '';
        ctx.every?.(400, () => {
            if (disposed) return;
            const playback = (() => { try { return folium.playback.getState(); } catch { return null; } })();
            let lines = [];
            try { lines = folium.lyrics.getLines() || []; } catch { lines = []; }
            const active = pickLine(lines.filter((l) => !isCredit(l, playback?.song || null)), Number(playback?.position) || 0);
            const sig = `${playback?.song?.title || ''}|${playback?.song?.coverUrl || ''}|${active?.fullText || ''}|${active?.translation || ''}`;
            if (sig !== lastSig) {
                lastSig = sig;
                schedule(true);
            } else if (state.spectrum) {
                queue();
            }
        });
        ctx.onChange?.(() => { bgKey = ''; queue(); });

        schedule(true);

        return () => { disposed = true; };
    };

    try {
        folium.registries?.playerPanelTabs?.register?.({
            id: 'card',
            label: { 'zh-CN': '歌词卡', en: 'Lyric card' },
            icon: 'image',
            order: 340,
            mount: mountTab,
        });
    } catch (err) {
        try { folium.log?.error?.('lyric-card: 面板注册失败', String(err?.message || err)); } catch { /* 忽略 */ }
    }
}
