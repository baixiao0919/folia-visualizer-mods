// mods/visualizer-kinetic/fontFile.mjs
// 歌词字体：由用户在模组设置里自己选一份字体文件（folium.ui.pickFile，persist 授权），
// folium.storage 里只记授权 id 与文件名，字节每次都用会话内的 folia-mod:// 地址现取。
//
// 不再打开 Folia 的 IndexedDB、也不枚举同源库：宿主那套缓存是私有实现，
// 结构随时会变，还会碰到别人的数据。
//
// 为什么字节要自己取：渲染页是独立文档，宿主注册的 @font-face 它看不到，
// 只有把字节送进去、由它 new FontFace 注册，手机上的自定义字体才可能生效。

import { isLiteHost, resolveStorage } from './projectMemory.mjs';

/** folium.storage 里的键：{ grantId, name, size, family, at }；Lite 用 path 代替 grantId。 */
const STORE_KEY = 'lyrics_font_file';
/** 一份字体最多 24 MB，超过就拒掉（再大渲染页注册也会卡）。 */
const MAX_BYTES = 24 * 1024 * 1024;

const FORMATS = {
    ttf: 'truetype',
    otf: 'opentype',
    woff: 'woff',
    woff2: 'woff2',
};

/** 从文件名看容器格式；认不出按 ttf。 */
export const formatOf = (name) => {
    const ext = String(name || '').toLowerCase().split('.').pop();
    return FORMATS[ext] || 'truetype';
};

/** 稳定的族名：同一份文件每次都得到同一个名字（主题比对、注册都用它）。 */
export const familyOf = (name, size) => {
    let hash = 5381;
    const seed = `${name || ''}:${size || 0}`;
    for (let i = 0; i < seed.length; i += 1) hash = ((hash * 33) ^ seed.charCodeAt(i)) >>> 0;
    return `KineticFont_${hash.toString(36)}`;
};

/** 会话地址 → 字节。folia-mod://_files/<token>/<name> 支持 fetch（协议注册过 supportFetchAPI）。 */
export const readFontBytes = async (handle, meta = {}) => {
    if (!handle || !handle.url) throw new Error('font-no-url');
    if (!FORMATS[String(handle.name || '').toLowerCase().split('.').pop()]) throw new Error('font-unsupported');
    const response = await fetch(handle.url);
    if (!response.ok) throw new Error(`font-fetch-${response.status}`);
    const buffer = await response.arrayBuffer();
    if (!buffer.byteLength) throw new Error('font-empty');
    if (buffer.byteLength > MAX_BYTES) throw new Error('font-too-large');
    const family = meta.family || familyOf(handle.name, handle.size || buffer.byteLength);
    return {
        family,
        name: String(handle.name || ''),
        label: '',
        weight: 400,
        format: formatOf(handle.name),
        buffer,
    };
};

const baseName = (path) => String(path || '').split(/[\\/]/).pop() || '';
const liteFontUrl = (path) => `${window.location.origin}/font/${encodeURIComponent(path)}`;

/**
 * Lite 的原生字体资产是唯一真相。
 *
 * 用户从系统文件选择器回来后，宿主可能已经在后台被系统杀掉重建（小米上很常见），
 * JS 那边等的一次性回调就永远收不到。此时只能回头读 FoliaNative.fontAsset()：
 * 宿主已经把文件复制进自己的目录，并持久化了 path/size。
 */
const liteNativeMeta = () => {
    try {
        const raw = window.FoliaNative?.fontAsset?.();
        if (!raw) return null;
        const asset = typeof raw === 'string' ? JSON.parse(raw) : raw;
        if (!asset?.path) return null;
        const name = baseName(asset.path);
        const size = Number(asset.size) || 0;
        return { path: asset.path, name, size, family: familyOf(name, size), at: 0, native: true };
    } catch {
        return null;
    }
};
/** Folia Lite 的字体选择走原生桥：pickFont(token) → window.__foliaFontPicked(token, json)。 */
const litePickFontPath = () => new Promise((resolve, reject) => {
    const native = window.FoliaNative;
    if (typeof native?.pickFont !== 'function') {
        reject(new Error('host-no-pick-file'));
        return;
    }
    const token = `kinetic-font-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const previous = window.__foliaFontPicked;
    let settled = false;
    const finish = (fn, value) => {
        if (settled) return;
        settled = true;
        window.__foliaFontPicked = previous || undefined;
        fn(value);
    };
    window.__foliaFontPicked = (id, json) => {
        if (id !== token) {
            try { previous?.(id, json); } catch { /* 别的调用方自己处理 */ }
            return;
        }
        let payload = {};
        try { payload = JSON.parse(String(json || '{}')); } catch { payload = {}; }
        if (payload.ok && payload.path) finish(resolve, payload);
        else finish(reject, new Error(payload.error || 'font-cancelled'));
    };
    try { native.pickFont(token); } catch (error) { finish(reject, error); }
});

/** 只读元信息：给设置面板显示当前选的是哪份文件。 */
export const readFontMeta = async (folium) => {
    try {
        const stored = await resolveStorage(folium)?.get(STORE_KEY);
        if (stored?.path || stored?.grantId) return stored;
    } catch {
        /* 存储读不出来时，Lite 仍可退回原生资产 */
    }
    return isLiteHost(folium) ? liteNativeMeta() : null;
};

/** 启动 / 打开面板时按授权还原，取到字节就返回；Lite 按原生路径现取。 */
export const loadFont = async (folium) => {
    const meta = await readFontMeta(folium);
    if (isLiteHost(folium)) {
        if (!meta?.path) return null;
        try {
            return await readFontBytes(
                { url: liteFontUrl(meta.path), name: meta.name || baseName(meta.path), size: meta.size || 0 },
                meta,
            );
        } catch {
            return null;
        }
    }
    if (!meta?.grantId || typeof folium.ui?.restoreFile !== 'function') return null;
    try {
        const handle = await folium.ui.restoreFile(meta.grantId);
        if (!handle) return null;
        return await readFontBytes(handle, meta);
    } catch {
        return null;
    }
};

/** 让用户挑一份字体，成功后记进 folium.storage 并返回字节。 */
export const pickFont = async (folium) => {
    if (isLiteHost(folium)) {
        const picked = await litePickFontPath();
        const name = baseName(picked.path);
        const size = Number(picked.size) || 0;
        const family = familyOf(name, size);
        const font = await readFontBytes(
            { url: liteFontUrl(picked.path), name, size },
            { family },
        );
        await resolveStorage(folium)?.set(STORE_KEY, {
            path: picked.path,
            name,
            size,
            family,
            at: Date.now(),
        });
        return font;
    }
    if (typeof folium.ui?.pickFile !== 'function') throw new Error('host-no-pick-file');
    const handle = await folium.ui.pickFile({ accept: 'any', persist: true });
    if (!handle) return null;
    const family = familyOf(handle.name, handle.size);
    const font = await readFontBytes(handle, { family });
    await resolveStorage(folium)?.set(STORE_KEY, {
        grantId: handle.grantId || '',
        name: handle.name,
        size: handle.size,
        family,
        at: Date.now(),
    });
    return font;
};

/** 清掉选择：释放授权、删键，回到跟随主题字体。 */
export const clearFont = async (folium) => {
    const meta = await readFontMeta(folium);
    try {
        if (isLiteHost(folium)) {
            window.FoliaNative?.clearFontAsset?.();
        } else if (meta?.grantId && typeof folium.ui?.releaseFile === 'function') {
            await folium.ui.releaseFile(meta.grantId);
        }
    } catch {
        /* 授权已经不在也无所谓 */
    }
    try {
        await resolveStorage(folium)?.delete(STORE_KEY);
    } catch {
        /* 没权限就只是这次没清掉 */
    }
};

