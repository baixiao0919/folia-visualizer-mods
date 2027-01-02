/*
 * 升调 / 降调（key-shift）
 *
 * 只变调、不变速：把宿主播放出来的声音按半音移调，节奏和时长都不动。
 *
 * 挂点：整个应用只有一处拿播放元素建音频源（automix 的 A/B deck，正在放的歌就是其中一个），
 * 所以这里 patch 掉 AudioContext.prototype.createMediaElementSource —— 原函数拿到的源节点先接进
 * 变调节点，再把变调节点的尾巴当作「源」交还给宿主。宿主后面照常 connect，信号自然串过变调。
 *
 * 变调 DSP：双读头粒度重采样（Hann 窗交叉淡化），两条读头相隔半个颗粒，延迟在 [0, 颗粒) 里按
 * (1 - 比率) 匀速滑动，滑到边界时另一条读头正好在窗中心，所以换头听不见。0 半音时整条旁路，
 * 走原声，避免两条读头互相干涉出梳状滤波。
 */

const MIN_SEMITONE = -6;
const MAX_SEMITONE = 6;

const RING_SAMPLES = 1 << 15;
const GRAIN_SAMPLES = 2048;
const PROCESSOR_FRAMES = 1024;
const RATIO_TAU_SEC = 0.02;
const DIRECT_TAU_SEC = 0.06;

const OVERRIDE_KEY = 'overrides';
const OVERRIDE_LIMIT = 2000;

const PANEL_WIDTH = 236;
const UI_FONT = 'ui-sans-serif,system-ui,"Microsoft YaHei",sans-serif';

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

const toSemitone = (value) => {
    const number = Math.round(Number(value));
    return Number.isFinite(number) ? clamp(number, MIN_SEMITONE, MAX_SEMITONE) : 0;
};

const ratioFor = (semitone) => Math.pow(2, semitone / 12);

const labelFor = (semitone) => (semitone === 0 ? '0' : semitone > 0 ? `+${semitone}` : `−${Math.abs(semitone)}`);

const songKeyOf = (song) => {
    if (!song) return '';
    if (song.id) return `${song.source || ''}:${song.id}`;
    if (!song.title) return '';
    return `t:${song.title}\u001f${song.artist || ''}`;
};

/** 变调节点。输入接源、输出交出，尾巴之外不碰宿主的任何节点。 */
export const createShifter = (context, initialSemitone = 0) => {
    const input = context.createGain();
    const output = context.createGain();
    const processor = context.createScriptProcessor(PROCESSOR_FRAMES, 2, 2);

    const leftRing = new Float32Array(RING_SAMPLES);
    const rightRing = new Float32Array(RING_SAMPLES);
    const sampleRate = Number(context.sampleRate) || 48000;
    const ratioStep = 1 - Math.exp(-1 / (RATIO_TAU_SEC * sampleRate));
    const directStep = 1 - Math.exp(-1 / (DIRECT_TAU_SEC * sampleRate));
    const halfGrain = GRAIN_SAMPLES / 2;

    let write = 0;
    let phase = 0;
    let ratio = ratioFor(toSemitone(initialSemitone));
    let targetRatio = ratio;
    let direct = toSemitone(initialSemitone) === 0 ? 1 : 0;
    let targetDirect = direct;

    processor.onaudioprocess = (event) => {
        const sink = event.outputBuffer;
        const source = event.inputBuffer;
        const frames = sink.length;
        const inLeft = source.getChannelData(0);
        const inRight = source.numberOfChannels > 1 ? source.getChannelData(1) : inLeft;
        const outLeft = sink.getChannelData(0);
        const outRight = sink.numberOfChannels > 1 ? sink.getChannelData(1) : outLeft;

        for (let i = 0; i < frames; i += 1) {
            ratio += (targetRatio - ratio) * ratioStep;
            direct += (targetDirect - direct) * directStep;

            const sampleLeft = inLeft[i];
            const sampleRight = inRight[i];
            leftRing[write] = sampleLeft;
            rightRing[write] = sampleRight;

            // 比率 > 1（升调）时读头往前追，把延迟一点点缩短。
            phase -= ratio - 1;
            if (phase < 0) phase += GRAIN_SAMPLES;
            else if (phase >= GRAIN_SAMPLES) phase -= GRAIN_SAMPLES;

            // 等功率交叉淡化：两条读头各用半周期正弦窗（sin² + cos² = 1），换头时音量不塌也不冒。
            // 注意 B 的窗必须用回绕后的相位算，写成 cos 会在回绕点变成负值，等于把整条 B 反相一次 → 每圈一记爆音。
            const phaseB = phase + halfGrain >= GRAIN_SAMPLES ? phase + halfGrain - GRAIN_SAMPLES : phase + halfGrain;
            const weightA = Math.sin((Math.PI * phase) / GRAIN_SAMPLES);
            const weightB = Math.sin((Math.PI * phaseB) / GRAIN_SAMPLES);

            let readA = write - phase;
            if (readA < 0) readA += RING_SAMPLES;
            const baseA = readA | 0;
            const fracA = readA - baseA;
            const nextA = baseA + 1 >= RING_SAMPLES ? 0 : baseA + 1;

            let readB = write - phaseB;
            if (readB < 0) readB += RING_SAMPLES;
            const baseB = readB | 0;
            const fracB = readB - baseB;
            const nextB = baseB + 1 >= RING_SAMPLES ? 0 : baseB + 1;

            const shiftedLeft = (leftRing[baseA] + (leftRing[nextA] - leftRing[baseA]) * fracA) * weightA
                + (leftRing[baseB] + (leftRing[nextB] - leftRing[baseB]) * fracB) * weightB;
            const shiftedRight = (rightRing[baseA] + (rightRing[nextA] - rightRing[baseA]) * fracA) * weightA
                + (rightRing[baseB] + (rightRing[nextB] - rightRing[baseB]) * fracB) * weightB;

            outLeft[i] = sampleLeft * direct + shiftedLeft * (1 - direct);
            outRight[i] = sampleRight * direct + shiftedRight * (1 - direct);

            write += 1;
            if (write >= RING_SAMPLES) write = 0;
        }
    };

    input.connect(processor);
    processor.connect(output);

    let disposed = false;
    return {
        input,
        output,
        setSemitone(next) {
            const semitone = toSemitone(next);
            targetRatio = ratioFor(semitone);
            targetDirect = semitone === 0 ? 1 : 0;
        },
        dispose() {
            if (disposed) return;
            disposed = true;
            processor.onaudioprocess = null;
            try { input.disconnect(); } catch { /* 已断 */ }
            try { processor.disconnect(); } catch { /* 已断 */ }
        },
    };
};

/** 把 createMediaElementSource 换成「源 → 变调 → 尾巴」。返回还原函数，拿不到就返回 null。 */
const patchMediaSource = (onEngine) => {
    const Ctor = window.AudioContext || window.webkitAudioContext;
    const proto = Ctor && Ctor.prototype;
    if (!proto || proto.__keyShiftPatched || typeof proto.createMediaElementSource !== 'function') return null;
    const original = proto.createMediaElementSource;
    proto.createMediaElementSource = function patched(element) {
        const source = original.call(this, element);
        try {
            const engine = createShifter(this, 0);
            source.connect(engine.input);
            onEngine(engine);
            return engine.output;
        } catch (error) {
            console.warn('[key-shift] 接入变调节点失败，这次按原声播放', error);
            return source;
        }
    };
    proto.__keyShiftPatched = true;
    return () => {
        proto.createMediaElementSource = original;
        delete proto.__keyShiftPatched;
    };
};

export default function activate(folium) {
    const engines = new Set();
    const painters = new Set();
    const memory = { default: 0, overrides: {} };
    let semitone = 0;
    let currentKey = '';
    let settingsHandle = null;
    let unregisterButton = null;

    const paintAll = () => {
        painters.forEach((paint) => {
            try { paint(); } catch { /* 一个画坏不影响别的 */ }
        });
    };

    const apply = (next) => {
        const value = toSemitone(next);
        if (value !== semitone) {
            semitone = value;
            engines.forEach((engine) => engine.setSemitone(semitone));
        }
        paintAll();
    };

    const resolveFor = (key) => {
        const override = memory.overrides[key];
        if (override !== undefined) return toSemitone(override);
        return toSemitone(memory.default);
    };

    const persistOverrides = () => {
        const entries = Object.entries(memory.overrides);
        if (entries.length > OVERRIDE_LIMIT) {
            // 对象的键顺序就是写入顺序，超了只留最近的那些。
            memory.overrides = Object.fromEntries(entries.slice(entries.length - OVERRIDE_LIMIT));
        }
        Promise.resolve()
            .then(() => folium.storage.set(OVERRIDE_KEY, memory.overrides))
            .catch((error) => folium.log.warn('[key-shift] 保存每首歌的调值失败', error));
    };

    const readDefault = () => {
        try {
            const values = settingsHandle && settingsHandle.settings && settingsHandle.settings.get();
            return toSemitone(values && values.semitones);
        } catch {
            return 0;
        }
    };

    const songKeyNow = () => {
        try {
            return songKeyOf(folium.playback.getState().song);
        } catch {
            return '';
        }
    };

    const syncSong = () => {
        currentKey = songKeyNow();
        apply(resolveFor(currentKey));
    };

    const setDefault = (value) => {
        const next = toSemitone(value);
        memory.default = next;
        try { settingsHandle && settingsHandle.settings.set({ semitones: next }); } catch { /* 宿主不给写就只在本轮生效 */ }
        if (currentKey) delete memory.overrides[currentKey];
        persistOverrides();
        apply(next);
    };

    const setOverride = (value) => {
        const next = toSemitone(value);
        if (!currentKey) {
            setDefault(next);
            return;
        }
        memory.overrides[currentKey] = next;
        persistOverrides();
        apply(next);
    };

    const followDefault = () => {
        if (!currentKey) return;
        delete memory.overrides[currentKey];
        persistOverrides();
        apply(toSemitone(memory.default));
    };

    const isOverridden = () => currentKey !== '' && memory.overrides[currentKey] !== undefined;

    // —— 变调先挂上：宿主的 A/B deck 是第一次播放时才建源节点，模组启动早于它 ——
    const unpatch = patchMediaSource((engine) => {
        engines.add(engine);
        engine.setSemitone(semitone);
    });
    if (!unpatch) folium.log.warn('[key-shift] 这个宿主里没找到 createMediaElementSource，变调不生效');

    // —— 全局默认放宿主的设置里（宿主自己持久化），每首歌的覆盖放模组数据文件 ——
    try {
        settingsHandle = folium.registries?.settingsSections?.register?.({
            id: 'key-shift',
            label: { 'zh-CN': '升调降调', en: 'Key shift' },
            description: {
                'zh-CN': '播放条胶囊按钮的默认调值；单独调过的歌会记住自己的值。',
                en: 'Default key for the progress-bar button. Songs you adjust keep their own value.',
            },
            settings: [
                {
                    key: 'semitones',
                    type: 'number',
                    label: { 'zh-CN': '默认调值（半音）', en: 'Default key (semitones)' },
                    description: {
                        'zh-CN': '新歌都用这个值；已经单独调过的歌不受影响。0 是原调，负数降调。',
                        en: 'New songs start here; songs you adjusted on their own are left alone. 0 is the original key, negative shifts down.',
                    },
                    min: MIN_SEMITONE,
                    max: MAX_SEMITONE,
                    step: 1,
                    defaultValue: 0,
                },
            ],
        }) || null;
    } catch (error) {
        folium.log.warn('[key-shift] 注册设置项失败', error);
    }

    memory.default = readDefault();

    Promise.resolve()
        .then(() => folium.storage.get(OVERRIDE_KEY))
        .then((stored) => {
            if (!stored || typeof stored !== 'object') return;
            const clean = {};
            Object.entries(stored).forEach(([key, value]) => {
                const number = Number(value);
                if (Number.isFinite(number)) clean[key] = toSemitone(number);
            });
            memory.overrides = clean;
        })
        .catch((error) => folium.log.warn('[key-shift] 读取每首歌的调值失败', error))
        .then(() => syncSong());

    let unsubscribe = null;
    try {
        unsubscribe = folium.events.on('playback.songChanged', () => syncSong());
    } catch (error) {
        folium.log.warn('[key-shift] 订阅切歌事件失败', error);
    }

    let offSettings = null;
    try {
        offSettings = typeof settingsHandle?.settings?.onChange === 'function'
            ? settingsHandle.settings.onChange(() => {
                memory.default = readDefault();
                if (isOverridden()) paintAll();
                else apply(toSemitone(memory.default));
            })
            : null;
    } catch (error) {
        folium.log.warn('[key-shift] 订阅设置变化失败', error);
    }

    // —— 弹窗：脱离按钮的生命周期，播放条收起时也不跟着消失 ——
    let openPanel = null;

    const closePanel = () => {
        if (!openPanel) return;
        if (typeof openPanel.cleanup === 'function') openPanel.cleanup();
        try { openPanel.panel.remove(); } catch { /* 已移除 */ }
        if (openPanel.paint) painters.delete(openPanel.paint);
        openPanel = null;
    };

    const buildPanel = () => {
        const panel = document.createElement('div');
        panel.dataset.keyShiftPanel = '1';
        panel.style.cssText = [
            'position:fixed', 'z-index:2147483000', `width:${PANEL_WIDTH}px`, 'box-sizing:border-box',
            'padding:12px 12px 10px', 'border-radius:14px',
            'background:rgba(20,20,23,.97)', 'border:1px solid rgba(255,255,255,.12)',
            'box-shadow:0 18px 44px rgba(0,0,0,.55)', 'color:#f4f4f6',
            `font:400 12px/1.4 ${UI_FONT}`, 'backdrop-filter:blur(18px)',
            'user-select:none', 'pointer-events:auto',
        ].join(';');

        const title = document.createElement('div');
        title.style.cssText = 'display:flex;align-items:baseline;justify-content:space-between;gap:8px;margin-bottom:8px;';
        const titleText = document.createElement('span');
        titleText.textContent = '变调';
        titleText.style.cssText = `font:600 12px/1.2 ${UI_FONT};letter-spacing:.02em;`;
        const titleHint = document.createElement('span');
        titleHint.textContent = '只变调 · 不变速';
        titleHint.style.cssText = `font:400 10px/1.2 ${UI_FONT};color:rgba(244,244,246,.5);`;
        title.append(titleText, titleHint);

        const stepper = document.createElement('div');
        stepper.style.cssText = 'display:flex;align-items:center;gap:8px;';
        const minus = document.createElement('button');
        minus.type = 'button';
        minus.textContent = '−';
        const plus = document.createElement('button');
        plus.type = 'button';
        plus.textContent = '+';
        [minus, plus].forEach((button) => {
            button.style.cssText = [
                'flex:0 0 auto', 'width:30px', 'height:30px', 'border-radius:9px', 'cursor:pointer',
                'background:rgba(255,255,255,.08)', 'border:1px solid rgba(255,255,255,.1)',
                'color:#f4f4f6', `font:500 15px/1 ${UI_FONT}`, 'padding:0',
                'transition:background .15s ease',
            ].join(';');
        });

        const readout = document.createElement('div');
        readout.style.cssText = [
            'text-align:center',
            'font:600 19px/1.15 ui-monospace,SFMono-Regular,Menlo,monospace',
            'font-variant-numeric:tabular-nums', 'letter-spacing:.01em',
        ].join(';');
        const readoutUnit = document.createElement('div');
        readoutUnit.style.cssText = `font:400 10px/1.2 ${UI_FONT};color:rgba(244,244,246,.5);margin-top:2px;`;
        const readoutBox = document.createElement('div');
        readoutBox.style.cssText = 'flex:1 1 auto;';
        readoutBox.append(readout, readoutUnit);
        stepper.append(minus, readoutBox, plus);

        const slider = document.createElement('input');
        slider.type = 'range';
        slider.min = String(MIN_SEMITONE);
        slider.max = String(MAX_SEMITONE);
        slider.step = '1';
        slider.style.cssText = 'width:100%;margin:10px 0 6px;accent-color:#6ea8ff;cursor:pointer;';

        const status = document.createElement('div');
        status.style.cssText = `font:400 10px/1.35 ${UI_FONT};color:rgba(244,244,246,.55);min-height:14px;`;

        const actions = document.createElement('div');
        actions.style.cssText = 'display:flex;gap:6px;margin-top:8px;';
        const makeAction = (text) => {
            const button = document.createElement('button');
            button.type = 'button';
            button.textContent = text;
            button.style.cssText = [
                'flex:1 1 0', 'height:26px', 'border-radius:8px', 'cursor:pointer',
                'background:rgba(255,255,255,.06)', 'border:1px solid rgba(255,255,255,.1)',
                'color:rgba(244,244,246,.9)', `font:400 11px/1 ${UI_FONT}`, 'padding:0',
            ].join(';');
            return button;
        };
        const makeDefault = makeAction('设为默认');
        const follow = makeAction('跟随默认');
        actions.append(makeDefault, follow);

        panel.append(title, stepper, slider, status, actions);

        const paint = () => {
            const value = toSemitone(semitone);
            readout.textContent = labelFor(value);
            readoutUnit.textContent = value === 0 ? '原调' : '半音';
            slider.value = String(value);
            [minus, plus].forEach((button) => {
                const disabled = button === minus ? value <= MIN_SEMITONE : value >= MAX_SEMITONE;
                button.disabled = disabled;
                button.style.opacity = disabled ? '.35' : '1';
                button.style.cursor = disabled ? 'default' : 'pointer';
            });
            const canFollow = currentKey !== '' && isOverridden();
            follow.disabled = !canFollow;
            follow.style.opacity = canFollow ? '1' : '.4';
            if (!currentKey) status.textContent = `没有在放的歌：这里调的是默认 ${labelFor(memory.default)}`;
            else if (canFollow) status.textContent = `本歌单独设置，默认 ${labelFor(memory.default)}`;
            else status.textContent = `跟随默认 ${labelFor(memory.default)}`;
        };

        const bump = (delta) => setOverride(toSemitone(semitone) + delta);
        minus.addEventListener('click', () => bump(-1));
        plus.addEventListener('click', () => bump(1));
        slider.addEventListener('input', () => setOverride(Number(slider.value)));
        makeDefault.addEventListener('click', () => setDefault(toSemitone(semitone)));
        follow.addEventListener('click', () => followDefault());

        paint();
        painters.add(paint);
        document.body.appendChild(panel);
        return { panel, paint };
    };

    const openPopover = (anchor) => {
        closePanel();
        const built = buildPanel();

        const rect = anchor.getBoundingClientRect();
        const height = built.panel.offsetHeight;
        const maxLeft = window.innerWidth - PANEL_WIDTH - 8;
        const left = clamp(rect.left + rect.width / 2 - PANEL_WIDTH / 2, 8, maxLeft < 8 ? 8 : maxLeft);
        let top = rect.top - height - 16;
        if (top < 8) top = Math.min(rect.bottom + 16, window.innerHeight - height - 8);
        built.panel.style.left = `${Math.round(left)}px`;
        built.panel.style.top = `${Math.round(top)}px`;

        const onPointerDown = (event) => {
            if (openPanel && !openPanel.panel.contains(event.target) && !anchor.contains(event.target)) closePanel();
        };
        const onKeyDown = (event) => {
            if (event.key === 'Escape') closePanel();
        };
        const cleanup = () => {
            window.removeEventListener('pointerdown', onPointerDown, true);
            window.removeEventListener('keydown', onKeyDown, true);
        };
        window.addEventListener('pointerdown', onPointerDown, true);
        window.addEventListener('keydown', onKeyDown, true);

        openPanel = { panel: built.panel, paint: built.paint, cleanup };
    };

    // —— 播放条胶囊按钮 ——
    try {
        const handle = folium.registries.progressButtons.register({
            id: 'key-shift',
            slot: 'progress.trailing',
            order: 389,
            hideWhenCollapsed: true,
            mount(container, ctx) {
                let textColor = 'currentColor';
                try {
                    const colors = ctx && typeof ctx.getColors === 'function' ? ctx.getColors() : null;
                    if (colors && colors.text) textColor = colors.text;
                } catch { /* 不给颜色就继承 */ }

                const hostEl = (container.getRootNode && container.getRootNode().host) || container;
                hostEl.style.cssText = 'position:relative;display:block;flex:0 0 auto;width:22px;height:22px;margin:0;pointer-events:auto;';

                const button = document.createElement('button');
                button.type = 'button';
                button.dataset.keyShiftButton = '1';
                button.style.cssText = [
                    'position:absolute', 'left:0', 'top:0', 'display:flex',
                    'width:22px', 'height:22px', 'padding:0', 'box-sizing:border-box',
                    'border:0', 'border-radius:7px', 'background:transparent',
                    `color:${textColor}`,
                    'align-items:center', 'justify-content:center',
                    'font:600 10px/1 ui-sans-serif,system-ui,sans-serif',
                    'font-variant-numeric:tabular-nums', 'cursor:pointer',
                    'transition:background .15s ease,color .15s ease',
                    'touch-action:manipulation', '-webkit-tap-highlight-color:transparent',
                ].join(';');
                container.appendChild(button);

                const paint = () => {
                    const value = toSemitone(semitone);
                    button.textContent = labelFor(value);
                    const text = value === 0 ? '原调' : `${labelFor(value)} 半音`;
                    button.setAttribute('aria-label', `升调降调：${text}`);
                    button.title = `升调降调：${text}（只变调不变速）`;
                    button.style.background = value === 0 ? 'transparent' : 'rgba(110,168,255,.18)';
                    button.style.color = value === 0 ? textColor : '#8fbcff';
                };
                paint();
                painters.add(paint);

                button.addEventListener('click', (event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    if (openPanel) closePanel();
                    else openPopover(hostEl);
                });

                return () => {
                    painters.delete(paint);
                    button.remove();
                };
            },
        });
        unregisterButton = () => {
            try { handle?.unregister?.(); } catch { /* 宿主收尾也会清 */ }
        };
    } catch (error) {
        folium.log.error('[key-shift] 注册播放条按钮失败', error);
    }

    return () => {
        closePanel();
        try { unsubscribe && unsubscribe(); } catch { /* 忽略 */ }
        unsubscribe = null;
        try { unregisterButton && unregisterButton(); } catch { /* 忽略 */ }
        unregisterButton = null;
        engines.forEach((engine) => {
            try { engine.dispose(); } catch { /* 忽略 */ }
        });
        engines.clear();
        painters.clear();
        try { unpatch && unpatch(); } catch { /* 忽略 */ }
        try { offSettings && offSettings(); } catch { /* 忽略 */ }
        offSettings = null;
        try { settingsHandle?.unregister?.(); } catch { /* 忽略 */ }
        settingsHandle = null;
    };
}
