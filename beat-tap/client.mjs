/*
 * 打拍（beat-tap）
 *
 * 播放器面板里的一个小游戏：拍点从上面落下来，在准线上按 J 接住。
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

            hud.appendChild(scoreEl);
            hud.appendChild(comboEl);
            hud.appendChild(bestEl);

            const canvas = document.createElement('canvas');
            canvas.style.cssText = [
                'width:100%', 'flex:1 1 auto', 'min-height:220px', 'display:block',
                'border-radius:12px', 'background:rgba(255,255,255,0.04)',
                'box-shadow:inset 0 0 0 1px rgba(255,255,255,0.06)', 'cursor:pointer',
            ].join(';');

            const hint = document.createElement('div');
            hint.style.cssText = 'font-size:11px;opacity:.55;line-height:1.45';
            hint.textContent = '拍点落下时按 J（或点画面）。判档：完美 ±60ms / 不错 ±120ms / 勉强 ±200ms。';

            root.appendChild(hud);
            root.appendChild(canvas);
            root.appendChild(hint);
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
                score = 0; combo = 0; maxCombo = 0; hits = 0; judged = 0;
                settled = false;
                scoreEl.textContent = '0';
                comboEl.textContent = '连击 0';
            };

            const hit = () => {
                const pos = lastPos;
                if (!beats) return;
                // 找最近的一个还没判过的拍点
                let bestIdx = -1;
                let bestDelta = Infinity;
                for (let i = 0; i < beats.times.length; i += 1) {
                    const n = notes.find((x) => x.index === i && !x.judged);
                    if (!n) continue;
                    const delta = Math.abs(n.time - pos) * 1000;
                    if (delta < bestDelta) { bestDelta = delta; bestIdx = i; }
                }
                if (bestIdx < 0 || bestDelta > WINDOWS[WINDOWS.length - 1].ms) return;
                const note = notes.find((x) => x.index === bestIdx);
                if (!note) return;
                const tier = WINDOWS.find((w) => bestDelta <= w.ms) || WINDOWS[WINDOWS.length - 1];
                note.judged = true;
                judged += 1;
                hits += 1;
                combo += 1;
                maxCombo = Math.max(maxCombo, combo);
                score += tier.score + Math.min(50, combo * 2);
                scoreEl.textContent = fmtScore(score);
                comboEl.textContent = `连击 ${combo}`;
                note.flash = { tier: tier.id, at: performance.now() };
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

                const judgementY = h * 0.78;
                const pxPerSec = h * 0.36;

                // 准线
                g.strokeStyle = 'rgba(255,255,255,0.28)';
                g.lineWidth = Math.max(1, dpr);
                g.beginPath();
                g.moveTo(w * 0.1, judgementY);
                g.lineTo(w * 0.9, judgementY);
                g.stroke();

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
                        note.flash = { tier: 'miss', at: performance.now() };
                    }
                }

                for (const note of notes) {
                    const delta = note.time - pos;
                    const y = judgementY - delta * pxPerSec;
                    if (y < -40 || y > h + 40) continue;
                    const isDown = note.kind === 'down';
                    const size = (isDown ? 26 : 18) * dpr;
                    const alpha = note.judged ? 0.22 : 1;
                    g.globalAlpha = alpha;
                    g.fillStyle = isDown ? 'rgba(255,214,120,0.95)' : 'rgba(255,255,255,0.92)';
                    g.beginPath();
                    g.roundRect
                        ? g.roundRect(w / 2 - size / 2, y - size / 2, size, size, size * 0.3)
                        : g.rect(w / 2 - size / 2, y - size / 2, size, size);
                    g.fill();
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
                            g.fillText(text, w / 2, judgementY - 34 * dpr - age * 26 * dpr);
                            g.globalAlpha = 1;
                            g.textAlign = 'left';
                        } else {
                            note.flash = null;
                        }
                    }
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

            const press = (ev) => {
                if (ev && ev.type === 'keydown') {
                    if (ev.code !== 'KeyJ') return;
                    // 长按的自动重复不算新的判定，按住一次只判一次
                    if (ev.repeat) { ev.preventDefault(); return; }
                    ev.preventDefault();
                }
                if (ev && ev.type === 'pointerdown' && ev.button !== 0) return;
                hit();
            };
            canvas.addEventListener('pointerdown', press);
            const keyHandler = (ev) => {
                if (disposed) return;
                if (document.activeElement && /input|textarea/i.test(document.activeElement.tagName)) return;
                press(ev);
            };
            window.addEventListener('keydown', keyHandler);

            // 换歌只是重新对一次曲目：同名不同歌手、快速切歌都靠 key 判断，Flush 在 resolveSong 里做
            ctx.onChange?.((() => { resolveSong().catch(() => {}); }));

            resolveSong().catch(() => {});

            return () => {
                disposed = true;
                window.removeEventListener('keydown', keyHandler);
                // 面板关掉前把这一局入账（已经结算过的不会重复写）
                void flushBest();
            };
        },
    });
}
