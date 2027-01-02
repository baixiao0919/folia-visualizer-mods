/*
 * 跟唱打分（sing-score）
 *
 * 麦克风 → 音量 + 音高（自相关）→ 三个维度打分：出声率、跟句率、稳定度。
 * 不打绝对音准：模组拿不到这首歌的旋律曲线，硬判就是瞎编。
 */

const FONT = '"Segoe UI","Microsoft YaHei","PingFang SC",sans-serif';

const CREDIT = /^(作词|作曲|编曲|制作人|出品|录音|混音|母带|监制|发行|词|曲|演唱|和声|吉他|贝斯|鼓|键盘|弦乐|OP|SP|ISRC|版权所有|未经许可)/;

const isCredit = (text) => {
    const t = String(text || '').replace(/[[\]【】()（）\s]/g, '');
    if (!t) return true;
    if (CREDIT.test(t)) return true;
    if (/^[\d:.\-–—]+$/.test(t)) return true;
    return false;
};

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const hzToNote = (hz) => {
    if (!hz || !Number.isFinite(hz)) return null;
    const midi = Math.round(12 * Math.log2(hz / 440) + 69);
    if (midi < 24 || midi > 108) return null;
    return { midi, name: NOTE_NAMES[((midi % 12) + 12) % 12], octave: Math.floor(midi / 12) - 1 };
};

// 自相关估基频，80–1000 Hz
const detectPitch = (buf, sampleRate) => {
    const size = buf.length;
    let rms = 0;
    for (let i = 0; i < size; i += 1) rms += buf[i] * buf[i];
    rms = Math.sqrt(rms / size);
    if (rms < 0.008) return { rms, hz: 0 };
    let start = 0;
    let end = size - 1;
    for (let i = 0; i < size / 2; i += 1) if (Math.abs(buf[i]) < 0.25) { start = i; break; }
    for (let i = 1; i < size / 2; i += 1) if (Math.abs(buf[size - i]) < 0.25) { end = size - i; break; }
    const slice = buf.subarray(start, end);
    const n = slice.length;
    if (n < 64) return { rms, hz: 0 };

    const minLag = Math.max(2, Math.floor(sampleRate / 1000));
    const maxLag = Math.min(Math.floor(sampleRate / 80), n - 2);
    if (maxLag <= minLag + 2) return { rms, hz: 0 };

    const corr = new Float32Array(maxLag + 2);
    for (let lag = minLag; lag <= maxLag; lag += 1) {
        let sum = 0;
        for (let i = 0; i < n - lag; i += 1) sum += slice[i] * slice[i + lag];
        corr[lag] = sum / (n - lag);
    }
    let bestLag = -1;
    let bestVal = 0;
    for (let lag = minLag + 1; lag < maxLag; lag += 1) {
        if (corr[lag] > corr[lag - 1] && corr[lag] >= corr[lag + 1] && corr[lag] > bestVal) {
            bestVal = corr[lag];
            bestLag = lag;
        }
    }
    if (bestLag < 0 || bestVal <= 0) return { rms, hz: 0 };
    const y0 = corr[bestLag - 1] || 0;
    const y1 = corr[bestLag];
    const y2 = corr[bestLag + 1] || 0;
    const denom = 2 * (2 * y1 - y0 - y2);
    const shift = denom !== 0 ? Math.max(-0.5, Math.min(0.5, (y2 - y0) / denom)) : 0;
    const hz = sampleRate / (bestLag + shift);
    return { rms, hz: hz >= 80 && hz <= 1000 ? hz : 0 };
};

const el = (tag, css, text) => {
    const n = document.createElement(tag);
    if (css) n.style.cssText = css;
    if (text != null) n.textContent = text;
    return n;
};

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

const median = (arr) => {
    if (!arr.length) return 0;
    const s = [...arr].sort((a, b) => a - b);
    return s[Math.floor(s.length / 2)];
};

const grade = (score) => {
    if (score >= 90) return '开口即巅峰';
    if (score >= 75) return '能上麦了';
    if (score >= 60) return '唱得有模有样';
    if (score >= 40) return '跟上了半首';
    return '再来一遍';
};

export default function activate(folium) {
    const register = () => folium.registries.playerPanelTabs.register({
        id: 'sing',
        label: { 'zh-CN': '跟唱', en: 'Sing' },
        icon: 'mic',
        order: 370,
        mount(container, ctx) {
            let disposed = false;
            const root = el('div', `display:flex;flex-direction:column;gap:10px;width:100%;height:100%;box-sizing:border-box;padding:16px;font-family:${FONT};color:#fff;`);

            const head = el('div', 'display:flex;align-items:flex-end;gap:12px;');
            const scoreEl = el('div', 'font-size:52px;font-weight:800;line-height:1;letter-spacing:-1px;', '00');
            const scoreBox = el('div', 'display:flex;flex-direction:column;gap:2px;');
            const gradeEl = el('div', 'font-size:12px;opacity:.62;', '准备');
            const bestEl = el('div', 'font-size:11px;opacity:.45;', '');
            scoreBox.append(scoreEl, gradeEl, bestEl);
            const micBox = el('div', 'margin-left:auto;display:flex;flex-direction:column;align-items:flex-end;gap:4px;');
            const noteEl = el('div', 'font-size:20px;font-weight:600;opacity:.9;', '—');
            const levelEl = el('div', 'font-size:11px;opacity:.5;', '麦克风未开启');
            micBox.append(noteEl, levelEl);
            head.append(scoreBox, micBox);

            const canvas = el('canvas', 'width:100%;flex:1;min-height:110px;border-radius:12px;background:rgba(255,255,255,.05);display:block;');
            const lyricEl = el('div', 'font-size:16px;font-weight:600;text-align:center;min-height:24px;opacity:.92;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;', '');

            const foot = el('div', 'display:flex;align-items:center;gap:10px;');
            const btn = el('button', 'padding:8px 18px;border-radius:999px;border:1px solid rgba(255,255,255,.22);background:rgba(255,255,255,.12);color:#fff;font-size:13px;font-weight:600;cursor:pointer;', '开始跟唱');
            const hint = el('div', 'font-size:11px;opacity:.45;line-height:1.5;flex:1;', '戴耳机唱，外放会把歌吃进麦克风。');
            foot.append(btn, hint);

            root.append(head, canvas, lyricEl, foot);
            container.append(root);

            const ctx2d = canvas.getContext('2d');
            const state = {
                active: false,
                starting: false,
                // 每次开始领一个会话号：异步回来的每一步都先核对，过期就整条链路作废
                session: 0,
                stream: null,
                audioCtx: null,
                analyser: null,
                buf: null,
                raf: 0,
                timer: 0,
                frames: 0,
                voiced: 0,
                pitches: [],
                trace: [],
                lines: [],
                lineStats: new Map(),
                songKey: null,
                startedAt: 0,
            };

            const songOf = () => {
                try { return folium.playback.getState().song || null; } catch { return null; }
            };
            const keyOf = (song) => (song ? `${song.title || ''}|${song.artist || ''}` : '');
            const fmtSec = (s) => {
                const v = Math.max(0, Math.floor(s || 0));
                return `${Math.floor(v / 60)}:${String(v % 60).padStart(2, '0')}`;
            };

            const loadLines = async () => {
                try {
                    const raw = await folium.lyrics.getLines();
                    state.lines = (raw || [])
                        .map((l) => ({ startTime: l.startTime, endTime: l.endTime, text: String(l.fullText || '').trim() }))
                        .filter((l) => l.text && !isCredit(l.text) && Number.isFinite(l.startTime) && Number.isFinite(l.endTime) && l.endTime > l.startTime);
                } catch {
                    state.lines = [];
                }
                state.lineStats = new Map();
                state.lines.forEach((_, i) => state.lineStats.set(i, { total: 0, voiced: 0 }));
            };

            const loadBest = async () => {
                const song = songOf();
                state.songKey = keyOf(song);
                if (!state.songKey) { bestEl.textContent = ''; return; }
                try {
                    const v = await folium.storage.get(`best:${state.songKey}`);
                    bestEl.textContent = typeof v === 'number' ? `最高 ${v} · ${grade(v)}` : '';
                } catch { bestEl.textContent = ''; }
            };

            const lineIndexAt = (pos) => {
                for (let i = 0; i < state.lines.length; i += 1) {
                    const l = state.lines[i];
                    if (pos >= l.startTime - 0.15 && pos <= l.endTime + 0.15) return i;
                }
                return -1;
            };

            const computeScore = () => {
                const voicedRatio = state.frames > 0 ? state.voiced / state.frames : 0;
                let evaluated = 0;
                let hit = 0;
                state.lineStats.forEach((st) => {
                    if (st.total >= 6) {
                        evaluated += 1;
                        if (st.voiced / st.total >= 0.3) hit += 1;
                    }
                });
                const lineRate = evaluated > 0 ? hit / evaluated : null;
                let stability = 0.5;
                if (state.pitches.length >= 10) {
                    const m = median(state.pitches);
                    const dev = state.pitches.reduce((a, p) => a + Math.abs(p - m), 0) / state.pitches.length;
                    stability = clamp(1 - dev / 1.5, 0, 1);
                }
                let score;
                if (lineRate == null) score = (0.68 * voicedRatio + 0.32 * stability) * 100;
                else score = (0.5 * voicedRatio + 0.3 * lineRate + 0.2 * stability) * 100;
                return { score: Math.round(clamp(score, 0, 100)), voicedRatio, lineRate, stability };
            };

            const draw = () => {
                const dpr = window.devicePixelRatio || 1;
                const w = canvas.clientWidth;
                const h = canvas.clientHeight;
                if (!w || !h) return;
                if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
                    canvas.width = Math.round(w * dpr);
                    canvas.height = Math.round(h * dpr);
                }
                const g = ctx2d;
                g.setTransform(dpr, 0, 0, dpr, 0, 0);
                g.clearRect(0, 0, w, h);

                // 音高网格
                g.strokeStyle = 'rgba(255,255,255,.08)';
                g.lineWidth = 1;
                for (let i = 1; i < 6; i += 1) {
                    const y = (h / 6) * i;
                    g.beginPath();
                    g.moveTo(0, y);
                    g.lineTo(w, y);
                    g.stroke();
                }

                const trace = state.trace;
                if (trace.length > 1) {
                    const minM = 36;
                    const maxM = 96;
                    const toY = (m) => h - ((m - minM) / (maxM - minM)) * h;
                    g.strokeStyle = 'rgba(120,220,255,.92)';
                    g.lineWidth = 2.2;
                    g.beginPath();
                    let pen = false;
                    trace.forEach((v, i) => {
                        const x = (i / (trace.length - 1)) * w;
                        if (v == null) { pen = false; return; }
                        const y = toY(clamp(v, minM, maxM));
                        if (!pen) { g.moveTo(x, y); pen = true; } else g.lineTo(x, y);
                    });
                    g.stroke();
                }

                // 音量条
                const rms = state.lastRms || 0;
                const barW = clamp(rms * 6, 0, 1) * w;
                const grad = g.createLinearGradient(0, 0, barW, 0);
                grad.addColorStop(0, 'rgba(255,255,255,.18)');
                grad.addColorStop(1, 'rgba(255,180,90,.85)');
                g.fillStyle = grad;
                g.fillRect(0, h - 4, barW, 4);
            };

            const analyse = () => {
                if (!state.active || !state.analyser) return;
                if (state.audioCtx && state.audioCtx.state !== 'running') state.audioCtx.resume().catch(() => {});
                state.analyser.getFloatTimeDomainData(state.buf);
                const { rms, hz } = detectPitch(state.buf, state.audioCtx.sampleRate);
                state.lastRms = rms;
                const played = (() => { try { const s = folium.playback.getState(); return s && s.state === 'playing' ? s : null; } catch { return null; } })();
                const voiced = rms > (state.threshold || 0.012) && hz > 0;
                const note = hzToNote(hz);

                // 前 1.2 秒用来量环境噪声，定判定阈值（不同麦克风增益差很多）
                if (state.cal && state.cal.length < 24) {
                    state.cal.push(rms);
                    if (state.hintEl) state.hintEl.textContent = `正在校准环境噪声…（${state.cal.length}/24）先别出声`;
                    if (state.cal.length === 24) {
                        const s = [...state.cal].sort((a, b) => a - b);
                        const floor = s[Math.floor(s.length / 2)];
                        state.floor = floor;
                        state.threshold = clamp(floor * 3.5, 0.02, 0.3);
                        state.cal = null;
                        if (state.hintEl) state.hintEl.textContent = '校准好了，跟着歌词唱吧。唱完点「结束并结算」。';
                    }
                }
                if (!state.cal && rms > (state.threshold || 0.012) * 0.8) state.heard = true;
                state.ticks = (state.ticks || 0) + 1;
                if (state.ticks === 70 && !state.heard && state.hintEl) {
                    state.hintEl.textContent = `麦克风一点声音都没收到（${state.diag || '无诊断'}）：检查系统输入设备，或者把嘴再靠近点。`;
                }

                if (played) {
                    state.frames += 1;
                    if (voiced) {
                        state.voiced += 1;
                        state.pitches.push(note ? note.midi : 12 * Math.log2(hz / 440) + 69);
                        if (state.pitches.length > 600) state.pitches.shift();
                    }
                    const idx = lineIndexAt(played.position);
                    if (idx >= 0) {
                        const st = state.lineStats.get(idx);
                        if (st) {
                            st.total += 1;
                            if (voiced) st.voiced += 1;
                        }
                    }
                    const cur = idx >= 0 ? state.lines[idx] : null;
                    lyricEl.textContent = cur ? cur.text : '（间奏）';
                }

                state.trace.push(voiced && note ? 12 * Math.log2(hz / 440) + 69 : null);
                if (state.trace.length > 220) state.trace.shift();

                if (voiced) noteEl.textContent = note ? `${note.name}${note.octave} · ${hz.toFixed(0)}Hz` : `${hz.toFixed(0)}Hz`;
                else noteEl.textContent = '—';
                levelEl.textContent = `音量 ${Math.round(clamp((rms / Math.max(0.05, (state.threshold || 0.02) * 3)) * 100, 0, 100))}%`;

                const res = computeScore();
                if (state.frames < 40) {
                    scoreEl.textContent = '--';
                    gradeEl.textContent = '正在听';
                } else {
                    scoreEl.textContent = String(res.score).padStart(2, '0');
                    gradeEl.textContent = grade(res.score);
                }
            };

            const loop = () => {
                if (!state.active) return;
                draw();
                state.raf = requestAnimationFrame(loop);
            };

            /**
             * 停掉这一轮的一切：作废会话（路上所有 await 全部作废）、停音轨、关上下文、停定时器。
             * 幂等，重复调用没有副作用。
             */
            const cleanup = () => {
                state.session += 1;
                state.starting = false;
                state.active = false;
                if (state.raf) cancelAnimationFrame(state.raf);
                state.raf = 0;
                if (state.timer) clearInterval(state.timer);
                state.timer = 0;
                if (state.stream) {
                    try {
                        state.stream.getTracks().forEach((t) => { try { t.stop(); } catch { /* 忽略 */ } });
                    } catch { /* 忽略 */ }
                }
                state.stream = null;
                if (state.audioCtx) {
                    try { state.audioCtx.close().catch(() => {}); } catch { /* 忽略 */ }
                }
                state.audioCtx = null;
                state.analyser = null;
            };

            const finish = async (manual) => {
                if (!state.active && !state.starting) return;
                const res = computeScore();
                const elapsed = (Date.now() - state.startedAt) / 1000;
                const frames = state.frames;
                const song = songOf();
                const key = keyOf(song);
                cleanup();
                btn.textContent = '开始跟唱';
                hint.textContent = '戴耳机唱，外放会把歌吃进麦克风。';
                if (!manual && elapsed < 8) return;
                if (frames < 240) {
                    hint.textContent = '唱得太短（不足 5 秒），这次不记分。';
                    return;
                }
                let bestLine = '';
                if (key) {
                    try {
                        const prev = await folium.storage.get(`best:${key}`);
                        if (typeof prev !== 'number' || res.score > prev) {
                            await folium.storage.set(`best:${key}`, res.score);
                            bestLine = typeof prev === 'number' ? ` · 破了之前的 ${prev}` : ' · 首次记录';
                        }
                        if (!disposed) bestEl.textContent = `最高 ${Math.max(res.score, typeof prev === 'number' ? prev : 0)}`;
                    } catch { /* 存不了就不存 */ }
                }
                if (disposed) return;
                const parts = [`出声 ${Math.round(res.voicedRatio * 100)}%`, `跟句 ${res.lineRate == null ? '—' : Math.round(res.lineRate * 100) + '%'}`, `稳 ${Math.round(res.stability * 100)}%`];
                try {
                    folium.ui.toast(`跟唱 ${res.score} 分 · ${grade(res.score)}（${parts.join(' / ')}）${bestLine}`, { type: 'success', durationMs: 5200 });
                } catch { /* 忽略 */ }
                hint.textContent = `${res.score} 分：${parts.join(' · ')}${bestLine}`;
            };

            const start = async () => {
                if (state.active || state.starting) return;
                state.starting = true;
                const my = (state.session += 1);
                const expired = () => disposed || my !== state.session;
                btn.textContent = '结束并结算';
                hint.textContent = '正在打开麦克风…';
                try {
                    const stream = await navigator.mediaDevices.getUserMedia({
                        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
                    });
                    // 授权对话框开着的这段时间里，面板可能已经关了、或者换歌结算过了：这条流直接停掉
                    if (expired()) {
                        try { stream.getTracks().forEach((t) => { try { t.stop(); } catch { /* 忽略 */ } }); } catch { /* 忽略 */ }
                        return;
                    }
                    // 先登记，后面任何一步出错 cleanup 都能把它收走
                    state.stream = stream;
                    const ac = new (window.AudioContext || window.webkitAudioContext)();
                    state.audioCtx = ac;
                    if (ac.state === 'suspended') { try { await ac.resume(); } catch { /* 忽略 */ } }
                    if (expired()) { cleanup(); return; }

                    const src = ac.createMediaStreamSource(stream);
                    const analyser = ac.createAnalyser();
                    analyser.fftSize = 2048;
                    analyser.smoothingTimeConstant = 0.5;
                    const pre = ac.createGain();
                    pre.gain.value = 6; // 麦克风增益普遍偏低，先放大 6 倍再分析
                    const gain = ac.createGain();
                    gain.gain.value = 0; // 不把自己的声音再放出来
                    src.connect(pre);
                    pre.connect(analyser);
                    analyser.connect(gain);
                    gain.connect(ac.destination);

                    state.analyser = analyser;
                    state.buf = new Float32Array(analyser.fftSize);
                    Object.assign(state, {
                        frames: 0, voiced: 0, pitches: [], trace: [], startedAt: Date.now(),
                        heard: false, ticks: 0, cal: [], threshold: 0, floor: 0,
                    });
                    state.hintEl = hint;

                    await loadLines();
                    if (expired()) { cleanup(); return; }
                    await loadBest();
                    if (expired()) { cleanup(); return; }

                    hint.textContent = '在唱了。跟着歌词走，歌放完点「结束并结算」。';
                    try {
                        const tr = stream.getAudioTracks()[0];
                        state.diag = `设备:${tr ? tr.label.slice(0, 18) : '无'} 状态:${tr ? tr.readyState : '-'} ctx:${ac.state} ${ac.sampleRate}Hz`;
                    } catch { state.diag = ''; }

                    state.starting = false;
                    state.active = true;
                    state.timer = setInterval(() => { if (my === state.session) analyse(); }, 60);
                    loop();
                } catch (err) {
                    cleanup();
                    btn.textContent = '开始跟唱';
                    hint.textContent = `麦克风打不开：${String(err && err.message || err).slice(0, 60)}`;
                }
            };

            btn.addEventListener('click', () => {
                if (state.active) finish(true).catch(() => {});
                else start();
            });

            // 换歌自动结算并重开
            const disposers = [];
            try {
                disposers.push(folium.events.on('lyrics.loaded', () => {
                    if (!state.active) return;
                    const my = state.session;
                    loadLines()
                        .then(() => { if (!disposed && my === state.session && state.active) draw(); })
                        .catch(() => {});
                }));
                disposers.push(folium.events.on('playback.songChanged', () => {
                    if (state.active || state.starting) { finish(true).catch(() => {}); }
                    if (!disposed) loadBest().catch(() => {});
                }));
            } catch { /* 事件不可用就手动点 */ }

            Promise.all([loadLines(), loadBest()]).catch(() => {});
            draw();

            ctx.onDispose?.(() => {
                disposed = true;
                cleanup();
                disposers.forEach((d) => { try { d && d.dispose && d.dispose(); } catch { /* 忽略 */ } });
                root.remove();
            });
        },
    });

    try { return register(); } catch { return null; }
}
