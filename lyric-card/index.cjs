// mods/lyric-card/index.cjs
// 主进程做两件事：按严格规则把公开 HTTPS 封面取成 data URL（画布不被跨域污染），把画好的 PNG 落盘。
// 取封面只接受公开 HTTPS 图片：逐跳核验（协议、主机名、解析到的 IP 都不能是内网/回环）、
// 限制类型、大小与超时，最多跳 3 次；落盘一律独占创建，不覆盖任何已有文件。

'use strict';

const fs = require('node:fs');
const fsp = fs.promises;
const net = require('node:net');
const path = require('node:path');
const https = require('node:https');
const dns = require('node:dns').promises;

const COVER_CACHE_MAX = 24;
const COVER_LIMIT = 12 * 1024 * 1024;
const COVER_TIMEOUT_MS = 15000;
const MAX_HOPS = 3;
const MAX_ATTEMPTS = 500;

const coverCache = new Map();

/** 私有/保留地址一律不收：内网 https 服务、回环、链路本地、CGNAT、组播、ULA。 */
const isPrivateAddress = (ip) => {
    const family = net.isIP(ip);
    if (family === 4) {
        const [a, b] = ip.split('.').map(Number);
        if (a === 0 || a === 10 || a === 127) return true;
        if (a === 169 && b === 254) return true;
        if (a === 172 && b >= 16 && b <= 31) return true;
        if (a === 192 && b === 168) return true;
        if (a === 100 && b >= 64 && b <= 127) return true;
        if (a >= 224) return true;
        return false;
    }
    if (family === 6) {
        const v = ip.toLowerCase();
        if (v === '::' || v === '::1') return true;
        if (v.startsWith('::ffff:')) return isPrivateAddress(v.slice(7));
        if (v.startsWith('fe80') || v.startsWith('fc') || v.startsWith('fd')) return true;
        return false;
    }
    // 不是合法 IP：当作不可信
    return true;
};

/**
 * 逐跳校验的封面下载。
 * 每个跳转都重新走一遍完整校验（协议 + 主机名 + DNS 结果），并用校验过的地址连接，
 * 不让 DNS 在连接时再解析成别的（内网）地址。
 */
const fetchCover = async (rawUrl, hop = 0) => {
    if (hop > MAX_HOPS) throw new Error('封面重定向太多');
    let u;
    try { u = new URL(String(rawUrl)); } catch { throw new Error('封面地址不合法'); }
    if (u.protocol !== 'https:') throw new Error(`只接受 HTTPS 封面：${u.protocol}`);
    if (u.username || u.password) throw new Error('封面地址里不该带账号');
    const host = u.hostname;
    if (!host.includes('.') || /(^|\.)(localhost|local|internal|lan|home|arpa)$/i.test(host)) {
        throw new Error('封面地址不是公开主机名');
    }

    const resolved = await dns.lookup(host, { all: true });
    if (!resolved.length) throw new Error('封面主机解析不到地址');
    if (resolved.some((entry) => isPrivateAddress(entry.address))) throw new Error('封面地址指向内网');
    const pinned = resolved[0].address;

    return new Promise((resolve, reject) => {
        const req = https.request({
            protocol: 'https:',
            hostname: host,
            port: u.port || 443,
            path: `${u.pathname}${u.search || ''}`,
            method: 'GET',
            servername: host,
            headers: { 'user-agent': 'Folia lyric-card', accept: 'image/*' },
            // 用已经核验过的地址连接，避免二次解析（node 会以 (host, opts, cb) 调用，且可能带 all:true）
            lookup: (...args) => {
                const callback = args[args.length - 1];
                const opts = args.length > 2 ? args[1] : {};
                const family = net.isIP(pinned) === 6 ? 6 : 4;
                if (opts && opts.all) callback(null, [{ address: pinned, family }]);
                else callback(null, pinned, family);
            },
        }, (res) => {
            const status = res.statusCode || 0;
            if (status >= 300 && status < 400 && res.headers.location) {
                res.resume();
                let next;
                try { next = new URL(res.headers.location, u).toString(); } catch { reject(new Error('重定向地址不合法')); return; }
                resolve(fetchCover(next, hop + 1));
                return;
            }
            if (status === 401 || status === 403) { res.resume(); reject(new Error(`封面需要授权，跳过：HTTP ${status}`)); return; }
            if (status !== 200) { res.resume(); reject(new Error(`封面下载失败：HTTP ${status}`)); return; }

            const type = String(res.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
            if (!/^image\/[a-z0-9.+-]+$/.test(type)) { res.resume(); reject(new Error(`不是图片：${type || '未知类型'}`)); return; }
            const declared = Number(res.headers['content-length']);
            if (Number.isFinite(declared) && declared > COVER_LIMIT) { res.resume(); reject(new Error('封面太大')); return; }

            const chunks = [];
            let size = 0;
            res.on('data', (chunk) => {
                size += chunk.length;
                if (size > COVER_LIMIT) { req.destroy(new Error('封面太大')); return; }
                chunks.push(chunk);
            });
            res.on('end', () => resolve(`data:${type};base64,${Buffer.concat(chunks).toString('base64')}`));
            res.on('error', reject);
        });
        req.setTimeout(COVER_TIMEOUT_MS, () => req.destroy(new Error('封面下载超时')));
        req.on('error', reject);
        req.end();
    });
};

const safeName = (raw) => {
    const s = String(raw || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim();
    return (s || '歌词卡').slice(0, 80);
};

const stamp = () => {
    const d = new Date();
    const p = (n, w = 2) => String(n).padStart(w, '0');
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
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

/**
 * 独占创建：以 `wx` 打开，文件已存在就是 EEXIST，换下一个名字重试。
 * 先查再写有个时间窗，这里没有——两下连点保存也不会互相覆盖。
 */
const writeExclusive = async (dir, base, buf) => {
    for (let i = 0; i < MAX_ATTEMPTS; i += 1) {
        const name = i === 0 ? `${base}.png` : `${base} (${i}).png`;
        const target = path.join(dir, name);
        try {
            await fsp.writeFile(target, buf, { flag: 'wx' });
            return target;
        } catch (err) {
            if (err && err.code === 'EEXIST') continue;
            throw err;
        }
    }
    throw new Error('同名文件太多，换个歌名再存');
};

module.exports = (api) => {
    api.rpc.handle('cover', async (payload) => {
        const url = payload && typeof payload.url === 'string' ? payload.url.trim() : '';
        if (!url) return { ok: false, error: '没有封面地址' };
        if (url.startsWith('data:')) return { ok: true, dataUrl: url };
        if (coverCache.has(url)) return { ok: true, dataUrl: coverCache.get(url) };
        try {
            const dataUrl = await fetchCover(url);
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

        const base = `${safeName(payload && payload.name)} ${stamp()}`;
        let target;
        try {
            target = await writeExclusive(dir, base, buf);
        } catch (err) {
            return { ok: false, error: `写不进图片：${err?.message || err}` };
        }

        try { require('electron').shell.showItemInFolder(target); } catch { /* 定位失败不影响保存 */ }
        api.log.info('lyric-card: 已保存', target);
        return { ok: true, name: path.basename(target), path: target, bytes: buf.length };
    });
};
