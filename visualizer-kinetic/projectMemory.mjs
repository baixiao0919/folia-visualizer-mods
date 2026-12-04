// mods/visualizer-kinetic/projectMemory.mjs
// 按歌曲记住文字PV 的编辑结果。
//
// 存进 folium.storage（模组自己的存储，宿主的 IndexedDB / localStorage 一概不碰），
// 由宿主按 filesystem.data 权限隔离。宿主把整个模组的数据写成一个 JSON 文件，
// 总量 1 MB（storage-quota-exceeded:1048576），而单首工程就有一两百 KB，
// 所以这里做两件事：按歌曲拆键 + gzip 压缩后再存，避免几首歌就把配额吃满。

const INDEX_KEY = 'kinetic_project_index';
const LEGACY_KEY = 'kinetic_projects';
const PREFIX = 'kinetic_project:';
const MAX_ENTRIES = 24;

/** 宿主 storage 句柄（activate 时注入）。 */
let hostStorage = null;

/** Folia Lite（安卓壳）没有 folium.storage，用同源 localStorage 顶一份；桌面端仍走宿主 storage。 */
const LITE_LS_PREFIX = 'kinetic_lite:';
export const isLiteHost = (folium) => /lite/i.test(String(folium?.host?.folia || ''));
const liteKey = (key) => LITE_LS_PREFIX + String(key || '');
const liteRead = (key) => {
  try {
    const raw = window.localStorage.getItem(liteKey(key));
    return raw ? JSON.parse(raw) : null;
  } catch { return null; }
};
const liteStorage = {
  async get(key) {
    // 旧版把整包工程放在 kinetic_projects（无前缀），迁移时原样读出来。
    if (key === LEGACY_KEY) {
      try {
        const raw = window.localStorage.getItem(LEGACY_KEY);
        return raw ? JSON.parse(raw) : null;
      } catch { return null; }
    }
    return liteRead(key);
  },
  async set(key, value) {
    window.localStorage.setItem(liteKey(key), JSON.stringify(value));
  },
  async delete(key) {
    if (key === LEGACY_KEY) { window.localStorage.removeItem(LEGACY_KEY); return; }
    window.localStorage.removeItem(liteKey(key));
  },
  async keys() {
    const out = [];
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const name = window.localStorage.key(i);
      if (name && name.startsWith(LITE_LS_PREFIX)) out.push(name.slice(LITE_LS_PREFIX.length));
    }
    return out;
  },
};
export const resolveStorage = (folium) => {
  if (isLiteHost(folium)) return liteStorage;
  return folium?.storage || null;
};
/** 内存镜像：songKey -> { at, project }。 */
let cache = {};
/** 索引：songKey -> at（只用于启动时知道要读哪些键）。 */
let index = {};
/** 待写盘的歌曲键（删除也走这里）。 */
const dirty = new Set();
let flushTimer = null;
let flushChain = Promise.resolve();

const cloneMap = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});
const keyOf = (songKey) => PREFIX + String(songKey);
const atOf = (entry) => (entry && Number(entry.at)) || 0;

const bytesToBase64 = (bytes) => {
  let text = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    text += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
  }
  return btoa(text);
};

const base64ToBytes = (text) => {
  const raw = atob(text);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
  return bytes;
};

const gzipText = async (text) => {
  if (typeof CompressionStream !== 'function') return null;
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'));
  return bytesToBase64(new Uint8Array(await new Response(stream).arrayBuffer()));
};

const gunzipText = async (text) => {
  const stream = new Blob([base64ToBytes(text)]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).text();
};

/** 内存里的工程 -> 落盘结构。压不动（环境没有压缩流）就退回明文，靠后面的配额裁剪兜底。 */
const encodeEntry = async (entry) => {
  const json = JSON.stringify(entry.project);
  try {
    const data = await gzipText(json);
    if (data) return { at: entry.at, gz: 'gzip', data };
  } catch { /* 压缩失败就走明文 */ }
  return { at: entry.at, project: entry.project };
};

/** 落盘结构 -> 内存里的工程。读不出来就跳过这一首。 */
const decodeEntry = async (raw) => {
  if (!raw || typeof raw !== 'object') return null;
  if (raw.gz === 'gzip' && typeof raw.data === 'string') {
    try {
      return { at: atOf(raw), project: JSON.parse(await gunzipText(raw.data)) };
    } catch (error) {
      console.warn('[kinetic] 解压文字PV 工程失败', raw.at, error);
      return null;
    }
  }
  return raw.project ? { at: atOf(raw), project: raw.project } : null;
};

const removeKey = async (songKey) => {
  delete cache[songKey];
  delete index[songKey];
  if (typeof hostStorage?.delete === 'function') {
    try { await hostStorage.delete(keyOf(songKey)); } catch { /* 已经没了就算了 */ }
  }
};

/** 从最旧的开始丢，直到给当前这首腾出配额（同一首的另一个键不动）。 */
const evictOldest = async (keepKey) => {
  const keys = Object.keys(cache)
    .filter((key) => key !== keepKey)
    .sort((a, b) => atOf(cache[a]) - atOf(cache[b]));
  if (!keys.length) return false;
  await removeKey(keys[0]);
  return true;
};

const prune = () => {
  const allKeys = Object.keys(cache).sort((a, b) => atOf(cache[b]) - atOf(cache[a]));
  allKeys.slice(MAX_ENTRIES).forEach((key) => {
    delete cache[key];
    dirty.add(key);
  });
};

const schedule = () => {
  if (!hostStorage) return;
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = setTimeout(() => {
    flushTimer = null;
    const pending = [...dirty];
    dirty.clear();
    const indexSnapshot = { ...index };
    flushChain = flushChain.then(async () => {
      // 先删后写：旧值还占着配额时，覆盖写会因为「旧 + 新」超 1 MB 而失败。
      const pendingDeletes = pending.filter((key) => !cache[key]);
      const pendingSets = pending.filter((key) => cache[key]);
      for (const key of pendingDeletes) {
        try {
          if (typeof hostStorage.delete === 'function') await hostStorage.delete(keyOf(key));
        } catch (error) {
          console.warn('[kinetic] 删除文字PV 旧工程失败', key, error);
        }
      }
      for (const key of pendingSets) {
        for (let attempt = 0; attempt < 6; attempt += 1) {
          try {
            const encoded = await encodeEntry(cache[key]);
            if (typeof hostStorage.delete === 'function') await hostStorage.delete(keyOf(key));
            await hostStorage.set(keyOf(key), encoded);
            break;
          } catch (error) {
            // 总量超了就丢最旧的一首再试；丢到只剩当前这首还写不进去才认输。
            const evicted = await evictOldest(key);
            if (!evicted) {
              console.warn('[kinetic] 保存文字PV 工程失败', key, error);
              break;
            }
          }
        }
      }
      try {
        await hostStorage.set(INDEX_KEY, { ...index });
      } catch (error) {
        console.warn('[kinetic] 保存文字PV 工程索引失败', error);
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
  hostStorage = resolveStorage(folium);
  if (!hostStorage) return cache;

  let loadedIndex = {};
  try {
    loadedIndex = cloneMap(await hostStorage.get(INDEX_KEY));
  } catch (error) {
    console.warn('[kinetic] 读取文字PV 工程索引失败', error);
  }

  // 旧版整包（localStorage 迁过来的第一版）读出来做一次内存迁移，然后把大键删掉腾配额。
  let legacy = {};
  try {
    legacy = cloneMap(await hostStorage.get(LEGACY_KEY));
  } catch { /* 没有就算了 */ }

  if (Object.keys(legacy).length) {
    for (const [key, entry] of Object.entries(legacy)) {
      const decoded = await decodeEntry(entry);
      if (!decoded) continue;
      cache[key] = decoded;
      index[key] = decoded.at;
      dirty.add(key);
    }
    prune();
    try {
      if (typeof hostStorage.delete === 'function') await hostStorage.delete(LEGACY_KEY);
    } catch (error) {
      console.warn('[kinetic] 清理旧工程库失败', error);
    }
  } else {
    index = loadedIndex;
    for (const key of Object.keys(index)) {
      try {
        const raw = await hostStorage.get(keyOf(key));
        const decoded = await decodeEntry(raw);
        if (decoded) {
          cache[key] = decoded;
          // 老版本存的是明文，顺手排进写盘队列，下次刷盘就换成 gzip，把配额还回来。
          if (raw && raw.gz !== 'gzip') dirty.add(key);
        }
      } catch { /* 单首读不出来就跳过 */ }
    }
  }

  // 前面几版留给宿主一堆孤儿键（索引裁掉了但键还在），总量配额会被它们吃满；
  // 这里按前缀清一遍，只保留内存里还活着的工程。
  if (typeof hostStorage.keys === 'function') {
    try {
      const stored = await hostStorage.keys();
      for (const fullKey of (Array.isArray(stored) ? stored : [])) {
        if (typeof fullKey !== 'string' || !fullKey.startsWith(PREFIX)) continue;
        const songKey = fullKey.slice(PREFIX.length);
        if (!cache[songKey]) {
          try { await hostStorage.delete(fullKey); } catch { /* 删不掉就留着 */ }
        }
      }
    } catch (error) {
      console.warn('[kinetic] 清理文字PV 孤儿工程失败', error);
    }
  }

  // 读进来的可能已经超过条数上限，先裁到最新的一批，再把该删的键补删一次。
  prune();
  Object.keys(index).forEach((key) => { if (!cache[key]) delete index[key]; });

  schedule();
  return cache;
};

/** 这首歌上次编辑过的工程；没有就返回 null。 */
export const readKineticProject = (songKey) => {
  if (!songKey) return null;
  const entry = cache[String(songKey)];
  return entry && entry.project ? entry.project : null;
};

/**
 * 多键读取：同一个歌可能有两种键（带来源 id 的、只有歌名+歌手的），哪个新用哪个。
 * 0.8.x 里舞台拿到的 song 常常没有 id，而播放状态里的有，两边键对不上就是「存了没读到」。
 */
export const readKineticProjectMany = (songKeys) => {
  const keys = (Array.isArray(songKeys) ? songKeys : [songKeys]).filter(Boolean).map(String);
  if (!keys.length) return null;
  let best = null;
  for (const key of keys) {
    const entry = cache[key];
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
  const at = Date.now();
  for (const key of keys) {
    if (project === null) {
      delete cache[key];
      delete index[key];
    } else {
      cache[key] = { at, project };
      index[key] = at;
    }
    dirty.add(key);
  }
  prune();
  // 索引里的键也跟着裁掉，避免索引指向已经不存在的工程。
  Object.keys(index).forEach((key) => { if (!cache[key]) delete index[key]; });
  schedule();
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('kinetic:project-saved'));
};
