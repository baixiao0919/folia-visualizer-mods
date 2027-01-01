// mods/lyric-card/index.cjs
// 主进程只做两件事：把封面取成 data URL（避免画布被跨域污染），把画好的 PNG 落盘。
// 不联网取别的任何东西，也不改任何已有文件：同名一律加序号，绝不覆盖。

'use strict';

const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');

const COVER_CACHE_MAX = 24;
const COVER_LIMIT = 12 * 1024 * 1024;

const coverCache = new Map();

const get = (url, redirects = 0) => new Promise((resolve, reject) => {
    let u;
    try { u = new URL(url); } catch { reject(new Error('封面地址不合法')); return; }
    const mod = u.protocol === 'https:' ? require('node:https') : u.protocol === 'http:' ? require('node:http') : null;
    if (!mod) { reject(new Error(`不支持的封面协议：${u.protocol}`)); return; }
    const req = mod.get(u, { headers: { 'user-agent': 'Folia lyric-card' } }, (res) => {
        const status = res.statusCode || 0;
        if (status >= 300 && status < 400 && res.headers.location && redirects < 3) {
            res.resume();
            resolve(get(new URL(res.headers.location, u).toString(), redirects + 1));
            return;
        }
        if (status !== 200) { res.resume(); reject(new Error(`封面下载失败：HTTP ${status}`)); return; }
        const chunks = [];
        let size = 0;
        res.on('data', (chunk) => {
            size += chunk.length;
            if (size > COVER_LIMIT) { req.destroy(new Error('封面太大')); return; }
            chunks.push(chunk);
        });
        res.on('end', () => {
            const buf = Buffer.concat(chunks);
            const type = String(res.headers['content-type'] || 'image/jpeg').split(';')[0];
            resolve(`data:${type};base64,${buf.toString('base64')}`);
        });
    });
    req.setTimeout(15000, () => req.destroy(new Error('封面下载超时')));
    req.on('error', reject);
});

const safeName = (raw) => {
    const s = String(raw || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim();
    return (s || '歌词卡').slice(0, 80);
};

const stamp = () => {
    const d = new Date();
    const p = (n, w = 2) => String(n).padStart(w, '0');
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
};

const uniquePath = async (dir, base) => {
    let candidate = path.join(dir, `${base}.png`);
    for (let i = 1; i < 500; i += 1) {
        try {
            await fsp.access(candidate);
            candidate = path.join(dir, `${base} (${i}).png`);
        } catch {
            return candidate;
        }
    }
    return path.join(dir, `${base} ${Date.now()}.png`);
};

const picturesDir = (api) => {
    try {
        const { app } = require('electron');
        const dir = app.getPath('pictures');
        if (dir) return path.join(dir, 'Folia 歌词卡');
    } catch { /* 拿不到就走下面的退路 */ }
    try { return path.join(api.paths.documents, 'Folia 歌词卡'); } catch { /* 再退一层 */ }
    return path.join(require('node:os').homedir(), 'Folia 歌词卡');
};

module.exports = (api) => {
    api.rpc.handle('cover', async (payload) => {
        const url = payload && typeof payload.url === 'string' ? payload.url : '';
        if (!url) return { ok: false, error: '没有封面地址' };
        if (url.startsWith('data:')) return { ok: true, dataUrl: url };
        if (coverCache.has(url)) return { ok: true, dataUrl: coverCache.get(url) };
        try {
            const dataUrl = await get(url);
            if (coverCache.size >= COVER_CACHE_MAX) coverCache.delete(coverCache.keys().next().value);
            coverCache.set(url, dataUrl);
            return { ok: true, dataUrl };
        } catch (err) {
            return { ok: false, error: String(err?.message || err) };
        }
    });

    api.rpc.handle('save', async (payload) => {
        const dataUrl = payload && typeof payload.dataUrl === 'string' ? payload.dataUrl : '';
        if (!dataUrl.startsWith('data:image/png;base64,')) return { ok: false, error: '拿到的不是 PNG 数据' };
        const base64 = dataUrl.slice('data:image/png;base64,'.length);
        let buf;
        try { buf = Buffer.from(base64, 'base64'); } catch (err) { return { ok: false, error: 'PNG 数据解码失败' }; }
        if (!buf || buf.length < 1024) return { ok: false, error: 'PNG 数据太小，可能没画出来' };

        const dir = picturesDir(api);
        try { await fsp.mkdir(dir, { recursive: true }); } catch (err) {
            return { ok: false, error: `建不了目录：${err?.message || err}` };
        }

        const name = safeName(payload && payload.name);
        const target = await uniquePath(dir, `${name} ${stamp()}`);
        try { await fsp.writeFile(target, buf); } catch (err) {
            return { ok: false, error: `写不进图片：${err?.message || err}` };
        }

        try { require('electron').shell.showItemInFolder(target); } catch { /* 定位失败不影响保存 */ }
        api.log.info('lyric-card: 已保存', target);
        return { ok: true, name: path.basename(target), path: target, bytes: buf.length };
    });
};
