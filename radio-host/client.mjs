/*
 * 电台主播（radio-host）
 *
 * 换歌时报一句幕：监听 playback.songChanged，用系统语音念一段串场词。
 * 不联网、不调 AI、不改音频文件，只借用宿主播放器的音量接口做可选的压低。
 */

const LINES = [
    (s) => `接下来这首，${s.artist} 的《${s.title}》`,
    (s) => `换一首。《${s.title}》，${s.artist}`,
    (s) => `${s.artist}，${s.title}，送给你`,
    (s) => `现在耳边这首是《${s.title}》`,
    (s) => `这一首来自 ${s.artist}：${s.title}`,
    (s) => `《${s.title}》，${s.artist} 的作品`,
    (s) => `下面这首歌，叫《${s.title}》`,
    (s) => `换台了。${s.artist}的《${s.title}》`,
    (s) => `来听 ${s.title}，${s.artist}`,
    (s) => `${s.album ? `《${s.album}》里` : ''}这一首，${s.title}`,
    (s) => `接着放，《${s.title}》`,
    (s) => `这一曲，${s.artist} 唱的 ${s.title}`,
];

const FONT = '"Segoe UI","Microsoft YaHei","PingFang SC",sans-serif';

const pick = (list) => list[Math.floor(Math.random() * list.length)];

const speakText = (text, rate) => new Promise((resolve) => {
    try {
        if (!('speechSynthesis' in window)) { resolve(false); return; }
        window.speechSynthesis.cancel();
        const u = new SpeechSynthesisUtterance(text);
        u.lang = 'zh-CN';
        u.rate = rate;
        const zh = (window.speechSynthesis.getVoices() || []).find((v) => /^zh/i.test(v.lang));
        if (zh) u.voice = zh;
        let done = false;
        const finish = () => { if (!done) { done = true; resolve(true); } };
        u.onend = finish;
        u.onerror = finish;
        window.speechSynthesis.speak(u);
        // 语音引擎偶尔不给 onend：轮询 speaking 作为兜底，硬上限 20 秒
        const started = Date.now();
        const poll = setInterval(() => {
            if (Date.now() - started > 20000) { clearInterval(poll); finish(); return; }
            if (!window.speechSynthesis.speaking && !window.speechSynthesis.pending) {
                clearInterval(poll);
                setTimeout(finish, 150);
            }
        }, 250);
    } catch {
        resolve(false);
    }
});

export default function activate(folium) {
    const activatedAt = Date.now();
    const toast = (t, type = 'info') => { try { folium.ui?.toast?.(t, { type }); } catch { /* 静默 */ } };

    let section = null;
    try {
        section = folium.registries?.settingsSections?.register?.({
            id: 'radio-host',
            label: { 'zh-CN': '电台主播', en: 'Radio host' },
            description: {
                'zh-CN': '换歌时报一句幕，用系统语音念，不联网。',
                en: 'Announces each new track with the system voice. No network.',
            },
            settings: [
                {
                    key: 'enabled',
                    type: 'boolean',
                    label: { 'zh-CN': '开启报幕', en: 'Announce' },
                    description: { 'zh-CN': '关掉就完全安静。', en: 'Off keeps it silent.' },
                    defaultValue: true,
                },
                {
                    key: 'rate',
                    type: 'number',
                    label: { 'zh-CN': '语速', en: 'Speech rate' },
                    description: { 'zh-CN': '0.8 偏慢，1.2 偏快。', en: '0.8 slower, 1.2 faster.' },
                    min: 0.7,
                    max: 1.4,
                    step: 0.1,
                    defaultValue: 1,
                },
                {
                    key: 'duck',
                    type: 'boolean',
                    label: { 'zh-CN': '说话时压低音乐', en: 'Duck the music' },
                    description: {
                        'zh-CN': '念的时候把音量压到下面的值，念完还原。默认关——不压的话报幕会跟人声叠在一起。',
                        en: 'Lower the volume while speaking and restore it after. Off by default.',
                    },
                    defaultValue: false,
                },
                {
                    key: 'duckVolume',
                    type: 'number',
                    label: { 'zh-CN': '压低到（0–1）', en: 'Duck to (0–1)' },
                    description: { 'zh-CN': '默认 0.25。', en: 'Default 0.25.' },
                    min: 0.05,
                    max: 0.6,
                    step: 0.05,
                    defaultValue: 0.25,
                },
                {
                    key: 'delayMs',
                    type: 'number',
                    label: { 'zh-CN': '开口延迟（毫秒）', en: 'Delay (ms)' },
                    description: {
                        'zh-CN': '换歌后等多久才开口，留给前奏。默认 800。',
                        en: 'How long to wait after a track change. Default 800.',
                    },
                    min: 0,
                    max: 4000,
                    step: 100,
                    defaultValue: 800,
                },
            ],
        });
    } catch { /* 老宿主没有设置区也照常报幕 */ }

    const config = () => {
        const v = (() => { try { return section?.settings?.get?.() || {}; } catch { return {}; } })();
        return {
            enabled: v.enabled !== false,
            rate: Math.min(1.4, Math.max(0.7, Number(v.rate) || 1)),
            duck: v.duck === true,
            duckVolume: Math.min(0.6, Math.max(0.05, Number(v.duckVolume) || 0.25)),
            delayMs: Math.min(4000, Math.max(0, Number.isFinite(Number(v.delayMs)) ? Number(v.delayMs) : 800)),
        };
    };

    let timer = null;
    let speaking = false;
    let restoreVolume = null;

    const restore = () => {
        if (restoreVolume === null) return;
        try { folium.playback?.setVolume?.(restoreVolume); } catch { /* 还原不了就算了 */ }
        restoreVolume = null;
    };

    const announce = async (song) => {
        if (!song || speaking) return;
        const cfg = config();
        if (!cfg.enabled) return;
        speaking = true;
        const text = pick(LINES)({
            title: String(song.title || '').trim(),
            artist: String(song.artist || '').trim() || '未知歌手',
            album: String(song.album || '').trim(),
        }).replace(/\s+/g, ' ').trim();

        toast(text);

        if (cfg.duck) {
            try {
                const { volume } = folium.playback.getVolume() || {};
                if (typeof volume === 'number' && volume > cfg.duckVolume) {
                    restoreVolume = volume;
                    folium.playback.setVolume(cfg.duckVolume);
                }
            } catch { /* 没权限就不压 */ }
        }

        await speakText(text, cfg.rate);
        restore();
        speaking = false;
    };

    const onSong = (event) => {
        if (!event || !event.song) return;
        if (Date.now() - activatedAt < 3000) return; // 刚启动时的恢复不算换歌
        if (timer) { clearTimeout(timer); timer = null; }
        const cfg = config();
        timer = setTimeout(() => {
            timer = null;
            let state = 'stopped';
            try { state = folium.playback.getState().state; } catch { state = 'stopped'; }
            if (state !== 'playing') return;
            announce(event.song).catch(() => { speaking = false; restore(); });
        }, cfg.delayMs);
    };

    try {
        folium.events.on('playback.songChanged', onSong);
        folium.events.on('playback.stateChanged', (e) => {
            if (!e || e.state !== 'playing') return;
            // 从暂停接着放不算换歌，不报幕
        });
    } catch (err) {
        try { folium.log?.error?.('radio-host: 事件订阅失败', String(err?.message || err)); } catch { /* 忽略 */ }
    }

    folium.onDispose?.(() => {
        if (timer) clearTimeout(timer);
        restore();
        try { window.speechSynthesis?.cancel?.(); } catch { /* 忽略 */ }
    });

    // 调试口子：控制台里可手动试一句（不影响正常流程）
    try { window.__radioHost = { announce, config }; } catch { /* 忽略 */ }
}
