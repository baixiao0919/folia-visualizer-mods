// mods/visualizer-kinetic/index.cjs
// 主入口：让导出变成「先选路径、再开始编码、编完直接落盘」。
//
// 操作台在 sandbox iframe 里，showSaveFilePicker 必抛 SecurityError，所以页面把
// 「保存到文件」那条路关掉，并在点「导出 MP4」时先向这里要一个路径（rpc: pick-save-path）。
// 用户选好之后记下来；等编码结束、页面发起 <a download> 时，will-download 直接
// setSavePath 到那个路径，不再弹第二次框，也不拦下载（拦下来再放行会把 blob 下载取消）。

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { app, dialog, BrowserWindow, session } = require('electron');

/** 编辑台会导出的三种文件。 */
const EXPORT_FILE = /\.(mp4|zip|wav)$/i;

/** 选好路径后多久没等到下载就作废（编码中途取消 / 失败时会剩下）。 */
const PENDING_TTL_MS = 30 * 60 * 1000;

let logPath = null;
const trace = (message) => {
    try {
        if (!logPath) logPath = path.join(app.getPath('userData'), 'kinetic-export.log');
        fs.appendFileSync(logPath, `[${new Date().toISOString()}] ${message}\n`);
    } catch { /* 日志失败不影响导出 */ }
};

const filtersFor = (ext) => {
    if (ext === '.mp4') return [{ name: 'MP4 视频', extensions: ['mp4'] }];
    if (ext === '.zip') return [{ name: 'PNG 序列（ZIP）', extensions: ['zip'] }];
    if (ext === '.wav') return [{ name: 'WAV 音频', extensions: ['wav'] }];
    return [];
};

/** @param {import('../folium').FoliumMainApi} api */
module.exports = function activate(api) {
    const log = (level, ...args) => {
        try {
            const fn = api && api.log && api.log[level];
            if (typeof fn === 'function') fn.call(api.log, ...args);
        } catch { /* 忽略 */ }
    };

    /** 上一次存到哪，下次保存框从这里开始。 */
    let lastDir = null;
    /** 用户已经选好、还没等来下载的落点。 */
    let pending = null;
    /** 最近一次真写成功的文件：模组用它核对「完成」是不是真的。 */
    let lastSaved = null;

    const dirFile = () => path.join(app.getPath('userData'), 'kinetic-export-dir.txt');
    const rememberDir = (dir) => {
        try { fs.writeFileSync(dirFile(), dir); } catch { /* 记不住就每次回到视频目录 */ }
    };
    try {
        const kept = fs.readFileSync(dirFile(), 'utf8').trim();
        if (kept && fs.existsSync(kept)) lastDir = kept;
    } catch { /* 还没有记录 */ }

    const pickOwner = () => {
        const windows = BrowserWindow.getAllWindows().filter((w) => w && !w.isDestroyed());
        return windows.find((w) => w.isVisible()) || windows[0] || undefined;
    };

    // 页面拿不到歌名时会退回 jizura.mp4，直接回车就把上一部片覆盖掉。默认名先让开已存在的文件。
    const uniqueIn = (dir, fileName) => {
        const extension = path.extname(fileName);
        const base = path.basename(fileName, extension);
        let candidate = path.join(dir, fileName);
        for (let i = 2; fs.existsSync(candidate) && i < 500; i += 1) {
            candidate = path.join(dir, `${base} (${i})${extension}`);
        }
        return candidate;
    };

    /** 播放条上的「一键导出」走这条：直接落到上次的目录，不打断用户。 */
    api.rpc.handle('auto-save-path', async (payload) => {
        const name = (payload && typeof payload.name === 'string' && payload.name.trim()) || 'jizura.mp4';
        const ext = path.extname(name).toLowerCase() || '.mp4';
        let target = null;
        try {
            target = uniqueIn(lastDir || app.getPath('videos'), name);
        } catch { return { path: null }; }
        pending = { path: target, at: Date.now(), ext };
        trace(`auto: ${target}`);
        return { path: target };
    });

    api.rpc.handle('last-saved', async () => lastSaved);

    api.rpc.handle('pick-save-path', async (payload) => {
        const name = (payload && typeof payload.name === 'string' && payload.name.trim()) || 'jizura.mp4';
        const ext = path.extname(name).toLowerCase() || '.mp4';
        let defaultPath = name;
        try {
            defaultPath = uniqueIn(lastDir || app.getPath('videos'), name);
        } catch { defaultPath = name; }

        const result = await dialog.showSaveDialog(pickOwner(), {
            title: '保存导出的文件',
            defaultPath,
            filters: filtersFor(ext),
            properties: ['showOverwriteConfirmation', 'createDirectory'],
        });
        if (result.canceled || !result.filePath) {
            trace('pick: cancelled');
            return { path: null };
        }
        lastDir = path.dirname(result.filePath);
        pending = { path: result.filePath, at: Date.now(), ext };
        trace(`pick: ${result.filePath}`);
        return { path: result.filePath };
    });

    session.defaultSession.on('will-download', (event, item) => {
        let url = '';
        try { url = item.getURL() || ''; } catch { url = ''; }
        if (!url.startsWith('blob:')) return;          // 只碰编辑台自己 createObjectURL 出来的

        let filename = '';
        try { filename = item.getFilename() || ''; } catch { filename = ''; }
        if (!EXPORT_FILE.test(filename)) return;

        if (pending && Date.now() - pending.at <= PENDING_TTL_MS && pending.ext === path.extname(filename).toLowerCase()) {
            // 路径早就选好了：直接写到那儿，不再弹框。
            item.setSavePath(pending.path);
            trace(`save direct: ${pending.path}`);
            pending = null;
        } else {
            // 没有登记路径（别的入口或旧流程）：退回系统保存框，默认落到视频目录。
            pending = null;
            const ext = path.extname(filename).toLowerCase();
            try {
                item.setSaveDialogOptions({
                    title: '保存导出的文件',
                    defaultPath: uniqueIn(lastDir || app.getPath('videos'), filename),
                    filters: filtersFor(ext),
                });
            } catch { /* 老版本没有这个方法就交给默认保存框 */ }
            trace(`will-download (ask) name=${filename}`);
        }

        item.once('done', (_event, state) => {
            let saved = '';
            try { saved = item.getSavePath(); } catch { saved = ''; }
            trace(`done state=${state} saved=${saved}`);
            if (state === 'completed' && saved) {
                lastDir = path.dirname(saved);
                rememberDir(lastDir);
                try { lastSaved = { path: saved, size: fs.statSync(saved).size, at: Date.now() }; } catch { lastSaved = { path: saved, size: 0, at: Date.now() }; }
            }
            if (state === 'completed') log('info', '导出写入', saved);
        });
    });

    log('info', `visualizer-kinetic ${api.manifest.version}：导出先选路径，编完直接落盘`);
};
