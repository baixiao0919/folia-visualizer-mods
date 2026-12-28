// mods/visualizer-kinetic/jizura/editor-host.js
// 装在原版编辑台页面里的一层「宿主胶水」。
//
// 原版 editor.html 是个自带播放器的完整应用（window.J）：它不知道自己被谁嵌了。
// 主程序里是把 jizura 放进同源 iframe、直接摸它的 J 对象；模组跑在别的 origin 上就摸不到，
// 所以改成「页面自己读 J，用 postMessage 跟外层对话」——注入、采集、播放联动全在这一层做，
// 外层 client 只管转发。
//
// 约定（父子都在 window.parent / window 之间，全用 '*'）：
//   收到  { source:'folia-kinetic', type:'inject', project, lrc, theme, songKey, fontFamily }
//         { type:'seek', time } | { type:'set-playing', playing } | { type:'volume', volume }
//   发出  { source:'jizura-editor-host', type:'ready' | 'snapshot' | 'user-seek' | 'toggle-play' | 'volume' }
(() => {
    'use strict';

    const HOST = 'jizura-editor-host';
    const PARENT = window.parent;

    /** 合并成一次快照的原版状态；等 J 起来之前是空壳。 */
    const state = {
        songKey: null,
        lrc: '',
        // 打开后先静默一段时间：原版启动时会自己算一遍 plan，这期间的 timing 不可信。
        collectFrom: Date.now() + 3000,
        lastSent: '',
        lastVolume: null,
        lastTime: null,
        injecting: false,
        injected: false,
    };

    const post = (message) => {
        try {
            PARENT.postMessage({ source: HOST, ...message }, '*');
        } catch { /* 父窗口已经没了 */ }
    };

    /** 原版把状态挂在 window.J 上（见 editor.html 末尾的 J.ui = S; J.uiApi = …）。 */
    const getJ = () => window.J || null;

    /** 只有 project 与 uiApi 都齐了才算「编辑台可用」。 */
    const isReady = (J) => Boolean(
        J && J.ui && J.ui.project
        && J.uiApi && typeof J.uiApi.replan === 'function' && typeof J.uiApi.syncUI === 'function'
    );

    /* ---------- 注入 ---------- */

    /** 从 LRC 里读出「行文本」，用来判断存下来的歌词换没换过。 */
    const lrcLines = (text) => String(text || '')
        .split(/\r?\n/)
        .map((line) => line.replace(/^\[[^\]]*\]/, '').trim())
        .filter(Boolean);

    /**
     * 把外层给过来的工程注进原版。
     *
     * 歌词优先用当前的（换了歌就得换词），存过的工程只提供版式参数：
     * 十二套风格、比例、分辨率、fps、fx、手动时间、配色、字体、逐字覆写、语言。
     */
    const inject = (payload) => {
        const J = getJ();
        if (!isReady(J)) return false;
        const project = payload.project || {};
        const lrc = String(payload.lrc || '');
        const savedLyrics = String(project.sourceLyrics || project.lyrics || '');

        state.injecting = true;
        try {
            // plan 不是项目参数，是引擎算出来的产物：注进去只会让原版拿旧 plan 覆盖新词。
            const { plan: _plan, ...params } = project;
            Object.assign(J.ui.project, params || {});

            // 歌词：存下来的那版和当前一致才沿用（用户可能在里面改过分行），否则用当前的。
            J.ui.project.lyrics = (savedLyrics && lrcLines(savedLyrics).join('\n') === lrcLines(lrc).join('\n'))
                ? (project.lyrics || lrc)
                : lrc;
            J.ui.project.sourceLyrics = lrc;

            const theme = payload.theme || null;
            if (!params.colors && theme) {
                J.ui.project.colors = {
                    bg: theme.backgroundColor,
                    fg: theme.primaryColor,
                    sub: theme.secondaryColor,
                    accent: theme.accentColor,
                    accentOn: true,
                    enabled: true,
                };
            }
            if (!params.fonts && payload.fontFamily) {
                J.ui.project.fonts = { display: payload.fontFamily };
            }
            if (!params.wordColors && theme && Array.isArray(theme.wordColors) && theme.wordColors.length) {
                J.ui.project.wordColors = theme.wordColors;
            }

            J.uiApi.replan();
            J.uiApi.syncUI();
            // 原版启动时字体/音频到位后会再自己 syncUI 一次，可能把刚注进去的开关显示刷回默认。
            // 这里在它之后补一次同步，保证界面显示的就是存下来的那份。
            window.setTimeout(() => {
                try { J.uiApi.syncUI(); } catch { /* 页面已关 */ }
            }, 300);

            // 原版把词写进 #lyrics 这个 textarea。值没跟上只是「歌词没替换成功」，
            // 版式参数已经注进去了 —— 照样允许采集，否则用户改的东西一个字都存不下来。
            const area = document.getElementById('lyrics');
            if (area && area.value && lrcLines(area.value).join('\n') !== lrcLines(lrc).join('\n')) {
                console.warn('[kinetic-editor] 歌词文本未替换（版式已注入，采集继续）');
            }
            // 不让它自己播：时间轴由外层（Folia 播放器）驱动。
            J.uiApi.pause?.();
            state.injected = true;
            state.collectFrom = Date.now() + 1500;
            return true;
        } catch (error) {
            console.warn('[kinetic-editor] 注入工程失败', error);
            state.injecting = false;
            return false;
        }
    };

    /* ---------- 采集 ---------- */

    const pick = (project, keys) => {
        const out = {};
        for (const key of keys) {
            if (project[key] !== undefined) out[key] = project[key];
        }
        return out;
    };

    // 部件开关全部采集：它们决定 J.plan 抽哪些部件，漏掉一个，重启后按工程重算就会丢设置。
    // themeId 是「一键生成」的主题下拉（不指定 / 文字PV / 和风 …），unify / typeset 也是面板上的勾选。
    const SNAPSHOT_KEYS = [
        'lyrics', 'sourceLyrics', 'style', 'seed', 'aspect', 'res', 'fps',
        'fx', 'timing', 'colors', 'fonts', 'wordColors', 'overrides', 'lang',
        'extra', 'wa', 'typo', 'kinetic', 'horror', 'extra2', 'unify', 'typeset', 'themeId',
        // JIZURA 0.14 新增：画面与音频淡出（末行时长 lastDur / 末尾余韵 tailFixed 在 timing 里，随 timing 一起存）
        'fadeOut',
        // 「全局特效」勾选：决定上面这些是跨歌沿用还是各歌各存
        'globalFx',
    ];

    /** 开关类字段的「当前值」：工程里没有这个键（老存档）就按界面同一套规则推一次。 */
    const switchValues = (J, project) => {
        const out = {};
        const sets = Array.isArray(J.SET_ORDER) ? J.SET_ORDER : ['horror', 'typo', 'kinetic', 'extra2'];
        for (const set of sets) {
            out[set] = project[set] !== undefined
                ? project[set] === true
                : (typeof J.setOn === 'function' ? Boolean(J.setOn(project, set)) : undefined);
        }
        out.extra = project.extra === true;
        out.wa = project.wa !== false;
        out.unify = project.unify === true;
        out.typeset = project.typeset === true;
        return out;
    };

    const collect = () => {
        const J = getJ();
        if (!isReady(J) || !state.injected || Date.now() < state.collectFrom) return;
        try {
            const project = J.ui.project;
            const snapshot = pick(project, SNAPSHOT_KEYS);
            // 老工程里没有开关字段时也要落一次盘，否则「第一次进来改了、关掉再进来」会退回默认。
            const switches = switchValues(J, project);
            for (const key of Object.keys(switches)) {
                if (snapshot[key] === undefined && switches[key] !== undefined) snapshot[key] = switches[key];
            }
            if (snapshot.themeId === undefined) snapshot.themeId = project.themeId || null;
            const plan = J.ui.plan || null;
            const payload = { songKey: state.songKey, project: snapshot, plan };
            const signature = JSON.stringify([snapshot, plan]);
            if (signature === state.lastSent) return;
            state.lastSent = signature;
            post({ type: 'snapshot', ...payload });
        } catch (error) {
            console.warn('[kinetic-editor] 采集工程失败', error);
        }
    };

    /* ---------- 与控制条联动 ---------- */

    /** 原版播放键：点了不让自己播，交给外层播放器。 */
    const bindTransport = () => {
        const button = document.getElementById('btnPlay');
        if (!button || button.dataset.foliaBound) return;
        button.dataset.foliaBound = '1';
        button.addEventListener('click', (event) => {
            event.preventDefault();
            event.stopImmediatePropagation();
            post({ type: 'toggle-play' });
        }, true);
    };

    /** 暂停时进度被拖动（原版时间跳了，外层没推过）→ 让外层去 seek。 */
    const watchTime = () => {
        const J = getJ();
        const t = J?.ui?.t;
        if (typeof t !== 'number' || !Number.isFinite(t)) return;
        const previous = state.lastTime;
        state.lastTime = t;
        if (!state.injected || state.injecting) return;
        if (J?.ui?.playing) return; // 播放中由外层喂时间，跳变是它推的
        if (previous === null) return;
        if (Math.abs(t - previous) > 1) post({ type: 'user-seek', time: t });
    };

    /** 原版音量控件 → 外层播放器音量。 */
    const watchVolume = () => {
        const volume = getJ()?.ui?.volume;
        if (typeof volume !== 'number' || !Number.isFinite(volume)) return;
        const clamped = Math.min(1, Math.max(0, volume));
        if (state.lastVolume !== null && Math.abs(clamped - state.lastVolume) <= 0.02) return;
        state.lastVolume = clamped;
        if (state.injected) post({ type: 'volume', volume: clamped });
    };

    /* ---------- 与外层对话 ---------- */

    window.addEventListener('message', (event) => {
        const data = event.data;
        if (!data || data.source !== 'folia-kinetic') return;
        const J = getJ();
        if (data.type === 'auto') {
            // 外层点「一键生成」：按钮就在这一页里，自己点，点不到就回执让它别干等。
            const button = document.getElementById('btnOmakaseBig');
            if (!button || button.disabled) {
                post({ type: 'auto-miss' });
                return;
            }
            try {
                button.click();
            } catch (error) {
                console.warn('[kinetic-editor] 一键生成点击失败', error);
                post({ type: 'auto-miss' });
            }
            return;
        }
        if (data.type === 'inject') {
            state.songKey = data.songKey ?? null;
            state.lrc = String(data.lrc || '');
            // 注入前先把歌词与时间归零，免得上一首的残局被当成这一首的初始状态存下来。
            state.lastTime = null;
            // 引擎还没起完就重试：原来注入失败就彻底不采集了，用户改了也不会存。
            let tries = 0;
            const attempt = () => {
                if (inject(data)) return;
                tries += 1;
                if (tries >= 6) {
                    console.warn('[kinetic-editor] 注入多次失败，编辑台的改动可能不会保存');
                    return;
                }
                window.setTimeout(attempt, 400);
            };
            attempt();
            return;
        }
        if (!isReady(J)) return;
        try {
            if (data.type === 'seek' && Number.isFinite(data.time)) {
                state.lastTime = data.time;
                J.uiApi.seek?.(Math.max(0, data.time));
                return;
            }
            if (data.type === 'set-playing') {
                J.uiApi.pause?.();
                const button = document.getElementById('btnPlay');
                if (button) {
                    button.textContent = data.playing ? '❚❚' : '▶';
                    button.setAttribute('aria-label', data.playing ? '一時停止' : '再生');
                }
                return;
            }
            if (data.type === 'volume' && Number.isFinite(data.volume)) {
                state.lastVolume = Math.min(1, Math.max(0, data.volume));
            }
        } catch (error) {
            console.warn('[kinetic-editor] 响应外层指令失败', data.type, error);
        }
    });

    /* ---------- Esc / 左右缘滑动：转成消息让外层关台 ---------- */

    // 页面装在 sandbox="allow-scripts" 的 iframe 里，键盘与触摸都出不了这层；
    // 外层不再碰本页的 document，所以这两个手势在这里识别、postMessage 出去。
    const isEsc = (event) => event.key === 'Escape' || event.key === 'Esc' || event.code === 'Escape' || event.keyCode === 27;
    window.addEventListener('keydown', (event) => {
        if (!isEsc(event)) return;
        event.preventDefault();
        event.stopPropagation();
        post({ type: 'escape' });
    }, true);

    const EDGE = 28;
    let swipe = null;
    const onSwipeStart = (event) => {
        const point = event.touches && event.touches[0];
        if (!point) return;
        const width = document.documentElement.clientWidth || window.innerWidth;
        // 起手点在左缘 → 往右划；在右缘 → 往左划。
        if (point.clientX <= EDGE) {
            swipe = { x: point.clientX, y: point.clientY, at: Date.now(), side: 'left' };
        } else if (point.clientX >= width - EDGE) {
            swipe = { x: point.clientX, y: point.clientY, at: Date.now(), side: 'right' };
        } else {
            swipe = null;
        }
    };
    const onSwipeMove = (event) => {
        if (!swipe) return;
        const point = event.touches && event.touches[0];
        if (!point) return;
        const dx = point.clientX - swipe.x;
        const dy = Math.abs(point.clientY - swipe.y);
        const elapsed = Date.now() - swipe.at;
        const inward = swipe.side === 'left' ? dx > 64 : dx < -64;
        if (inward && dy < 70 && elapsed < 900) {
            swipe = null;
            post({ type: 'swipe' });
        } else if (dy > 90 || elapsed > 900 || (swipe.side === 'left' ? dx < -30 : dx > 30)) {
            swipe = null;
        }
    };
    const onSwipeEnd = () => { swipe = null; };
    document.addEventListener('touchstart', onSwipeStart, { passive: true, capture: true });
    document.addEventListener('touchmove', onSwipeMove, { passive: true, capture: true });
    document.addEventListener('touchend', onSwipeEnd, { passive: true, capture: true });
    document.addEventListener('touchcancel', onSwipeEnd, { passive: true, capture: true });

    /* ---------- 起来 ---------- */

    let announced = false;
    const boot = () => {
        const J = getJ();
        if (!isReady(J)) return false;
        bindTransport();
        if (!announced) {
            announced = true;
            post({ type: 'ready' });
        }
        return true;
    };

    // 原版是同步启动的，但引擎与字体随后才填满 project；按 [200,600,1400,2600]ms 追几次。
    const delays = [200, 600, 1400, 2600];
    let attempt = 0;
    const retry = () => {
        if (boot()) return;
        if (attempt >= delays.length) {
            console.warn('[kinetic-editor] 编辑台迟迟没就绪，编辑可能不可用');
            return;
        }
        window.setTimeout(retry, delays[attempt]);
        attempt += 1;
    };
    if (document.readyState === 'complete' || document.readyState === 'interactive') {
        retry();
    } else {
        document.addEventListener('DOMContentLoaded', retry);
    }

    // 原版内部还会自己慢慢展开（字体、音频、plan），所以采集与联动都按固定拍子跑。
    window.setInterval(collect, 500);
    window.setInterval(watchTime, 300);
    window.setInterval(watchVolume, 400);
})();
