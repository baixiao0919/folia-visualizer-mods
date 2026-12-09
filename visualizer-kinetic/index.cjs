// mods/visualizer-kinetic/index.cjs
// 主入口：让导出变成「先选路径、再开始编码、编完直接落盘」。
//
// 操作台在 sandbox iframe 里，showSaveFilePicker 必抛 SecurityError，所以页面把
// 「保存到文件」那条路关掉，并在点「导出 MP4」时先向这里要一个路径（rpc: pick-save-path）。
// 用户选好之后记下来；编码期间 client 把字节分片交上来（rpc: export-write），
// 这里用流式写直接落到那个路径 —— 不碰宿主的下载会话，也不在内存里攒整个文件。

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { app, dialog, BrowserWindow } = require('electron');

const fsp = fs.promises;

/** 编辑台会导出的三种文件。 */
const EXPORT_FILE = /\.(mp4|zip|wav)$/i;

/** 选好路径后多久没等到写入就作废（编码中途取消 / 失败时会剩下）。 */
const PENDING_TTL_MS = 30 * 60 * 1000;

const filtersFor = (ext) => {
    if (ext === '.mp4') return [{ name: 'MP4 视频', extensions: ['mp4'] }];
    if (ext === '.zip') return [{ name: 'PNG 序列（ZIP）', extensions: ['zip'] }];
    if (ext === '.wav') return [{ name: 'WAV 音频', extensions: ['wav'] }];
    return [];
};

const exists = (file) => fsp.access(file).then(() => true).catch(() => false);

/** @param {import('../folium').FoliumMainApi} api */
module.exports = function activate(api) {
    const log = (level, ...args) => {
        try {
            const fn = api && api.log && api.log[level];
            if (typeof fn === 'function') fn.call(api.log, ...args);
        } catch { /* 忽略 */ }
    };

    /** 上次存到哪，下次保存框从这里开始。记在模组自己的数据目录里，不写 userData 根。 */
    const dirFile = () => {
        try { return path.join(api.storage.paths.data, 'last-export-dir.json'); } catch { return null; }
    };
    let lastDir = null;
    let dirLoaded = false;
    const loadDir = async () => {
        if (dirLoaded) return;
        dirLoaded = true;
        const file = dirFile();
        if (!file) return;
        try {
            const kept = String(JSON.parse(await fsp.readFile(file, 'utf8')).dir || '');
            if (kept && await exists(kept)) lastDir = kept;
        } catch { /* 还没有记录，第一次会落到视频目录 */ }
    };
    const rememberDir = async (dir) => {
        const file = dirFile();
        if (!file) return;
        try { await fsp.writeFile(file, JSON.stringify({ dir })); } catch { /* 记不住就每次回到视频目录 */ }
    };
    loadDir();

    /** 用户已经选好、还没等来写的落点。 */
    let pending = null;
    /** 最近一次真写成功的文件：模组用它核对「完成」是不是真的。 */
    let lastSaved = null;

    const pickOwner = () => {
        const windows = BrowserWindow.getAllWindows().filter((w) => w && !w.isDestroyed());
        return windows.find((w) => w.isVisible()) || windows[0] || undefined;
    };

    // 页面拿不到歌名时会退回 jizura.mp4，直接回车就把上一部片覆盖掉。默认名先让开已存在的文件。
    const uniqueIn = async (dir, fileName) => {
        const extension = path.extname(fileName);
        const base = path.basename(fileName, extension);
        let candidate = path.join(dir, fileName);
        for (let i = 2; await exists(candidate) && i < 500; i += 1) {
            candidate = path.join(dir, `${base} (${i})${extension}`);
        }
        return candidate;
    };

    const fresh = (ext) => pending && Date.now() - pending.at <= PENDING_TTL_MS && pending.ext === ext;

    /** 播放条上的「一键导出」走这条：沿用上次的目录；还没选过就交回页面弹保存框。 */
    api.rpc.handle('auto-save-path', async (payload) => {
        await loadDir();
        const name = (payload && typeof payload.name === 'string' && payload.name.trim()) || 'jizura.mp4';
        const ext = path.extname(name).toLowerCase() || '.mp4';
        // 第一次导出不替用户决定落点：返回空路径，页面会弹一次保存框，选完记住目录，之后才静默沿用。
        if (!lastDir) {
            log('info', '首次导出：没有记住的目录，先弹保存框');
            return { path: null };
        }
        let target = null;
        try {
            target = await uniqueIn(lastDir, name);
        } catch { return { path: null }; }
        pending = { path: target, at: Date.now(), ext };
        log('info', `导出落点（直接保存）：${target}`);
        return { path: target };
    });

    api.rpc.handle('last-saved', async () => lastSaved);

    api.rpc.handle('pick-save-path', async (payload) => {
        await loadDir();
        const name = (payload && typeof payload.name === 'string' && payload.name.trim()) || 'jizura.mp4';
        const ext = path.extname(name).toLowerCase() || '.mp4';
        let defaultPath = name;
        try {
            defaultPath = await uniqueIn(lastDir || app.getPath('videos'), name);
        } catch { defaultPath = name; }

        const result = await dialog.showSaveDialog(pickOwner(), {
            title: '保存导出的文件',
            defaultPath,
            filters: filtersFor(ext),
            properties: ['showOverwriteConfirmation', 'createDirectory'],
        });
        if (result.canceled || !result.filePath) {
            log('info', '保存框取消');
            return { path: null };
        }
        lastDir = path.dirname(result.filePath);
        await rememberDir(lastDir);
        pending = { path: result.filePath, at: Date.now(), ext };
        log('info', `导出落点（选择保存）：${result.filePath}`);
        return { path: result.filePath };
    });

    /* ---- 分片落盘：编码结果由 client 一段段交上来，这里流式写 ---- */

    /** 当前正在写的文件；同一时间只允许一个导出（和播放条按钮一致）。 */
    let sink = null;

    const closeSink = async (remove) => {
        const current = sink;
        sink = null;
        if (!current) return null;
        try { await current.handle.close(); } catch { /* 已经关了 */ }
        if (remove) {
            try { await fsp.unlink(current.path); } catch { /* 没写成就没有文件 */ }
        }
        return current;
    };

    /** 没有登记过落点（旧版操作台直接下载）：这里补一次保存框，行为与旧流程一致。 */
    const askForTarget = async (name, ext) => {
        await loadDir();
        let defaultPath = name;
        try { defaultPath = await uniqueIn(lastDir || app.getPath('videos'), name); } catch { defaultPath = name; }
        const result = await dialog.showSaveDialog(pickOwner(), {
            title: '保存导出的文件',
            defaultPath,
            filters: filtersFor(ext),
            properties: ['showOverwriteConfirmation', 'createDirectory'],
        });
        if (result.canceled || !result.filePath) return null;
        lastDir = path.dirname(result.filePath);
        await rememberDir(lastDir);
        return result.filePath;
    };

    api.rpc.handle('export-open', async (payload) => {
        const name = (payload && typeof payload.name === 'string' && payload.name.trim()) || 'jizura.mp4';
        const ext = path.extname(name).toLowerCase() || '.mp4';
        if (!EXPORT_FILE.test(name)) return { ok: false, error: 'unsupported-type' };

        await closeSink(true);
        let target = fresh(ext) ? pending.path : null;
        if (!target) target = await askForTarget(path.basename(name), ext);
        if (!target) return { ok: false, error: 'cancelled' };

        try {
            const handle = await fsp.open(target, 'w');
            sink = {
                id: String((payload && payload.id) || ''),
                path: target,
                handle,
                bytes: 0,
                name: path.basename(target),
            };
            pending = null;
            log('info', `导出开始：${target}`);
            return { ok: true, path: target, name: sink.name };
        } catch (error) {
            log('warn', '导出打不开文件', error);
            return { ok: false, error: String((error && error.message) || error) };
        }
    });

    api.rpc.handle('export-write', async (payload) => {
        if (!sink || !payload || String(payload.id || '') !== sink.id) return { ok: false, error: 'no-sink' };
        const b64 = String(payload.b64 || '');
        if (!b64) return { ok: true };
        try {
            const buf = Buffer.from(b64, 'base64');
            await sink.handle.write(buf);
            sink.bytes += buf.length;
            return { ok: true, bytes: sink.bytes };
        } catch (error) {
            log('warn', '导出写盘失败', error);
            await closeSink(true);
            return { ok: false, error: String((error && error.message) || error) };
        }
    });

    api.rpc.handle('export-end', async (payload) => {
        if (!sink || !payload || String(payload.id || '') !== sink.id) return { ok: false, error: 'no-sink' };
        const current = await closeSink(false);
        if (!current) return { ok: false, error: 'no-sink' };
        let size = current.bytes;
        try { size = (await fsp.stat(current.path)).size; } catch { /* 用累加的字节数 */ }
        lastSaved = { path: current.path, size, at: Date.now() };
        lastDir = path.dirname(current.path);
        await rememberDir(lastDir);
        log('info', `导出写入 ${current.path}（${size} 字节）`);
        return { ok: true, path: current.path, name: current.name, size };
    });

    api.rpc.handle('export-abort', async (payload) => {
        if (sink && payload && String(payload.id || '') && String(payload.id) !== sink.id) {
            return { ok: false, error: 'no-sink' };
        }
        const current = await closeSink(true);
        log('info', current ? `导出取消，已丢弃 ${current.path}` : '导出取消');
        return { ok: true };
    });

    /* 模组停用 / 重载：把没写完的文件收掉，别留半截。 */
    if (typeof api.onDispose === 'function') {
        api.onDispose(() => { closeSink(true); });
    }

    log('info', `visualizer-kinetic ${api.manifest.version}：导出先选路径，编完直接落盘`);
};
