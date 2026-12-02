// mods/visualizer-kinetic/projectMemory.mjs
// 按歌曲记住文字PV 的编辑结果。
//
// 沿用主程序那份约定的存储位置：单个 localStorage 键，里层是 songKey -> 工程 的 map，
// 外加数量上限，免得歌多了一直涨。模组与主程序同一个 origin，所以样式的工程不因搬进
// 模组而丢。

const STORAGE_KEY = 'kinetic_projects';
const MAX_ENTRIES = 60;

const readMap = () => {
  if (typeof localStorage === 'undefined') return {};
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (error) {
    console.warn('[kinetic] 读取已存的文字PV 工程失败', error);
    return {};
  }
};

const writeMap = (map) => {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
  } catch (error) {
    // 配额满了：丢掉一半再试一次，不要因为存不下就把功能弄崩。
    console.warn('[kinetic] 保存文字PV 工程失败，尝试裁剪后重写', error);
    const entries = Object.entries(map)
      .sort((a, b) => b[1].at - a[1].at)
      .slice(0, Math.floor(MAX_ENTRIES / 2));
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(entries)));
    } catch (retryError) {
      console.warn('[kinetic] 裁剪后仍写不进去，放弃本次保存', retryError);
    }
  }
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
  const map = readMap();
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
