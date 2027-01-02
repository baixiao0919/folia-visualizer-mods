/*
 * 跳过片头（intro-skip）
 *
 * 宿主没有的两件小事：
 *   1) 片头跳过 —— 播客 / 有声书 / 讲座开头那段固定广告、报头，每次都要手动往后拖；
 *   2) 片尾跳过 —— 结尾那段致谢、片尾曲，播完才肯换下一首。
 * 外加一条长音频的断点续听：听到一半关了，下次打开接着听。
 *
 * 全部只调宿主的播放接口（seek / next），自己不改音频、不跑分析。
 */

const FONT = '"Segoe UI","Microsoft YaHei","PingFang SC",sans-serif';

const FIELDS = [
    {
        key: 'enabled',
        type: 'boolean',
        label: { 'zh-CN': '开启', en: 'Enabled' },
        description: { 'zh-CN': '总开关。关掉就什么都不做。', en: 'Master switch.' },
        defaultValue: true,
    },
    {
        key: 'introSeconds',
        type: 'number',
        label: { 'zh-CN': '片头跳过（秒）', en: 'Skip intro (s)' },
        description: {
            'zh-CN': '每条新开的内容，开播后自动从第 N 秒开始。0 就是关。播客那种固定 15 秒广告在这里填 15 就行。',
            en: 'Start every track at N seconds. 0 disables.',
        },
        min: 0,
        max: 180,
        step: 5,
        defaultValue: 15,
    },
    {
        key: 'outroEnabled',
        type: 'boolean',
        label: { 'zh-CN': '片尾提前切下一首', en: 'Skip outro' },
        description: {
            'zh-CN': '默认关。开了以后剩不到 N 秒就直接换下一首，不等致谢念完。单曲循环时不生效。',
            en: 'Jump to the next track N seconds before the end.',
        },
        defaultValue: false,
    },
    {
        key: 'outroSeconds',
        type: 'number',
        label: { 'zh-CN': '剩多少秒切（片尾）', en: 'Outro seconds' },
        description: { 'zh-CN': '默认 20 秒。', en: 'Default 20s.' },
        min: 3,
        max: 120,
        step: 1,
        defaultValue: 20,
    },
    {
        key: 'resumeEnabled',
        type: 'boolean',
        label: { 'zh-CN': '长音频断点续听', en: 'Resume long audio' },
        description: {
            'zh-CN': '默认开。只对够长的内容生效（见下一项），记住上次听到哪儿，下次打开接着听；短歌不记，免得每次都从中间开始。',
            en: 'Remember the position of long tracks only.',
        },
        defaultValue: true,
    },
    {
        key: 'resumeMinutes',
        type: 'number',
        label: { 'zh-CN': '多长才算长音频（分钟）', en: 'Minimum length (min)' },
        description: { 'zh-CN': '默认 10 分钟。短于这个长度的一律从头播。', en: 'Tracks shorter than this always start over.' },
        min: 1,
        max: 180,
        step: 1,
        defaultValue: 10,
    },
    {
        key: 'notice',
        type: 'boolean',
        label: { 'zh-CN': '跳的时候提示一下', en: 'Toast on skip' },
        description: { 'zh-CN': '每次跳片头 / 续听 / 切片尾弹一条小提示。', en: 'Show a toast for each action.' },
        defaultValue: true,
    },
];

export default function activate(folium) {
    const toast = (t, type = 'info') => {
        if (!config().notice) return;
        try { folium.ui?.toast?.(t, { type }); } catch { /* 宿主没有 toast 就算了 */ }
    };

    const store = folium.storage || null;

    let section = null;
    try {
        section = folium.registries?.settingsSections?.register?.({
            id: 'intro-skip',
            label: { 'zh-CN': '跳过片头', en: 'Intro skip' },
            description: {
                'zh-CN': '自动跳过固定片头、片尾，并给长音频记住听到哪儿。',
                en: 'Skips fixed intros/outros and resumes long audio.',
            },
            settings: FIELDS,
        });
    } catch { /* 老宿主没有设置区就用默认值 */ }

    const num = (x, a, b, d) => {
        const n = Number(x);
        if (!Number.isFinite(n)) return d;
        return Math.min(b, Math.max(a, n));
    };

    // 调试用：把设置临时覆盖几项（只在本次运行内生效，不写盘）
    let override = {};

    const config = () => {
        const v = (() => { try { return section?.settings?.get?.() || {}; } catch { return {}; } })();
        const base = {
            enabled: v.enabled !== false,
            introSeconds: num(v.introSeconds, 0, 180, 15),
            outroEnabled: v.outroEnabled === true,
            outroSeconds: num(v.outroSeconds, 3, 120, 20),
            resumeEnabled: v.resumeEnabled !== false,
            resumeMinutes: num(v.resumeMinutes, 1, 180, 10),
            notice: v.notice !== false,
        };
        return { ...base, ...override };
    };

    /** 一首内容的稳定标识：优先宿主给的 id / trackKey，没有才退回「歌名|歌手」。 */
    const keyOf = (song) => {
        if (!song) return '';
        const id = song.id ?? song.trackKey ?? song.songId ?? null;
        if (id !== null && id !== undefined && String(id).trim()) return `id:${String(id).trim()}`;
        const title = String(song.title || '').trim();
        if (!title) return '';
        return `tag:${title}|${String(song.artist || '').trim()}`;
    };

    const fmt = (sec) => {
        const s = Math.max(0, Math.floor(Number(sec) || 0));
        const m = Math.floor(s / 60);
        const r = s % 60;
        return `${m}:${String(r).padStart(2, '0')}`;
    };

    const readState = () => {
        try {
            const st = folium.playback?.getState?.();
            if (!st) return null;
            return {
                song: st.song || null,
                state: st.state || 'stopped',
                position: Math.max(0, Number(st.position) || 0),
                duration: Math.max(0, Number(st.duration) || 0),
                loop: (() => { try { return folium.playback.getLoopMode?.() || 'none'; } catch { return 'none'; } })(),
            };
        } catch {
            return null;
        }
    };

    const seek = (sec) => {
        try { folium.playback.seek(Math.max(0, sec)); return true; } catch { return false; }
    };

    /* ── 运行状态 ─────────────────────────────────────────────── */

    let currentKey = '';      // 当前这首的标识
    let sessionAt = 0;        // 这首开始的时间戳（Date.now）
    let decided = false;      // 片头 / 续听 是否已经处理过
    let resumeAt = 0;         // 从存储里读到的上次位置（0 = 没有）
    let resumeLoading = false;
    let resumeLoaded = false;
    let outroDone = false;
    let wasPlaying = false;   // 上一拍是不是在播，用来认出「从 0 秒重新开播」
    let lastSaveAt = 0;
    let disposed = false;
    let ticker = null;

    const loadResume = async (key) => {
        resumeLoading = true;
        resumeLoaded = false;
        resumeAt = 0;
        if (!store || !key) { resumeLoading = false; resumeLoaded = true; return; }
        try {
            const v = Number(await store.get(`pos:${key}`));
            resumeAt = Number.isFinite(v) && v > 0 ? Math.floor(v) : 0;
        } catch { resumeAt = 0; }
        if (disposed || key !== currentKey) return; // 读的过程中又换歌了，这次结果丢掉
        resumeLoading = false;
        resumeLoaded = true;
    };

    const onNewSong = (key) => {
        currentKey = key;
        sessionAt = Date.now();
        decided = false;
        outroDone = false;
        resumeAt = 0;
        resumeLoaded = false;
        void loadResume(key);
    };

    const satisfy = (st, cfg) => {
        if (!keyOf(st.song)) return;
        const pos = st.position;
        const dur = st.duration;
        const key = keyOf(st.song);
        if (key !== currentKey) onNewSong(key);
        if (decided) return;
        // 等上次位置读回来（最多也等 1.2 秒，别把开头的前奏拖太久）
        if (resumeLoading && !resumeLoaded && Date.now() - sessionAt < 1200) return;
        if (ctxWait(st)) return;
        decided = true;

        const long = dur > 0 && dur >= cfg.resumeMinutes * 60;
        if (cfg.resumeEnabled && long && resumeAt >= 60 && resumeAt <= dur - 30) {
            if (seek(resumeAt)) toast(`接着上次 ${fmt(resumeAt)} 继续`, 'success');
            return;
        }
        // 片头只在开播的头 4 秒内跳，用户自己拖回开头以后不再硬拉
        if (cfg.introSeconds > 0 && pos < cfg.introSeconds - 0.5 && Date.now() - sessionAt < 4000) {
            if (seek(cfg.introSeconds)) toast(`跳过片头 ${cfg.introSeconds} 秒`, 'info');
        }
    };

    // 状态还没到 playing（缓冲、刚切歌）时先不判定，避免在 0 秒处乱跳
    const ctxWait = (st) => st.state !== 'playing';

    const tick = () => {
        if (disposed) return;
        const cfg = config();
        if (!cfg.enabled) { decided = true; return; }
        const st = readState();
        if (!st) return;
        const key = keyOf(st.song);
        if (key && key !== currentKey) onNewSong(key);
        if (!key) return;

        // 断点续播后的「重新开播」：暂停在开头再点播放，也要当成一次新的开播，
        // 否则同一首停下再播就永远等不到片头跳过了。
        const playing = st.state === 'playing';
        if (playing && !wasPlaying && st.position < 1.5) {
            sessionAt = Date.now();
            decided = false;
            outroDone = false;
        }
        wasPlaying = playing;

        satisfy(st, cfg);

        // 片尾：剩不到 N 秒就切下一首（单曲循环时不切，尊重用户的循环）
        if (cfg.outroEnabled && !outroDone && st.state === 'playing' && st.duration > 0) {
            const left = st.duration - st.position;
            if (left > 0.4 && left <= cfg.outroSeconds && st.loop !== 'one') {
                outroDone = true;
                try {
                    folium.playback.next();
                    toast(`片尾提前 ${cfg.outroSeconds} 秒切下一首`, 'info');
                } catch { /* 切不动就算了 */ }
            }
        }

        // 记位置：每 6 秒落一次，只在「离头离尾都够远」的时候写，免得把 0 秒或结尾写进去
        if (store && Date.now() - lastSaveAt > 6000 && st.state === 'playing' && st.duration > 0) {
            lastSaveAt = Date.now();
            if (st.position > 30 && st.duration - st.position > 30) {
                const sec = Math.floor(st.position);
                void store.set(`pos:${key}`, sec).catch?.(() => {});
            }
        }
    };

    ticker = setInterval(tick, 800);

    try { folium.events?.on?.('playback.songChanged', () => { const k = keyOf(readState()?.song); if (k && k !== currentKey) onNewSong(k); }); } catch { /* 没事件就靠轮询 */ }

    try { folium.onDispose?.(() => { disposed = true; if (ticker) clearInterval(ticker); }); } catch { /* 忽略 */ }

    /* ── 调试口子（面板里能直接验） ─────────────────────────────── */
    try {
        window.__introSkip = {
            config,
            state: readState,
            keys: () => ({ currentKey, decided, resumeAt, outroDone, sessionAt, wasPlaying }),
            forget: (key) => (store ? store.set(`pos:${key || currentKey}`, 0) : null),
            clear: async () => {
                if (!store) return;
                const k = currentKey;
                if (k) await store.set(`pos:${k}`, 0);
            },
            // 验尾切 / 续听用：先把这个位置写进存储，或直接跳到某处
            seed: (sec) => (store ? store.set(`pos:${currentKey}`, Math.max(0, Math.floor(sec))) : null),
            seekTo: (sec) => { seek(sec); decided = true; return readState(); },
            set: (patch) => { override = { ...override, ...patch }; return config(); },
            kick: () => tick(),
        };
    } catch { /* 忽略 */ }
}
