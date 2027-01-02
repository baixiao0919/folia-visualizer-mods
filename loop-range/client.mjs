/*
 * A-B 循环（loop-range）
 *
 * 宿主有「单曲 / 列表 / 随机」三种循环模式，但没有「这一段反复听」。
 * 练歌、跟唱、学语言、听 solo、调视觉效果，都是同一件事：把一段掐出来反复放。
 *
 * 做法只有一件事 —— 到 B 就 seek 回 A，其他全部交给宿主。
 * 不改音频、不跑分析、不联网；区间按曲目记在本机，回来还在。
 */

const FONT = '"Segoe UI","Microsoft YaHei","PingFang SC",sans-serif';
const ACCENT = '#8fbcff';
const PANEL_WIDTH = 268;

const FIELDS = [
    {
        key: 'enabled',
        type: 'boolean',
        label: { 'zh-CN': '开启', en: 'Enabled' },
        description: { 'zh-CN': '总开关。关掉后按钮还在，但不会自动回跳。', en: 'Master switch.' },
        defaultValue: true,
    },
    {
        key: 'remember',
        type: 'boolean',
        label: { 'zh-CN': '记住每首歌的区间', en: 'Remember per song' },
        description: { 'zh-CN': '关掉的话，换歌就清空，只有当前这首有效。', en: 'Keep the range for each song.' },
        defaultValue: true,
    },
    {
        key: 'gap',
        type: 'number',
        label: { 'zh-CN': '回跳提前量（毫秒）', en: 'Rewind lead (ms)' },
        description: { 'zh-CN': '到 B 前多少毫秒就开始往回跳，用来抵消跳转延迟。80–400。', en: 'Jump back this early to hide seek latency.' },
        defaultValue: 120,
        min: 80,
        max: 400,
        step: 20,
    },
    {
        key: 'notice',
        type: 'boolean',
        label: { 'zh-CN': '循环完成时提示一下', en: 'Toast when done' },
        description: { 'zh-CN': '设了遍数并放完时弹一条提示。', en: 'Show a toast when the set repeat count finishes.' },
        defaultValue: true,
    },
];

export default function activate(folium) {
    const store = folium.storage || null;

    let section = null;
    try {
        section = folium.registries?.settingsSections?.register?.({
            id: 'loop-range',
            label: { 'zh-CN': 'A-B 循环', en: 'A-B loop' },
            description: {
                'zh-CN': '掐一段反复听：到 B 自动回 A，可按遍数自动停。',
                en: 'Loop a section: jump back from B to A, optionally for N repeats.',
            },
            settings: FIELDS,
        });
    } catch { /* 老宿主没有设置区就用默认值 */ }

    const num = (x, a, b, d) => {
        const n = Number(x);
        if (!Number.isFinite(n)) return d;
        return Math.min(b, Math.max(a, n));
    };

    const config = () => {
        const v = (() => { try { return section?.settings?.get?.() || {}; } catch { return {}; } })();
        return {
            enabled: v.enabled !== false,
            remember: v.remember !== false,
            gap: num(v.gap, 80, 400, 120) / 1000,
            notice: v.notice !== false,
        };
    };

    const toast = (t, type = 'info') => {
        if (!config().notice) return;
        try { folium.ui?.toast?.(t, { type }); } catch { /* 宿主没有 toast 就算了 */ }
    };

    const fmt = (sec) => {
        const s = Math.max(0, Number(sec) || 0);
        const m = Math.floor(s / 60);
        const r = s % 60;
        return `${m}:${r.toFixed(1).padStart(4, '0')}`;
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
            };
        } catch { return null; }
    };

    const seek = (sec) => {
        try { folium.playback.seek(Math.max(0, sec)); return true; } catch { return false; }
    };

    const keyOf = (song) => {
        if (!song) return '';
        const id = song.id ?? song.trackKey ?? song.songId ?? null;
        if (id !== null && id !== undefined && String(id).trim()) return `id:${String(id).trim()}`;
        const title = String(song.title || '').trim();
        if (!title) return '';
        return `tag:${title}|${String(song.artist || '').trim()}`;
    };

    /* ── 运行状态 ─────────────────────────────────────────────── */

    let a = null;          // 区间起点（秒）
    let b = null;          // 区间终点（秒）
    let reps = 0;          // 0 = 一直循环
    let done = 0;          // 已经回跳了几次
    let currentKey = '';
    let touchedAt = 0;      // 用户刚手动设过区间的时间，用来挡住迟到的「读取旧记录」
    let lastSeekAt = 0;
    let disposed = false;
    const painters = new Set();
    let ticker = null;

    const hasRange = () => Number.isFinite(a) && Number.isFinite(b) && b > a + 0.3;
    const paintAll = () => { painters.forEach((fn) => { try { fn(); } catch { /* 忽略 */ } }); };

    const saveRange = () => {
        if (!store || !config().remember || !currentKey) return;
        const payload = hasRange() ? { a, b } : null;
        try { void store.set(`range:${currentKey}`, payload); } catch { /* 忽略 */ }
    };

    const loadRange = async (key) => {
        a = null; b = null; reps = 0; done = 0;
        const startedAt = Date.now();
        if (!store || !config().remember || !key) { paintAll(); return; }
        try {
            const v = await store.get(`range:${key}`);
            if (disposed || key !== currentKey) return;
            // 读盘期间用户已经手动设过区间（或者设完又被这次旧结果盖掉）——直接放弃这次结果
            if (touchedAt > startedAt) { paintAll(); return; }
            if (v && Number.isFinite(Number(v.a)) && Number.isFinite(Number(v.b)) && Number(v.b) > Number(v.a) + 0.3) {
                a = Number(v.a);
                b = Number(v.b);
            }
        } catch { /* 忽略 */ }
        paintAll();
    };

    const setA = (sec) => {
        const st = readState();
        const v = Number.isFinite(Number(sec)) ? Number(sec) : (st ? st.position : 0);
        a = Math.max(0, Math.round(v * 10) / 10);
        if (Number.isFinite(b) && b <= a + 0.3) b = null;
        done = 0;
        touchedAt = Date.now();
        saveRange();
        paintAll();
        return { a, b };
    };

    const setB = (sec) => {
        const st = readState();
        const v = Number.isFinite(Number(sec)) ? Number(sec) : (st ? st.position : 0);
        b = Math.max(0, Math.round(v * 10) / 10);
        if (Number.isFinite(a) && b <= a + 0.3) a = Math.max(0, Math.round((b - 5) * 10) / 10);
        done = 0;
        touchedAt = Date.now();
        saveRange();
        paintAll();
        return { a, b };
    };

    const clearRange = (silent = false) => {
        a = null; b = null; reps = 0; done = 0;
        touchedAt = Date.now();
        saveRange();
        paintAll();
        if (!silent) toast('已清除区间', 'info');
    };

    const tick = () => {
        if (disposed) return;
        const st = readState();
        if (!st) return;
        // 换歌先跟着换区间（无论开关和有没有区间，都要跟踪当前这首）
        const key = keyOf(st.song);
        if (key && key !== currentKey) { currentKey = key; void loadRange(key); return; }
        const cfg = config();
        if (!cfg.enabled || !hasRange() || st.state !== 'playing') return;
        if (Date.now() - lastSeekAt < 350) return; // 刚跳回来，别连环触发
        if (st.position < b - cfg.gap) return;
        const nextCount = done + 1;
        if (reps > 0 && nextCount > reps) {
            const rangeText = `${fmt(a)}–${fmt(b)}`;
            const times = reps;
            clearRange(true);
            toast(`「${rangeText}」已循环 ${times} 遍`, 'success');
            return;
        }
        done = nextCount;
        lastSeekAt = Date.now();
        seek(a);
        paintAll();
    };

    /* ── 播放条按钮 + 面板 ───────────────────────────────────── */

    const buildPanel = (anchor) => {
        if (panelRef && panelWanted) {
            panelRef.style.display = 'block';
            if (!panelRef.isConnected) document.body.appendChild(panelRef);
            return;
        }
        // 跟随宿主主题（浅色主题下别硬塞一块黑玻璃）
        const bodyBg = getComputedStyle(document.body).backgroundColor || '';
        const m = bodyBg.match(/\d+(\.\d+)?/g);
        const light = m && m.length >= 3
            ? (0.2126 * Number(m[0]) + 0.7152 * Number(m[1]) + 0.0722 * Number(m[2])) > 140
            : false;
        const T = light
            ? { bg: 'rgba(252,252,253,.98)', border: 'rgba(0,0,0,.10)', text: '#1b1e24', sub: '#5b6270', faint: '#8b93a3', chipBg: 'rgba(0,0,0,.05)', chipBorder: 'rgba(0,0,0,.12)', shadow: '0 18px 44px rgba(0,0,0,.16)', infoBg: 'rgba(0,0,0,.04)', key: '#2a2f38', btnText: '#33393f' }
            : { bg: 'rgba(24,26,31,.97)', border: 'rgba(255,255,255,.10)', text: '#e9ecf2', sub: '#9aa2b1', faint: '#6f7787', chipBg: 'rgba(255,255,255,.05)', chipBorder: 'rgba(255,255,255,.12)', shadow: '0 18px 44px rgba(0,0,0,.55)', infoBg: 'rgba(255,255,255,.04)', key: '#c8d0dc', btnText: '#dfe4ee' };

        const panel = document.createElement('div');
        panel.dataset.loopRangePanel = '1';
        panel.style.cssText = [
            'position:fixed', `width:${PANEL_WIDTH}px`, 'box-sizing:border-box',
            'padding:12px 12px 10px', 'border-radius:14px',
            `background:${T.bg}`, `border:1px solid ${T.border}`,
            `box-shadow:${T.shadow}`, 'backdrop-filter:blur(16px)',
            `font-family:${FONT}`, `color:${T.text}`, 'font-size:12px',
            'z-index:2147483000', 'user-select:none', 'pointer-events:auto',
        ].join(';');

        const title = document.createElement('div');
        title.style.cssText = 'display:flex;align-items:center;justify-content:space-between;margin:0 0 10px;';
        title.innerHTML = `<span style="font:600 12.5px/1.2 ${FONT};letter-spacing:.02em;">A-B 循环</span>`;
        const closeBtn = document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.textContent = '×';
        closeBtn.style.cssText = `border:0;background:transparent;color:${T.faint};font:400 16px/1 ui-sans-serif,sans-serif;cursor:pointer;padding:2px 4px;border-radius:6px;`;
        closeBtn.onclick = () => { panelWanted = false; closePanel(); };
        title.appendChild(closeBtn);
        panel.appendChild(title);

        const row = (label) => {
            const el = document.createElement('div');
            el.style.cssText = 'display:flex;align-items:center;gap:8px;margin:8px 0;';
            const span = document.createElement('span');
            span.textContent = label;
            span.style.cssText = `flex:0 0 52px;color:${T.sub};font-size:11.5px;`;
            el.appendChild(span);
            return [el, span];
        };

        const mkBtn = (text, onClick, primary = false) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.textContent = text;
            btn.style.cssText = [
                `border:1px solid ${T.chipBorder}`, 'border-radius:8px',
                `background:${primary ? 'rgba(143,188,255,.18)' : T.chipBg}`,
                `color:${primary ? ACCENT : T.btnText}`, 'font:500 11.5px/1.5 inherit',
                'padding:4px 8px', 'cursor:pointer', 'white-space:nowrap', 'flex:0 0 auto',
            ].join(';');
            btn.onclick = onClick;
            return btn;
        };

        const [aRow, aVal] = row('起点 A');
        const aSet = mkBtn('设为当前', () => { setA(); sync(); }, true);
        const aMinus = mkBtn('−0.5', () => { if (Number.isFinite(a)) setA(Math.max(0, a - 0.5)); sync(); });
        const aPlus = mkBtn('+0.5', () => { if (Number.isFinite(a)) setA(a + 0.5); sync(); });
        aRow.append(aVal, aSet, aMinus, aPlus);
        panel.appendChild(aRow);

        const [bRow, bVal] = row('终点 B');
        const bSet = mkBtn('设为当前', () => { setB(); sync(); }, true);
        const bMinus = mkBtn('−0.5', () => { if (Number.isFinite(b)) setB(Math.max(0, b - 0.5)); sync(); });
        const bPlus = mkBtn('+0.5', () => { if (Number.isFinite(b)) setB(b + 0.5); sync(); });
        bRow.append(bVal, bSet, bMinus, bPlus);
        panel.appendChild(bRow);

        const info = document.createElement('div');
        info.style.cssText = `margin:10px 0 8px;padding:8px 10px;border-radius:9px;background:${T.infoBg};color:${T.sub};font-size:11.5px;line-height:1.5;`;
        panel.appendChild(info);

        const [repsRow] = row('循环');
        repsRow.style.cssText = 'display:block;margin:8px 0;';
        repsRow.firstChild.style.cssText = `display:block;color:${T.sub};font-size:11.5px;margin:0 0 6px;`;
        const repsWrap = document.createElement('div');
        repsWrap.style.cssText = 'display:flex;gap:6px;flex-wrap:wrap;';
        [0, 3, 5, 10].forEach((n) => {
            const chip = mkBtn(n === 0 ? '一直' : `${n} 遍`, () => { reps = n; done = 0; sync(); });
            chip.dataset.reps = String(n);
            repsWrap.appendChild(chip);
        });
        repsRow.appendChild(repsWrap);
        panel.appendChild(repsRow);

        const foot = document.createElement('div');
        foot.style.cssText = 'display:flex;gap:8px;margin-top:10px;';
        const clearBtn = mkBtn('清除区间', () => { clearRange(); sync(); });
        foot.appendChild(clearBtn);
        const hint = document.createElement('div');
        hint.textContent = '播放到 B 自动回 A';
        hint.style.cssText = `flex:1;text-align:right;color:${T.faint};font-size:10.5px;align-self:center;`;
        foot.appendChild(hint);
        panel.appendChild(foot);

        const sync = () => {
            const st = readState();
            aVal.textContent = Number.isFinite(a) ? fmt(a) : '未设';
            aVal.style.cssText = `flex:1;font-variant-numeric:tabular-nums;font:600 12px/1 ui-monospace,Consolas,monospace;color:${Number.isFinite(a) ? T.text : T.faint};`;
            bVal.textContent = Number.isFinite(b) ? fmt(b) : '未设';
            bVal.style.cssText = `flex:1;font-variant-numeric:tabular-nums;font:600 12px/1 ui-monospace,Consolas,monospace;color:${Number.isFinite(b) ? T.text : T.faint};`;
            const now = st ? fmt(st.position) : '—';
            if (hasRange()) {
                const len = b - a;
                const total = reps > 0 ? `／${reps} 遍` : '／一直';
                info.innerHTML = `<span style="color:${T.key}">区间 ${len.toFixed(1)} 秒</span>　已放 ${done} 遍${total}<br><span style="color:${T.faint}">当前 ${now}</span>`;
            } else {
                info.innerHTML = `<span style="color:${T.faint}">播到想循环的地方，点「设为当前」定 A，再往后放一点定 B。</span><br><span style="color:${T.faint}">当前 ${now}</span>`;
            }
            repsWrap.querySelectorAll('button').forEach((chip) => {
                const n = Number(chip.dataset.reps);
                const on = n === reps;
                chip.style.background = on ? 'rgba(143,188,255,.18)' : T.chipBg;
                chip.style.borderColor = on ? 'rgba(143,188,255,.5)' : T.chipBorder;
                chip.style.color = on ? ACCENT : T.btnText;
            });
        };
        sync();
        painters.add(sync);
        panel.__sync = sync;

        document.body.appendChild(panel);
        panelRef = panel;
        panelWanted = true;
        placePanel(panel, anchor);
        openPanel = { panel, cleanup: () => {} };
    };

    // 贴着触发点摆：上方放不下就放下方，没锚点就贴右下角
    const placePanel = (panel, anchor) => {
        const rect = anchor && anchor.isConnected ? anchor.getBoundingClientRect() : null;
        const height = panel.offsetHeight;
        if (rect && rect.width) {
            const maxLeft = window.innerWidth - PANEL_WIDTH - 8;
            const left = Math.min(Math.max(8, rect.left + rect.width / 2 - PANEL_WIDTH / 2), maxLeft);
            let top = rect.top - height - 12;
            if (top < 8) top = Math.min(rect.bottom + 12, window.innerHeight - height - 8);
            panel.style.left = `${Math.round(left)}px`;
            panel.style.top = `${Math.round(top)}px`;
        } else {
            panel.style.left = `${Math.round(window.innerWidth - PANEL_WIDTH - 16)}px`;
            panel.style.top = `${Math.round(Math.max(8, window.innerHeight - height - 104))}px`;
        }
    };

    // 打开面板：只开不关（关只有 × / Esc），避免"按一下开、又立刻被关掉"的错觉
    const togglePanel = (anchor) => {
        if (panelWanted && panelRef) {
            panelRef.__sync?.();
            placePanel(panelRef, anchor);
            return true;
        }
        if (panelRef) {
            panelWanted = true;
            panelRef.style.display = 'block';
            document.body.appendChild(panelRef);
            panelRef.__sync?.();
            placePanel(panelRef, anchor);
            openPanel = { panel: panelRef, cleanup: () => {} };
            return true;
        }
        buildPanel(anchor);
        return !!panelWanted;
    };

    let openPanel = null;
    let panelRef = null;
    let panelWanted = false;
    const closePanel = () => {
        panelWanted = false;
        if (openPanel) {
            openPanel.cleanup();
            openPanel = null;
        }
        if (panelRef) {
            panelRef.style.display = 'none';
            if (panelRef.isConnected) panelRef.remove();
        }
    };
    const panelSync = () => { if (panelWanted && panelRef && panelRef.__sync) panelRef.__sync(); };
    painters.add(panelSync);

    // 全局只认 Esc 关面板；点进度条、歌词、切歌都不动它
    const onEsc = (event) => { if (event.key === 'Escape' && panelWanted) closePanel(); };
    window.addEventListener('keydown', onEsc, true);

    const L = (zh, en) => ({ 'zh-CN': zh, en });
    const showPanel = () => {
        if (panelWanted && panelRef) {
            panelRef.style.display = 'block';
            if (!panelRef.isConnected) document.body.appendChild(panelRef);
            return;
        }
        if (panelRef) {
            panelWanted = true;
            panelRef.style.display = 'block';
            document.body.appendChild(panelRef);
            panelRef.__sync?.();
            placePanel(panelRef, null);
            openPanel = { panel: panelRef, cleanup: () => {} };
            return;
        }
        buildPanel(null);
    };

    try {
        folium.registries.commands.register({
            id: 'loop-range-open',
            label: L('A-B 循环：打开面板', 'A-B loop: open panel'),
            keywords: ['ab', 'a-b', 'ab循环', '循环', 'loop', '区间', 'repeat'],
            run() {
                if (!readState()?.song) return '现在没有正在播放的歌';
                showPanel();
                return hasRange() ? `A-B 循环 ${fmt(a)}–${fmt(b)}` : '播到想循环的地方，先点「设为当前」定 A 和 B';
            },
        });
        folium.registries.commands.register({
            id: 'loop-range-set-a',
            label: L('A-B 循环：把当前位置设为 A', 'A-B loop: set A at playhead'),
            keywords: ['ab', 'ab起', '起点', '起点a'],
            run() {
                if (!readState()?.song) return '现在没有正在播放的歌';
                const r = setA();
                showPanel();
                return `A = ${fmt(r.a)}`;
            },
        });
        folium.registries.commands.register({
            id: 'loop-range-set-b',
            label: L('A-B 循环：把当前位置设为 B', 'A-B loop: set B at playhead'),
            keywords: ['ab', 'ab终', '终点', '终点b'],
            run() {
                if (!readState()?.song) return '现在没有正在播放的歌';
                const r = setB();
                showPanel();
                return hasRange() ? `B = ${fmt(r.b)}，开始循环` : `B = ${fmt(r.b)}，先去定 A`;
            },
        });
        folium.registries.commands.register({
            id: 'loop-range-clear',
            label: L('A-B 循环：清除区间', 'A-B loop: clear range'),
            keywords: ['ab', '清除', '取消', 'clear'],
            run() {
                clearRange(true);
                return '已清除 A-B 区间';
            },
        });
    } catch { /* 老宿主没有命令面板就算了 */ }

    try {
        const handle = folium.registries.progressButtons.register({
            id: 'loop-range',
            slot: 'progress.trailing',
            order: 392,
            hideWhenCollapsed: true,
            mount(container, ctx) {
                let textColor = 'currentColor';
                try {
                    const colors = ctx && typeof ctx.getColors === 'function' ? ctx.getColors() : null;
                    if (colors && colors.text) textColor = colors.text;
                } catch { /* 不给颜色就继承 */ }

                const hostEl = (container.getRootNode && container.getRootNode().host) || container;
                // 播放条上有一层透明容器盖在按钮上方，必须把自己抬起来才点得到
                hostEl.style.cssText = 'position:relative;z-index:3;display:block;flex:0 0 auto;width:22px;height:22px;margin:0;pointer-events:auto;';

                const button = document.createElement('button');
                button.type = 'button';
                button.dataset.loopRangeButton = '1';
                button.style.cssText = [
                    'position:relative', 'z-index:3',
                    'display:flex', 'width:22px', 'height:22px', 'padding:0', 'box-sizing:border-box',
                    'border:1px solid rgba(160,166,178,.45)', 'border-radius:6px', 'background:transparent',
                    `color:${textColor}`, 'opacity:.85',
                    'align-items:center', 'justify-content:center',
                    'font:600 9px/1 ui-sans-serif,system-ui,sans-serif', 'letter-spacing:0',
                    'cursor:pointer', 'transition:background .15s ease,color .15s ease,border-color .15s ease,opacity .15s ease',
                    'touch-action:manipulation', '-webkit-tap-highlight-color:transparent', 'white-space:nowrap',
                ].join(';');
                button.textContent = 'AB';
                container.appendChild(button);
                button.addEventListener('mouseenter', () => {
                    if (!hasRange()) { button.style.background = 'rgba(127,127,127,.16)'; button.style.opacity = '1'; }
                });
                button.addEventListener('mouseleave', () => {
                    if (!hasRange()) { button.style.background = 'transparent'; button.style.opacity = '.85'; }
                });

                const paint = () => {
                    const active = hasRange();
                    button.setAttribute('aria-label', active ? `A-B 循环：${fmt(a)} 到 ${fmt(b)}` : 'A-B 循环');
                    button.title = active ? `A-B 循环 ${fmt(a)}–${fmt(b)}（点开面板）` : 'A-B 循环：掐一段反复听';
                    button.style.background = active ? 'rgba(143,188,255,.18)' : 'transparent';
                    button.style.borderColor = active ? 'rgba(143,188,255,.55)' : 'rgba(160,166,178,.45)';
                    button.style.color = active ? ACCENT : textColor;
                    button.style.opacity = active ? '1' : '.85';
                };
                paint();
                painters.add(paint);

                // 播放条是"悬停展开、按下就收"的，click 经常等不到——
                // 所以按下（pointerdown）就直接开面板；click 只做兜底，也只开不关。
                let lastPress = 0;
                const press = (event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    lastPress = Date.now();
                    togglePanel(button);
                };
                button.addEventListener('pointerdown', press, true);
                button.addEventListener('click', (event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    if (Date.now() - lastPress < 700) return;
                    togglePanel(button);
                });

                // 兜底：宿主会在按钮上方盖一层透明容器，按下时优先被它吃掉。
                // 这里按坐标自己判一次，落在 AB 格子里就当点了 AB。
                const onDocPointerDown = (event) => {
                    if (!button.isConnected) return;
                    const r = button.getBoundingClientRect();
                    if (!r.width || !r.height) return;
                    const { clientX: x, clientY: y } = event;
                    if (x < r.left - 1 || x > r.right + 1 || y < r.top - 1 || y > r.bottom + 1) return;
                    event.preventDefault();
                    event.stopPropagation();
                    lastPress = Date.now();
                    togglePanel(button);
                };
                window.addEventListener('pointerdown', onDocPointerDown, true);

                return () => {
                    painters.delete(paint);
                    painters.delete(panelSync);
                    window.removeEventListener('pointerdown', onDocPointerDown, true);
                    // 播放条一收（鼠标离开就收缩）会卸载这个按钮：面板不能跟着消失，
                    // 只把它的锚点换掉，挪到右下角继续留着。
                    if (panelWanted && panelRef) {
                        panelRef.style.left = `${Math.round(window.innerWidth - PANEL_WIDTH - 16)}px`;
                        panelRef.style.top = `${Math.round(Math.max(8, window.innerHeight - panelRef.offsetHeight - 104))}px`;
                    }
                    try { hostEl.remove(); } catch { /* 忽略 */ }
                };
            },
        });
        void handle;
    } catch { /* 老宿主没有进度条按钮就算了，功能仍然可用 */ }

    ticker = setInterval(tick, 150);

    // 宿主重渲染会把面板从 body 上摘掉：发现掉了就贴回右下角
    const panelKeeper = setInterval(() => {
        if (!panelWanted || !panelRef) return;
        if (panelRef.isConnected) return;
        document.body.appendChild(panelRef);
        const height = panelRef.offsetHeight;
        panelRef.style.left = `${Math.round(window.innerWidth - PANEL_WIDTH - 16)}px`;
        panelRef.style.top = `${Math.round(Math.max(8, window.innerHeight - height - 104))}px`;
    }, 400);

    try {
        folium.events?.on?.('playback.songChanged', () => {
            const key = keyOf(readState()?.song);
            if (key && key !== currentKey) { currentKey = key; void loadRange(key); }
        });
    } catch { /* 没事件就靠轮询 */ }

    try { folium.onDispose?.(() => { disposed = true; if (ticker) clearInterval(ticker); clearInterval(panelKeeper); window.removeEventListener('keydown', onEsc, true); closePanel(); }); } catch { /* 忽略 */ }

    /* ── 调试口子 ─────────────────────────────────────────────── */
    try {
        window.__loopRange = {
            config,
            state: () => ({ a, b, reps, done, active: hasRange(), key: currentKey, pos: readState()?.position ?? null }),
            setA, setB, clear: () => clearRange(true),
            setReps: (n) => { reps = Math.max(0, Math.floor(Number(n) || 0)); done = 0; paintAll(); return reps; },
            play: (from) => { if (Number.isFinite(from)) seek(from); },
            show: () => { showPanel(); return !!(panelWanted && panelRef); },
            hide: () => { closePanel(); },
            kick: () => tick(),
        };
    } catch { /* 忽略 */ }
}
