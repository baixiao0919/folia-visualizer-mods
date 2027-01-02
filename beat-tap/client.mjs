/*
 * 打拍（beat-tap）
 *
 * 播放器面板里的一个小游戏：拍点从上面落下来，在准线上接住。
 * 两种玩法：默认「方向键四轨」——箭头分 ←↓↑→ 四条轨落下，按对应方向键踩点；
 * 也可切回「单键 J」——所有拍点走中间一条道，按 J 或点画面。
 * 拍点全部来自宿主已经存下的分析结果（folium.analysis.getBeats），这里只读时间轴。
 */

const WINDOWS = [
    { id: 'perfect', label: '完美', ms: 60, score: 100 },
    { id: 'good', label: '不错', ms: 120, score: 70 },
    { id: 'ok', label: '勉强', ms: 200, score: 40 },
];

const FONT = '"Segoe UI","Microsoft YaHei","PingFang SC","Hiragino Sans GB",sans-serif';

const fmtScore = (n) => String(Math.max(0, Math.round(Number(n) || 0))).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

export default function activate(folium) {
    const toast = (t, type = 'info') => { try { folium.ui?.toast?.(t, { type }); } catch { /* 静默 */ } };

    const store = folium.storage || null;

    folium.registries?.playerPanelTabs?.register?.({
        id: 'tap',
        label: { 'zh-CN': '打拍', en: 'Beat tap' },
        icon: 'drum',
        order: 360,
        mount: (container, ctx) => {
            let disposed = false;
            let beats = null;
            // 每次读拍点都领一个序号：异步回来时序号变了，说明已经换歌，这次结果直接丢掉。
            let loadSeq = 0;
            // songIdentity 用来判断“换了没”（宿主给什么 id 就认什么）；
            // songKey 只用作最高分的存储键，宿主分析结果里带规范 key 时会换成它。
            let songIdentity = '';
            let songKey = '';

            const notes = [];
            let score = 0;
            let combo = 0;
            let maxCombo = 0;
            let hits = 0;
            let judged = 0;
            let best = 0;
            let message = '';
            let lastPos = 0;
            // 这一局是否已经结算入账（结算、换歌、卸载三处都要保证只存一次）
            let settled = false;

            // 玩法：lanes = 方向键四轨（炫舞那种上下左右），single = 老的单键 J
            const ARROWS = ['←', '↓', '↑', '→'];
            // 每条轨一个颜色（像舞团那样一眼就分得出按哪个键）
            const LANE_COLORS = [
                { line: '90,200,250', solid: '#5ac8fa' },
                { line: '72,222,160', solid: '#48d6a0' },
                { line: '178,140,250', solid: '#b28cfa' },
                { line: '250,112,132', solid: '#fa7084' },
            ];
            const LANES = ARROWS.length;
            const KEY_LANE = {
                ArrowLeft: 0, ArrowDown: 1, ArrowUp: 2, ArrowRight: 3,
                KeyA: 0, KeyS: 1, KeyW: 2, KeyD: 3,
            };
            let mode = 'lanes';
            let laneLast = [];
            let fx = [];

            container.innerHTML = '';
            const root = document.createElement('div');
            root.style.cssText = [
                'display:flex', 'flex-direction:column', 'gap:10px', 'padding:12px',
                'box-sizing:border-box', 'width:100%', 'height:100%', 'overflow:hidden',
                `font:400 13px/1.5 ${FONT}`, 'color:var(--folium-text, #f2f2f4)',
            ].join(';');

            const hud = document.createElement('div');
            hud.style.cssText = 'display:flex;align-items:baseline;gap:14px;flex-wrap:wrap';

            const scoreEl = document.createElement('div');
            scoreEl.style.cssText = 'font:700 26px/1 ' + FONT + ';font-variant-numeric:tabular-nums';
            scoreEl.textContent = '0';

            const comboEl = document.createElement('div');
            comboEl.style.cssText = 'font:600 13px/1 ' + FONT + ';opacity:.7';
            comboEl.textContent = '连击 0';

            const bestEl = document.createElement('div');
            bestEl.style.cssText = 'font:600 12px/1 ' + FONT + ';opacity:.5;margin-left:auto';
            bestEl.textContent = '最高 0';

            const accEl = document.createElement('div');
            accEl.style.cssText = 'font:600 12px/1 ' + FONT + ';opacity:.6';
            accEl.textContent = '准确率 —';

            hud.appendChild(scoreEl);
            hud.appendChild(comboEl);
            hud.appendChild(accEl);
            hud.appendChild(bestEl);

            const canvas = document.createElement('canvas');
            canvas.style.cssText = [
                'width:100%', 'flex:1 1 auto', 'min-height:220px', 'display:block',
                'border-radius:12px', 'background:rgba(255,255,255,0.04)',
                'box-shadow:inset 0 0 0 1px rgba(255,255,255,0.06)', 'cursor:pointer',
            ].join(';');

            const foot = document.createElement('div');
            foot.style.cssText = 'display:flex;align-items:center;gap:10px';

            const hint = document.createElement('div');
            hint.style.cssText = 'font-size:11px;opacity:.55;line-height:1.45';

            const modeBtn = document.createElement('button');
            modeBtn.style.cssText = [
                'flex:none', 'padding:4px 11px', 'border-radius:999px',
                'border:1px solid rgba(255,255,255,0.18)', 'background:rgba(255,255,255,0.06)',
                'color:inherit', `font:600 11px/1.4 ${FONT}`, 'cursor:pointer',
            ].join(';');

            const syncModeText = () => {
                hint.textContent = mode === 'lanes'
                    ? '箭头落到准线上时按对应方向键 ←↓↑→（WASD 也行，点那条轨也算）。判档：完美 ±60ms / 不错 ±120ms / 勉强 ±200ms。'
                    : '拍点落下时按 J（或点画面）。判档：完美 ±60ms / 不错 ±120ms / 勉强 ±200ms。';
                modeBtn.textContent = mode === 'lanes' ? '换成单键 J' : '换成方向键四轨';
            };
            syncModeText();

            foot.appendChild(modeBtn);
            foot.appendChild(hint);

            modeBtn.addEventListener('click', () => {
                mode = mode === 'lanes' ? 'single' : 'lanes';
                laneLast.length = 0;
                resetRun();
                syncModeText();
                try { void store?.set?.('mode', mode); } catch { /* 存不了就只在本轮用 */ }
            });

            root.appendChild(hud);
            root.appendChild(canvas);
            root.appendChild(foot);
            container.appendChild(root);

            const g = canvas.getContext('2d');

            /** 一首歌的稳定标识：优先宿主给的 id / trackKey，没有才退回「歌名|歌手|专辑」。 */
            const keyOf = (song) => {
                if (!song) return '';
                const id = song.id ?? song.trackKey ?? song.songId ?? null;
                if (id !== null && id !== undefined && String(id).trim()) return `id:${String(id).trim()}`;
                return `tag:${String(song.title || '').trim()}|${String(song.artist || '').trim()}|${String(song.album || '').trim()}`;
            };
            const loadBest = async (key) => {
                if (!store || !key) return 0;
                try { return Number(await store.get(`best:${key}`)) || 0; } catch { return 0; }
            };
            const saveBest = async (key, value) => {
                if (!store || !key) return;
                try { await store.set(`best:${key}`, value); } catch { /* 存不了就只在本轮用 */ }
            };

            /**
             * 把这一局的成绩按**当前 songKey** 存下来。换歌、结算、卸载都先走这里，
             * 所以面板开着自动切歌时，上一局的分数不会先被重置掉。
             */
            const flushBest = async () => {
                if (!songKey || settled || score <= best) return;
                const key = songKey;
                const value = score;
                settled = true;
                best = value;
                if (!disposed) bestEl.textContent = `最高 ${fmtScore(best)}`;
                await saveBest(key, value);
                if (!disposed) toast(`新纪录：${fmtScore(value)} 分`, 'success');
            };

            /**
             * 读某一首的拍点。seq 是这次读的序号：回来时序号变了/已经卸载，说明中途换过歌，
             * 这次结果（包括随后读出来的最高分）一律作废，不许盖掉新曲目。
             */
            const loadSong = async (key, song) => {
                const seq = (loadSeq += 1);
                const stale = () => disposed || seq !== loadSeq;
                beats = null;
                message = '';
                songIdentity = key;
                songKey = key;
                try {
                    const data = await folium.analysis?.getBeats?.(song);
                    if (stale()) return;
                    beats = data && Array.isArray(data.times) && data.times.length ? data : null;
                    // 宿主给了规范 key 就用它的，最高分按同一个 key 存，重启也能对上
                    if (beats && beats.key) songKey = `host:${String(beats.key)}`;
                    else songKey = key;
                    const loadedBest = await loadBest(songKey);
                    if (stale()) return;
                    best = loadedBest;
                    bestEl.textContent = `最高 ${fmtScore(best)}`;
                    message = beats ? '' : '这首歌还没有存下的拍点';
                } catch (err) {
                    if (stale()) return;
                    beats = null;
                    message = '读不到拍点：' + String(err?.message || err);
                }
            };

            const resetRun = () => {
                notes.length = 0;
                fx.length = 0;
                laneLast.length = 0;
                score = 0; combo = 0; maxCombo = 0; hits = 0; judged = 0;
                settled = false;
                scoreEl.textContent = '0';
                comboEl.textContent = '连击 0';
                accEl.textContent = '准确率 —';
            };

            const updateAcc = () => {
                accEl.textContent = judged > 0 ? `准确率 ${(hits / judged * 100).toFixed(1)}%` : '准确率 —';
            };

            /** 轨道中心 x（w 是画布像素宽）。 */
            const laneX = (i, w) => {
                const laneW = (w * 0.66) / LANES;
                return w / 2 + (i - (LANES - 1) / 2) * laneW;
            };

            /**
             * 每条轨用「曲目 + 拍点序号」算一个稳定的伪随机，同一首歌重开出现同样的箭头序列；
             * 连着三次同一条轨会像“按住不动”，强制换一轨。
             */
            const laneOf = (index, kind) => {
                const seed = `${songKey}#${index}${kind === 'down' ? 'd' : 'b'}`;
                let h = 2166136261;
                for (let k = 0; k < seed.length; k += 1) {
                    h ^= seed.charCodeAt(k);
                    h = Math.imul(h, 16777619);
                }
                let lane = (h >>> 0) % LANES;
                const tail = laneLast.slice(-2);
                if (tail.length === 2 && tail[0] === lane && tail[1] === lane) lane = (lane + 2) % LANES;
                laneLast.push(lane);
                if (laneLast.length > 12) laneLast.shift();
                return lane;
            };

            /** lane 为 null 时（单键模式）按最近拍点判；给了 lane 只认那条轨上的拍点。 */
            const hit = (lane = null) => {
                const pos = lastPos;
                if (!beats) return;
                let bestNote = null;
                let bestDelta = Infinity;
                for (const n of notes) {
                    if (n.judged) continue;
                    if (lane !== null && mode === 'lanes' && n.lane !== lane) continue;
                    const delta = Math.abs(n.time - pos) * 1000;
                    if (delta < bestDelta) { bestDelta = delta; bestNote = n; }
                }
                if (!bestNote || bestDelta > WINDOWS[WINDOWS.length - 1].ms) {
                    // 空敲也给一下反馈，免得以为自己按坏了
                    if (lane !== null) fx.push({ lane, at: performance.now(), tier: 'empty' });
                    return;
                }
                const tier = WINDOWS.find((w) => bestDelta <= w.ms) || WINDOWS[WINDOWS.length - 1];
                bestNote.judged = true;
                bestNote.flash = { tier: tier.id, at: performance.now() };
                judged += 1;
                hits += 1;
                combo += 1;
                maxCombo = Math.max(maxCombo, combo);
                score += tier.score + Math.min(50, combo * 2);
                scoreEl.textContent = fmtScore(score);
                comboEl.textContent = `连击 ${combo}`;
                updateAcc();
                fx.push({ lane: bestNote.lane, at: performance.now(), tier: tier.id });
            };

            const resolveSong = async () => {
                if (disposed) return;
                const playback = (() => { try { return folium.playback.getState(); } catch { return null; } })();
                const song = playback?.song || null;
                const key = keyOf(song);
                if (key === songIdentity) return;
                // 换歌：先把上一局按旧 key 入账，再清场换新曲目
                await flushBest();
                if (disposed) return;
                resetRun();
                songIdentity = key;
                songKey = key;
                best = 0;
                bestEl.textContent = '最高 0';
                if (!song) { beats = null; message = '还没有在播的歌'; return; }
                await loadSong(key, song);
            };

            const draw = () => {
                if (disposed) return;
                const dpr = Math.min(2, window.devicePixelRatio || 1);
                const rect = canvas.getBoundingClientRect();
                const w = Math.max(200, Math.round(rect.width * dpr));
                const h = Math.max(160, Math.round(rect.height * dpr));
                if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
                if (!g) return;

                const playback = (() => { try { return folium.playback.getState(); } catch { return null; } })();
                const pos = Number(playback?.position) || 0;
                lastPos = pos;

                g.clearRect(0, 0, w, h);

                const judgementY = h * 0.76;
                const pxPerSec = h * 0.34;
                const now = performance.now();
                const laneW = (w * 0.66) / LANES;

                // 四轨底纹：每轨自己一层颜色，刚按过的那一轨会亮起来
                if (mode === 'lanes') {
                    for (let i = 0; i < LANES; i += 1) {
                        const x = laneX(i, w);
                        const color = LANE_COLORS[i];
                        const lit = fx.some((f) => f.lane === i && now - f.at < 180);
                        g.fillStyle = `rgba(${color.line},${lit ? 0.20 : 0.05})`;
                        g.fillRect(x - laneW / 2 + 2 * dpr, 0, laneW - 4 * dpr, judgementY);
                        g.strokeStyle = `rgba(${color.line},${lit ? 0.55 : 0.14})`;
                        g.lineWidth = Math.max(1, dpr);
                        g.beginPath();
                        g.moveTo(x + laneW / 2, 0);
                        g.lineTo(x + laneW / 2, judgementY);
                        g.stroke();
                    }
                }

                // 准线
                g.strokeStyle = 'rgba(255,255,255,0.28)';
                g.lineWidth = Math.max(1, dpr);
                g.beginPath();
                if (mode === 'lanes') {
                    const left = laneX(0, w) - laneW / 2;
                    g.moveTo(left, judgementY);
                    g.lineTo(left + laneW * LANES, judgementY);
                } else {
                    g.moveTo(w * 0.1, judgementY);
                    g.lineTo(w * 0.9, judgementY);
                }
                g.stroke();

                // 判定线下方的方向键「键帽」：按对了整块亮色，按空只闪一圈浅光
                if (mode === 'lanes') {
                    const capW = laneW * 0.64;
                    const capH = 26 * dpr;
                    g.textAlign = 'center';
                    g.textBaseline = 'middle';
                    g.font = `700 ${Math.round(16 * dpr)}px ${FONT}`;
                    for (let i = 0; i < LANES; i += 1) {
                        const x = laneX(i, w);
                        const color = LANE_COLORS[i];
                        const recent = fx.filter((f) => f.lane === i && now - f.at < 220);
                        const lit = recent.some((f) => f.tier !== 'empty');
                        const capY = judgementY + 16 * dpr;
                        g.beginPath();
                        g.roundRect
                            ? g.roundRect(x - capW / 2, capY, capW, capH, 8 * dpr)
                            : g.rect(x - capW / 2, capY, capW, capH);
                        g.fillStyle = lit ? `rgba(${color.line},0.9)` : `rgba(${color.line},0.16)`;
                        g.fill();
                        g.lineWidth = Math.max(1, dpr);
                        g.strokeStyle = lit ? `rgba(255,255,255,0.9)` : `rgba(${color.line},0.5)`;
                        g.stroke();
                        g.fillStyle = lit ? 'rgba(20,22,30,0.95)' : `rgba(${color.line},0.9)`;
                        g.fillText(ARROWS[i], x, capY + capH / 2 + dpr);
                    }
                    g.textAlign = 'left';
                    g.textBaseline = 'alphabetic';
                }

                if (!beats) {
                    g.fillStyle = 'rgba(255,255,255,0.75)';
                    g.font = `600 ${Math.round(15 * dpr)}px ${FONT}`;
                    g.textAlign = 'center';
                    g.fillText(message || '读不到拍点', w / 2, h * 0.45);
                    g.font = `400 ${Math.round(12 * dpr)}px ${FONT}`;
                    g.fillStyle = 'rgba(255,255,255,0.45)';
                    g.fillText(message.includes('拍点') && !message.includes('读不到')
                        ? '打开智能动感模式或 automix，让宿主把这歌分析一次，回来就有了'
                        : '', w / 2, h * 0.45 + 24 * dpr);
                    g.textAlign = 'left';
                    return;
                }

                // 生成还没判过的拍点（往前看 4 秒）
                for (let i = 0; i < beats.times.length; i += 1) {
                    const t = beats.times[i];
                    if (t < pos - 1.2) continue;
                    if (t > pos + 4) break;
                    if (notes.some((x) => x.index === i)) continue;
                    notes.push({
                        index: i,
                        time: t,
                        kind: beats.kinds?.[i] === 1 ? 'down' : 'beat',
                        lane: laneOf(i, beats.kinds?.[i] === 1 ? 'down' : 'beat'),
                        judged: false,
                        flash: null,
                    });
                }

                // 漏掉的拍点算 miss
                for (const note of notes) {
                    if (!note.judged && pos - note.time > 0.24) {
                        note.judged = true;
                        judged += 1;
                        combo = 0;
                        comboEl.textContent = '连击 0';
                        updateAcc();
                        note.flash = { tier: 'miss', at: performance.now() };
                    }
                }

                for (const note of notes) {
                    const delta = note.time - pos;
                    const y = judgementY - delta * pxPerSec;
                    if (y < -60 || y > h + 60) continue;
                    const isDown = note.kind === 'down';
                    const size = (isDown ? 34 : 26) * dpr;
                    const x = mode === 'lanes' ? laneX(note.lane, w) : w / 2;
                    const alpha = note.judged ? 0.16 : 1;
                    const color = LANE_COLORS[note.lane] || LANE_COLORS[0];
                    g.globalAlpha = alpha;
                    if (mode === 'lanes') {
                        // 轨上的箭头块：底色就是这条轨的颜色，重拍外面再套一圈金边
                        if (isDown) {
                            g.strokeStyle = 'rgba(255,206,96,0.95)';
                            g.lineWidth = Math.max(2, 2.5 * dpr);
                            g.beginPath();
                            g.roundRect
                                ? g.roundRect(x - size / 2 - 3 * dpr, y - size / 2 - 3 * dpr, size + 6 * dpr, size + 6 * dpr, size * 0.4)
                                : g.rect(x - size / 2 - 3 * dpr, y - size / 2 - 3 * dpr, size + 6 * dpr, size + 6 * dpr);
                            g.stroke();
                        }
                        g.fillStyle = color.solid;
                        g.beginPath();
                        g.roundRect
                            ? g.roundRect(x - size / 2, y - size / 2, size, size, size * 0.32)
                            : g.rect(x - size / 2, y - size / 2, size, size);
                        g.fill();
                        g.fillStyle = 'rgba(18,20,28,0.92)';
                        g.font = `700 ${Math.round(size * 0.66)}px ${FONT}`;
                        g.textAlign = 'center';
                        g.textBaseline = 'middle';
                        g.fillText(ARROWS[note.lane], x, y + dpr);
                        g.textAlign = 'left';
                        g.textBaseline = 'alphabetic';
                    } else {
                        g.fillStyle = isDown ? 'rgba(255,206,96,0.96)' : 'rgba(255,255,255,0.90)';
                        g.beginPath();
                        g.roundRect
                            ? g.roundRect(x - size / 2, y - size / 2, size, size, size * 0.32)
                            : g.rect(x - size / 2, y - size / 2, size, size);
                        g.fill();
                    }
                    g.globalAlpha = 1;

                    if (note.flash) {
                        const age = (performance.now() - note.flash.at) / 700;
                        if (age < 1) {
                            g.globalAlpha = 1 - age;
                            g.font = `700 ${Math.round(15 * dpr)}px ${FONT}`;
                            g.textAlign = 'center';
                            g.fillStyle = note.flash.tier === 'miss' ? 'rgba(255,120,120,0.9)'
                                : note.flash.tier === 'perfect' ? 'rgba(140,240,180,0.95)'
                                : note.flash.tier === 'good' ? 'rgba(160,200,255,0.95)' : 'rgba(255,220,150,0.95)';
                            const text = note.flash.tier === 'miss' ? '断' : (WINDOWS.find((x) => x.id === note.flash.tier)?.label || '');
                            g.fillText(text, x, judgementY - 34 * dpr - age * 26 * dpr);
                            g.globalAlpha = 1;
                            g.textAlign = 'left';
                        } else {
                            note.flash = null;
                        }
                    }
                }

                // 命中涟漪：判对了在准线上扩一圈，空敲给一圈浅的
                for (let i = fx.length - 1; i >= 0; i -= 1) {
                    const f = fx[i];
                    const age = (now - f.at) / 420;
                    if (age >= 1) { fx.splice(i, 1); continue; }
                    const x = mode === 'lanes' ? laneX(f.lane, w) : w / 2;
                    const r = (10 + age * 34) * dpr;
                    g.globalAlpha = (1 - age) * (f.tier === 'empty' ? 0.3 : 0.9);
                    g.strokeStyle = f.tier === 'empty' ? 'rgba(255,255,255,0.8)'
                        : f.tier === 'perfect' ? 'rgba(140,240,180,1)'
                        : f.tier === 'good' ? 'rgba(160,200,255,1)' : 'rgba(255,220,150,1)';
                    g.lineWidth = Math.max(1.5, 3 * dpr * (1 - age));
                    g.beginPath();
                    g.arc(x, judgementY, r, 0, Math.PI * 2);
                    g.stroke();
                    g.globalAlpha = 1;
                }

                // 结算：歌放完，当场入账（不等面板关掉）
                const dur = Number(playback?.duration) || 0;
                if (dur > 0 && pos > dur - 0.3 && judged > 0) {
                    if (!settled) void flushBest();
                    const acc = hits / Math.max(1, judged);
                    g.fillStyle = 'rgba(0,0,0,0.55)';
                    g.fillRect(0, h * 0.32, w, h * 0.2);
                    g.fillStyle = '#fff';
                    g.font = `700 ${Math.round(16 * dpr)}px ${FONT}`;
                    g.textAlign = 'center';
                    g.fillText(`命中 ${(acc * 100).toFixed(1)}% · 最高连击 ${maxCombo} · ${fmtScore(score)} 分`, w / 2, h * 0.43);
                    g.textAlign = 'left';
                }

                // 剪掉已经远去的拍点，别让数组一直长
                while (notes.length > 400) notes.shift();
            };

            const tick = () => {
                if (disposed) return;
                resolveSong().catch(() => {});
                draw();
            };

            ctx.onFrame?.(tick);
            ctx.every?.(500, () => { resolveSong().catch(() => {}); });

            const stopKey = (ev) => {
                // 方向键既是判定键，按下时不能再让宿主拿去快进 / 后退，
                // preventDefault 只挡浏览器默认行为，宿主的监听还照跑，所以三级都要拦
                ev.preventDefault();
                ev.stopPropagation();
                ev.stopImmediatePropagation?.();
            };

            const press = (ev) => {
                if (ev && ev.type === 'keydown') {
                    // 长按的自动重复不算新的判定，按住一次只判一次
                    if (ev.repeat) {
                        if (ev.code === 'KeyJ' || KEY_LANE[ev.code] !== undefined) stopKey(ev);
                        return;
                    }
                    const lane = KEY_LANE[ev.code];
                    if (lane !== undefined) {
                        stopKey(ev);
                        hit(mode === 'lanes' ? lane : null);
                        return;
                    }
                    if (ev.code !== 'KeyJ') return;
                    stopKey(ev);
                    hit(null);
                    return;
                }
                if (ev && ev.type === 'pointerdown' && ev.button !== 0) return;
                if (mode === 'lanes') {
                    // 点哪条轨就判哪条
                    const r = canvas.getBoundingClientRect();
                    const dpr = Math.min(2, window.devicePixelRatio || 1);
                    const w = Math.max(200, Math.round(r.width * dpr));
                    const cx = (ev.clientX - r.left) * dpr;
                    let lane = 0;
                    let dist = Infinity;
                    for (let i = 0; i < LANES; i += 1) {
                        const d = Math.abs(laneX(i, w) - cx);
                        if (d < dist) { dist = d; lane = i; }
                    }
                    hit(lane);
                    return;
                }
                hit(null);
            };
            canvas.addEventListener('pointerdown', press);
            const keyHandler = (ev) => {
                if (disposed) return;
                if (document.activeElement && /input|textarea/i.test(document.activeElement.tagName)) return;
                press(ev);
            };
            window.addEventListener('keydown', keyHandler, true);
            document.addEventListener('keydown', keyHandler, true);

            // 换歌只是重新对一次曲目：同名不同歌手、快速切歌都靠 key 判断，Flush 在 resolveSong 里做
            ctx.onChange?.((() => { resolveSong().catch(() => {}); }));

            resolveSong().catch(() => {});

            (async () => {
                try {
                    const saved = await store?.get?.('mode');
                    if ((saved === 'lanes' || saved === 'single') && saved !== mode) {
                        mode = saved;
                        laneLast.length = 0;
                        syncModeText();
                    }
                } catch { /* 读不到就用默认的四轨 */ }
            })();

            return () => {
                disposed = true;
                window.removeEventListener('keydown', keyHandler, true);
                document.removeEventListener('keydown', keyHandler, true);
                // 面板关掉前把这一局入账（已经结算过的不会重复写）
                void flushBest();
            };
        },
    });
}
