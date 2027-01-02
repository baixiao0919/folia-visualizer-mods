/*
 * 透明歌词层（lyric-layer）
 *
 * 把外部渲染好的带 alpha 的歌词视频（webm / mp4 / m4v）当作歌词动画模式，叠在播放器上，
 * 跟着播放头走。视频本身由别的工具出（比如 LUFFY 歌词工坊导出 ProRes 4444 / HAP / MP4），
 * 这里只负责「绑定、对齐、跟随」。
 *
 * 接入点：folium.registries.visualizers —— 注册一个歌词动画模式，宿主把画布容器交给我们，
 * 我们往里塞一个 <video>。视频地址来自 folium.ui.pickFile 的 folia-mod:// URL（会话级、
 * 带 Range，能拖动），绑定关系按歌曲记在模组数据文件里（grantId 持久，跨重启恢复）。
 *
 * 与播放同步：每帧读播放头，偏差大了直接校正，偏差小了用 playbackRate 微调，避免频繁跳帧咔哒。
 */

const MODE_ID = 'video';

const SETTING_KEYS = {
    offset: 'offset',
    opacity: 'opacity',
    fit: 'fit',
    fade: 'fade',
    url: 'url',
};

const GRANT_STORE_KEY = 'grants';

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

const toFinite = (value, fallback = 0) => {
    const number = Number(value);
    return Number.isFinite(number) ? number : fallback;
};

/** 歌曲键：音源 + id，没有 id 退回标题 + 艺人。和 key-shift 同一套，便于对照。 */
const songKeyOf = (song) => {
    if (!song) return '';
    if (song.id) return `${song.source || ''}:${song.id}`;
    if (!song.title) return '';
    return `t:${song.title}\u001f${song.artist || ''}`;
};

const SEEK_THRESHOLD_SEC = 0.18;
const NUDGE_GAIN = 0.6;
const RATE_MIN = 0.94;
const RATE_MAX = 1.06;

const styleOfVideo = (fit, opacity) => [
    'position:absolute', 'inset:0', 'width:100%', 'height:100%',
    `object-fit:${fit === 'cover' ? 'cover' : 'contain'}`,
    `opacity:${opacity}`,
    'background:transparent', 'pointer-events:none',
    'transition:opacity .25s ease',
].join(';');

/** 没绑视频时的提示条：一句说明 + 一个按钮，按钮要能点，所以单独放开 pointer-events。 */
const buildHint = (onPick) => {
    const wrap = document.createElement('div');
    wrap.style.cssText = [
        'position:absolute', 'left:50%', 'top:50%', 'transform:translate(-50%,-50%)',
        'display:flex', 'flex-direction:column', 'align-items:center', 'gap:10px',
        'padding:16px 18px', 'border-radius:14px', 'box-sizing:border-box',
        'background:rgba(0,0,0,.42)', 'border:1px solid rgba(255,255,255,.14)',
        'pointer-events:auto', 'text-align:center',
        'font:400 12px/1.5 ui-sans-serif,system-ui,"Microsoft YaHei",sans-serif',
        'color:rgba(255,255,255,.86)',
    ].join(';');

    const text = document.createElement('div');
    text.textContent = '这首歌还没绑定歌词视频';
    const sub = document.createElement('div');
    sub.textContent = '选一个带透明通道的 webm / mp4，之后这首歌会自动用它';
    sub.style.cssText = 'font-size:11px;color:rgba(255,255,255,.55);';

    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = '选择视频…';
    button.style.cssText = [
        'margin-top:2px', 'padding:0 14px', 'height:28px', 'border-radius:9px', 'cursor:pointer',
        'background:rgba(255,255,255,.12)', 'border:1px solid rgba(255,255,255,.18)',
        'color:#fff', 'font:500 12px/1 ui-sans-serif,system-ui,sans-serif',
    ].join(';');
    button.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        onPick();
    });

    wrap.append(text, sub, button);
    return { wrap, button };
};

export default function activate(folium) {
    const pendingPicks = new WeakMap();

    const readGrants = async () => {
        try {
            const stored = await folium.storage.get(GRANT_STORE_KEY);
            return stored && typeof stored === 'object' && !Array.isArray(stored) ? { ...stored } : {};
        } catch (error) {
            folium.log.warn('[lyric-layer] 读取绑定表失败', error);
            return {};
        }
    };

    const writeGrants = async (grants) => {
        try {
            await folium.storage.set(GRANT_STORE_KEY, grants);
        } catch (error) {
            folium.log.warn('[lyric-layer] 保存绑定表失败', error);
        }
    };

    const songKeyNow = () => {
        try {
            return songKeyOf(folium.playback.getState().song);
        } catch {
            return '';
        }
    };

    const bindForCurrentSong = async () => {
        const key = songKeyNow();
        if (!key) {
            folium.ui.toast('当前没有在放的歌', { type: 'error' });
            return null;
        }
        const handle = await folium.ui.pickFile({ accept: 'video', persist: true });
        if (!handle) return null;
        const grants = await readGrants();
        if (handle.grantId) grants[key] = handle.grantId;
        await writeGrants(grants);
        folium.ui.toast(handle.grantId
            ? `已绑定《${handle.name}》，切回这首歌时自动使用`
            : `已选中《${handle.name}》（本会话有效）`, { type: 'success' });
        return handle;
    };

    const unbindForCurrentSong = async () => {
        const key = songKeyNow();
        if (!key) {
            folium.ui.toast('当前没有在放的歌', { type: 'error' });
            return;
        }
        const grants = await readGrants();
        const grantId = grants[key];
        if (!grantId) {
            folium.ui.toast('这首歌本来就没绑定视频', { type: 'info' });
            return;
        }
        delete grants[key];
        await writeGrants(grants);
        try { await folium.ui.releaseFile(grantId); } catch { /* 已失效 */ }
        folium.ui.toast('已解除这首歌的绑定', { type: 'success' });
    };

    /** 解析一首歌该用哪个视频地址：设置里的直连地址优先，其次本歌绑定的文件。 */
    const resolveSource = async (song, settings) => {
        const direct = typeof settings[SETTING_KEYS.url] === 'string' ? settings[SETTING_KEYS.url].trim() : '';
        if (direct) return { url: direct, name: '直连地址' };

        const key = songKeyOf(song);
        if (!key) return null;
        const grants = await readGrants();
        const grantId = grants[key];
        if (!grantId) return null;
        try {
            const handle = await folium.ui.restoreFile(grantId);
            return handle ? { url: handle.url, name: handle.name } : null;
        } catch (error) {
            folium.log.warn('[lyric-layer] 恢复绑定的视频失败', error);
            return null;
        }
    };

    const mountVideo = async (container, ctx) => {
        const readOptions = () => {
            const settings = ctx.getSettings();
            return {
                offset: clamp(toFinite(settings[SETTING_KEYS.offset], 0), -2, 2),
                opacity: clamp(toFinite(settings[SETTING_KEYS.opacity], 1), 0, 1),
                fade: clamp(toFinite(settings[SETTING_KEYS.fade], 0.3), 0, 1.5),
                fit: settings[SETTING_KEYS.fit] === 'cover' ? 'cover' : 'contain',
                url: typeof settings[SETTING_KEYS.url] === 'string' ? settings[SETTING_KEYS.url].trim() : '',
            };
        };

        let options = readOptions();

        const layer = document.createElement('div');
        layer.dataset.lyricLayer = '1';
        layer.style.cssText = [
            'position:absolute', 'inset:0', 'overflow:hidden',
            'display:flex', 'align-items:center', 'justify-content:center',
            'pointer-events:none',
        ].join(';');
        container.appendChild(layer);

        const source = await resolveSource(ctx.song, options);

        let video = null;
        let hintButton = null;
        let disposed = false;
        let currentUrl = '';

        const pickAndReload = async () => {
            if (pendingPicks.get(layer)) return;
            pendingPicks.set(layer, true);
            try {
                const handle = await bindForCurrentSong();
                if (!handle) return;
                attach(handle.url);
            } finally {
                pendingPicks.delete(layer);
            }
        };

        const attach = (url) => {
            if (disposed) return;
            if (hintButton) {
                hintButton.parentElement?.remove();
                hintButton = null;
            }
            if (!video) {
                video = document.createElement('video');
                video.muted = true;
                video.defaultMuted = true;
                video.playsInline = true;
                video.preload = 'auto';
                video.dataset.lyricLayerVideo = '1';
                video.style.cssText = styleOfVideo(options.fit, '0');
                video.addEventListener('error', () => {
                    folium.log.warn('[lyric-layer] 视频加载失败', video && video.currentSrc);
                });
                layer.appendChild(video);
            }
            currentUrl = url;
            video.src = url;
            video.load();
            video.addEventListener('loadeddata', () => {
                if (disposed || !video) return;
                if (options.fade > 0) {
                    video.style.transition = `opacity ${options.fade}s ease`;
                    video.style.opacity = String(options.opacity);
                } else {
                    video.style.opacity = String(options.opacity);
                }
            }, { once: true });
        };

        if (source) {
            attach(source.url);
        } else {
            const hint = buildHint(pickAndReload);
            hintButton = hint.button;
            layer.appendChild(hint.wrap);
        }

        const hide = (hideIt) => {
            if (!video) return;
            if (hideIt) {
                if (video.style.opacity !== '0') video.style.opacity = '0';
                if (!video.paused) video.pause();
            } else if (video.style.opacity !== String(options.opacity)) {
                video.style.opacity = String(options.opacity);
            }
        };

        const tick = () => {
            if (disposed) return;
            const next = readOptions();
            const settingsChanged = next.fit !== options.fit || next.opacity !== options.opacity || next.fade !== options.fade;
            options = next;
            if (video) {
                if (settingsChanged) {
                    video.style.objectFit = options.fit === 'cover' ? 'cover' : 'contain';
                    if (video.style.opacity !== '0') video.style.opacity = String(options.opacity);
                }
                if (options.url && options.url !== currentUrl) attach(options.url);
            }
            if (!video || !video.readyState) return;

            // 播放器页不在（首页、设置窗盖住、导出窗口）：别解码，也别留在画面上。
            const display = ctx.getDisplay();
            if (!display.showText) {
                hide(true);
                return;
            }

            const paused = ctx.isPaused() || ctx.staticMode;
            let position = null;
            try {
                const state = folium.playback.getState();
                position = Number.isFinite(state.position) ? state.position : null;
            } catch { /* 读不到就用歌词钟兜底 */ }
            if (position === null) position = ctx.lyricTime.get();
            const target = Math.max(0, position + options.offset);

            // 视频比整首歌短：放到头就收起来，别僵在最后一帧。
            const duration = Number.isFinite(video.duration) ? video.duration : 0;
            if (duration > 0 && target > duration - 0.08) {
                hide(true);
                return;
            }
            hide(false);

            if (paused) {
                if (!video.paused) video.pause();
                if (Math.abs(video.currentTime - target) > SEEK_THRESHOLD_SEC) {
                    try { video.currentTime = target; } catch { /* 还没 seekable */ }
                }
                return;
            }
            if (video.paused) {
                const playing = video.play();
                if (playing && typeof playing.catch === 'function') {
                    playing.catch((error) => {
                        folium.log.warn('[lyric-layer] 视频播放被拒', error);
                    });
                }
            }
            const drift = video.currentTime - target;
            if (Math.abs(drift) > SEEK_THRESHOLD_SEC) {
                try {
                    video.currentTime = target;
                    video.playbackRate = 1;
                } catch { /* 忽略 */ }
            } else {
                video.playbackRate = clamp(1 - drift * NUDGE_GAIN, RATE_MIN, RATE_MAX);
            }
        };

        ctx.onFrame(tick);

        return () => {
            disposed = true;
            if (video) {
                try { video.pause(); } catch { /* 忽略 */ }
                video.removeAttribute('src');
                try { video.load(); } catch { /* 忽略 */ }
                video.remove();
                video = null;
            }
            layer.remove();
        };
    };

    folium.registries.visualizers.register({
        id: MODE_ID,
        label: { 'zh-CN': '透明歌词层', 'zh-TW': '透明歌詞層', en: 'Lyric Layer' },
        order: 54,
        // 视频里已经带着成品歌词，宿主别再把一轮字幕叠上来。
        hostLayers: { subtitles: false },
        settings: [
            {
                key: SETTING_KEYS.offset,
                type: 'number',
                label: { 'zh-CN': '时间偏移（秒）', en: 'Offset (seconds)' },
                description: {
                    'zh-CN': '视频比声音早出现就往正调，晚出现就往负调。',
                    en: 'Positive shows the video later, negative earlier.',
                },
                min: -2,
                max: 2,
                step: 0.01,
                defaultValue: 0,
            },
            {
                key: SETTING_KEYS.fit,
                type: 'select',
                label: { 'zh-CN': '画面填充', en: 'Fit' },
                description: {
                    'zh-CN': '完整显示（不裁切，可能留空）或铺满（裁掉多出去的边）。',
                    en: 'Contain keeps the whole frame; cover fills the stage and crops.',
                },
                options: [
                    { value: 'contain', label: { 'zh-CN': '完整显示', en: 'Contain' } },
                    { value: 'cover', label: { 'zh-CN': '铺满裁切', en: 'Cover' } },
                ],
                defaultValue: 'contain',
            },
            {
                key: SETTING_KEYS.opacity,
                type: 'number',
                label: { 'zh-CN': '不透明度', en: 'Opacity' },
                min: 0,
                max: 1,
                step: 0.05,
                defaultValue: 1,
            },
            {
                key: SETTING_KEYS.fade,
                type: 'number',
                label: { 'zh-CN': '淡入时长（秒）', en: 'Fade in (seconds)' },
                description: {
                    'zh-CN': '切歌或刚加载时从透明淡到设定值；0 为不淡入。',
                    en: 'Fades in after a load; 0 turns it off.',
                },
                min: 0,
                max: 1.5,
                step: 0.05,
                defaultValue: 0.3,
            },
            {
                key: SETTING_KEYS.url,
                type: 'text',
                label: { 'zh-CN': '直连地址（可选）', en: 'Direct URL (optional)' },
                description: {
                    'zh-CN': '填了就用它，不再看本歌绑定的文件；可放本地 http 服务或局域网地址。',
                    en: 'When set, this URL wins over the bound file.',
                },
                placeholder: 'http://127.0.0.1:8777/lyric.webm',
                defaultValue: '',
            },
        ],
        mount: mountVideo,
    });

    try {
        folium.registries.commands.register({
            id: 'bind-video',
            label: { 'zh-CN': '绑定本歌歌词视频', en: 'Bind lyric video to this song' },
            description: {
                'zh-CN': '给正在播放的歌选一个带透明通道的视频，之后切回这首歌自动用它。',
                en: 'Pick an alpha video for the playing song.',
            },
            run: async () => {
                const handle = await bindForCurrentSong();
                return handle ? `已绑定 ${handle.name}` : '没有选文件';
            },
        });
        folium.registries.commands.register({
            id: 'unbind-video',
            label: { 'zh-CN': '解除本歌歌词视频', en: 'Unbind lyric video' },
            description: {
                'zh-CN': '忘掉正在播放的歌绑定的视频。',
                en: 'Forgets the video bound to the playing song.',
            },
            run: async () => {
                await unbindForCurrentSong();
                return '已处理';
            },
        });
    } catch (error) {
        folium.log.warn('[lyric-layer] 注册命令失败', error);
    }
}
