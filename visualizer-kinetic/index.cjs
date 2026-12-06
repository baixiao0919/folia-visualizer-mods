// mods/visualizer-kinetic/index.cjs
// 主入口：只做一件事 —— 让操作台导出的文件「弹保存框、自己选路径、真落盘」。
//
// 操作台是 sandbox="allow-scripts allow-downloads" 的 srcdoc iframe：
//   · showSaveFilePicker 在沙箱文档里必抛 SecurityError，页面里那条「保存到文件」已关掉；
//   · 剩下的 <a download> 交给 Chromium，由 Electron 弹系统保存框。
// 这里不拦下载（拦下来再放行会把 blob 下载直接取消），只顺手把保存框的标题、
// 默认目录和文件类型调好，并记住上次存到哪。

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { app, session } = require('electron');

/** 编辑台会导出的三种文件。 */
const EXPORT_FILE = /\.(mp4|zip|wav)$/i;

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

    session.defaultSession.on('will-download', (event, item) => {
        let url = '';
        try { url = item.getURL() || ''; } catch { url = ''; }
        if (!url.startsWith('blob:')) return;          // 只碰编辑台自己 createObjectURL 出来的

        let filename = '';
        try { filename = item.getFilename() || ''; } catch { filename = ''; }
        if (!EXPORT_FILE.test(filename)) return;

        const ext = path.extname(filename).toLowerCase();
        try {
            item.setSaveDialogOptions({
                title: '保存导出的文件',
                defaultPath: path.join(lastDir || app.getPath('videos'), filename),
                filters: filtersFor(ext),
            });
        } catch { /* 老版本没有这个方法就交给默认保存框 */ }
        trace(`will-download name=${filename} bytes=${(() => { try { return item.getTotalBytes(); } catch { return -1; } })()}`);

        item.once('done', (_event, state) => {
            let saved = '';
            try { saved = item.getSavePath(); } catch { saved = ''; }
            trace(`done state=${state} saved=${saved}`);
            if (state === 'completed' && saved) lastDir = path.dirname(saved);
            if (state === 'completed') log('info', '导出写入', saved);
        });
    });

    log('info', `visualizer-kinetic ${api.manifest.version}：导出走系统保存框`);
};
