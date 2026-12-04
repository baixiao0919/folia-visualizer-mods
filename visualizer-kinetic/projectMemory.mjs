// mods/visualizer-kinetic/projectMemory.mjs
// 按歌曲记住文字PV 的编辑结果。
//
// 存进 folium.storage（模组自己的存储，宿主的 IndexedDB / localStorage 一概不碰），
// 由宿主按 filesystem.data 权限隔离。因为宿主 API 是异步的，这里在内存里放一份镜像：
// 启动时 initProjectMemory 读一次，之后读走内存、写先落内存再异步刷盘。

const STORAGE_KEY = 'kinetic_projects';
const MAX_ENTRIES = 60;

/** 宿主 storage 句柄（activate 时注入）。 */
let hostStorage = null;
/** 内存镜像：songKey -> { at, project }。 */
let cache = {};
/** 还没落盘的写入：合并成一拍再写。 */
let flushTimer = null;
let flushChain = Promise.resolve();

const cloneMap = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});

const readMap = () => cache;

const writeMap = (map) => {
  cache = map;
  if (!hostStorage) return;
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = setTimeout(() => {
    flushTimer = null;
    const snapshot = cache;
    flushChain = flushChain.then(async () => {
      try {
        await hostStorage.set(STORAGE_KEY, snapshot);
      } catch (error) {
        // 存不下（配额/权限）就裁掉一半再试一次，别把功能弄崩。
        console.warn('[kinetic] 保存文字PV 工程失败，尝试裁剪后重写', error);
        const entries = Object.entries(snapshot)
          .sort((a, b) => b[1].at - a[1].at)
          .slice(0, Math.floor(MAX_ENTRIES / 2));
        try {
          await hostStorage.set(STORAGE_KEY, Object.fromEntries(entries));
        } catch (retryError) {
          console.warn('[kinetic] 裁剪后仍写不进去，放弃本次保存', retryError);
        }
      }
    });
  }, 200);
};

/**
 * 接上宿主的 storage 并把已存的工程读进内存。activate 里调一次即可。
 * 读失败按空库处理（第一次用、权限被关掉都不该影响播放）。
 */
export const initProjectMemory = async (folium) => {
  if (hostStorage) return cache;
  hostStorage = folium?.storage || null;
  if (!hostStorage) return cache;
  try {
    cache = cloneMap(await hostStorage.get(STORAGE_KEY));
  } catch (error) {
    console.warn('[kinetic] 读取已存的文字PV 工程失败', error);
    cache = {};
  }
  return cache;
};

/** 这首歌上次编辑过的工程；没有就返回 null。 */
export const readKineticProject = (songKey) => {
  if (!songKey) return null;
  const entry = readMap()[String(songKey)];
  return entry && entry.project ? entry.project : null;
};

/**
 * 多键读取：同一个歌可能有两种键（带来源 id 的、只有歌名+歌手的），哪个新用哪个。
 * 0.8.x 里舞台拿到的 song 常常没有 id，而播放状态里的有，两边键对不上就是「存了没读到」。
 */
export const readKineticProjectMany = (songKeys) => {
  const keys = (Array.isArray(songKeys) ? songKeys : [songKeys]).filter(Boolean).map(String);
  if (!keys.length) return null;
  const map = readMap();
  let best = null;
  for (const key of keys) {
    const entry = map[key];
    if (!entry || !entry.project) continue;
    if (!best || (entry.at || 0) > (best.at || 0)) best = entry;
  }
  return best ? best.project : null;
};

/** 记住这首歌的工程。传 null 表示清掉。 */
export const writeKineticProject = (songKey, project) => {
  if (!songKey) return;
  writeKineticProjectMany([songKey], project);
};

/** 一次写多个键：两个键都存一份，之后无论哪边先读到都对得上。 */
export const writeKineticProjectMany = (songKeys, project) => {
  const keys = (Array.isArray(songKeys) ? songKeys : [songKeys]).filter(Boolean).map(String);
  if (!keys.length) return;
  const map = { ...readMap() };
  const at = Date.now();
  for (const key of keys) {
    if (project === null) delete map[key];
    else map[key] = { at, project };
  }
  const allKeys = Object.keys(map);
  if (allKeys.length > MAX_ENTRIES) {
    allKeys.sort((a, b) => map[b].at - map[a].at)
      .slice(MAX_ENTRIES)
      .forEach((key) => { delete map[key]; });
  }
  writeMap(map);
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('kinetic:project-saved'));
};
