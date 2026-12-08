/**
 * kugou-mv-cinema — main 入口（主进程，CJS）
 *
 * 只做三件事：搜酷狗的 MV、换出 mv_id、拿各画质的直链。
 * 全部接口都已实测可用（2026-12）：
 *
 *   1. 搜索   mobileservice.kugou.com/api/v3/search/mv   免签名
 *   2. mv_id  抓 www.kugou.com/mvweb/html/mv_<hash>.html 里的 mv_id / encode_mvid
 *   3. 直链   wwwapi.kugou.com/play/mv  infSign 签名（盐 + 排序参数 + 盐 取 MD5）
 *
 * 直链是带时间戳的临时地址，Range 可用、不校验 Referer，所以不需要本地代理，
 * 也不需要扫码登录那一整套 —— 这是和 bili-mv-cinema 最大的区别。
 */

const http = require('node:http');
const https = require('node:https');
const crypto = require('node:crypto');

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) ' +
  'Chrome/124.0.0.0 Safari/537.36';

/** wwwapi 与 www.kugou.com 页面共用的 H5 签名盐（infSign.min.js 里那个常量）。 */
const SIGN_SALT = 'NVPh5oo715z5DIWAeQlhMDsWXXQV4hwt';

/** 酷狗 MV 的画质档位：接口里的 level → 用户看得懂的名字。 */
const LEVELS = {
  1: '360P',
  2: '480P',
  3: '720P',
  4: '1080P',
  5: '2K',
};

function md5(input) {
  return crypto.createHash('md5').update(input, 'utf8').digest('hex');
}

function requestText(url, headers = {}, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(url);
    } catch (err) {
      reject(err);
      return;
    }
    const transport = parsed.protocol === 'https:' ? https : http;
    const req = transport.request(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || undefined,
        path: `${parsed.pathname}${parsed.search}`,
        method: 'GET',
        headers: Object.assign(
          {
            'User-Agent': UA,
            'Accept-Encoding': 'identity',
            Referer: 'https://www.kugou.com/',
          },
          headers,
        ),
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const body = Buffer.concat(chunks).toString('utf8');
          if (res.statusCode >= 400) {
            reject(new Error(`http-${res.statusCode}: ${body.slice(0, 160)}`));
            return;
          }
          resolve(body);
        });
      },
    );
    req.setTimeout(timeoutMs, () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end();
  });
}

async function getJson(url, headers) {
  const text = await requestText(url, headers);
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`不是 JSON：${text.slice(0, 120)}`);
  }
}

/** 搜 MV：酷狗的搜索接口不校验签名，只认 UA。 */
async function searchMv(keyword, pageSize = 20) {
  const query = new URLSearchParams({
    keyword: String(keyword || '').trim(),
    page: '1',
    pagesize: String(pageSize),
    showtype: '2',
  });
  const json = await getJson(
    `https://mobileservice.kugou.com/api/v3/search/mv?${query.toString()}`,
  );
  if (!json || !json.data || !Array.isArray(json.data.info)) {
    return [];
  }
  return json.data.info
    .filter((item) => item && item.hash)
    .map((item) => ({
      hash: String(item.hash),
      name: String(item.filename || '').trim(),
      singer: String(item.singername || '').trim(),
      durationSec: Number(item.duration) || 0,
      publishDate: String(item.publishdate || ''),
      cover: String(item.imgurl || ''),
      heat: Number(item.historyheat) || 0,
    }));
}

/** 详情页里抠 mv_id / encode_mvid：这两个值接口都要，而且只在这个页面上出现。 */
async function readMvPage(hash) {
  const html = await requestText(`https://www.kugou.com/mvweb/html/mv_${hash}.html`, {
    Referer: 'https://www.kugou.com/',
  });
  const idMatch = html.match(/var\s+mv_id\s*=\s*"(\d+)"/);
  const encodeMatch = html.match(/var\s+encode_mvid\s*=\s*"([^"]+)"/);
  if (!idMatch || !encodeMatch) {
    throw new Error('这个 hash 没有对应的 MV 页（大概是单曲，不是 MV）');
  }
  const titleMatch = html.match(/<title>(.*?)</);
  return {
    mvId: idMatch[1],
    encodeId: encodeMatch[1],
    pageTitle: titleMatch ? titleMatch[1].replace(/_MV频道.*/, '').trim() : '',
  };
}

/** infSign 签名：MD5(盐 + 按 key 排序的 k=v 串 + 盐)。 */
function signParams(params) {
  const joined = Object.keys(params)
    .sort()
    .map((key) => `${key}=${params[key]}`)
    .join('');
  return md5(`${SIGN_SALT}${joined}${SIGN_SALT}`);
}

/** 取流：一次给出全部画质，客户端自己挑。 */
async function fetchStreams(encodeId) {
  const now = Date.now();
  const params = {
    srcappid: '2919',
    clientver: '20000',
    clienttime: String(now),
    mid: String(now),
    uuid: String(now),
    dfid: '-',
    appid: '1014',
    id: encodeId,
  };
  const signature = signParams(params);
  const query = new URLSearchParams({ ...params, signature });
  const json = await getJson(
    `https://wwwapi.kugou.com/play/mv?${query.toString()}`,
    { Referer: `https://www.kugou.com/mvweb/html/mv_${encodeId}.html` },
  );

  if (!json || json.status !== 1 || !json.data) {
    throw new Error(`取流失败：${(json && (json.msg || json.error_code)) || '未知错误'}`);
  }

  const info = json.data.info || {};
  const base = info.base || {};
  const play = json.data.play || {};
  const privilege = json.data.privilege || {};

  const streams = [];
  for (const [hash, item] of Object.entries(play)) {
    if (!item || !item.downurl) continue;
    const level = Number((privilege[hash] && privilege[hash].level) || 0);
    streams.push({
      hash,
      level,
      label: LEVELS[level] || `${level || '?'}`,
      size: Number(item.filesize) || 0,
      url: String(item.downurl),
      backup: Array.isArray(item.backupdownurl) ? String(item.backupdownurl[0] || '') : '',
    });
  }
  streams.sort((a, b) => a.level - b.level);
  if (!streams.length) throw new Error('这一支 MV 没有可播放的画质');

  const cover = String(base.hdpic || base.thumb || '').replace('{size}', '400x225');

  return {
    streams,
    mv: {
      id: base.video_id || 0,
      name: String(base.mv_name || ''),
      singer: String(base.singer || ''),
      durationMs: Number(base.duration) || 0,
      cover,
      publishTime: String(base.publish_time || ''),
      desc: String(base.desc || ''),
    },
  };
}

const norm = (text) =>
  String(text || '')
    .toLowerCase()
    .replace(/[\s·・\-_/（）()【】\[\]「」《》]/g, '');

/**
 * 挑片：歌名同名 > 歌名包含 > 歌手一致 > 时长接近。
 * 酷狗没有 UP 主认证这类信号，能用的就是这几个硬指标。
 */
function scoreCandidate(candidate, want) {
  let score = 0;
  const cName = norm(candidate.name);
  const wName = norm(want.title);
  if (cName && wName) {
    if (cName === wName) score += 60;
    else if (cName.includes(wName) || wName.includes(cName)) score += 38;
  }
  const cSinger = norm(candidate.singer);
  const wArtist = norm(want.artist);
  if (cSinger && wArtist) {
    if (cSinger === wArtist) score += 26;
    else if (cSinger.includes(wArtist) || wArtist.includes(cSinger)) score += 16;
  }
  const wantSec = Number(want.durationSec) || 0;
  if (wantSec > 0 && candidate.durationSec > 0) {
    const diff = Math.abs(candidate.durationSec - wantSec);
    if (diff <= 3) score += 22;
    else if (diff <= 10) score += 14;
    else if (diff <= 25) score += 6;
  }
  return score;
}

/** 搜索 + 打分 + 顺着候选往下试，直到有一支能取到流。 */
async function resolveBySong(input) {
  const title = String(input.title || '').trim();
  const artist = String(input.artist || '').trim();
  const durationSec = Number(input.durationSec) || 0;
  if (!title) throw new Error('当前这首歌没有歌名');

  const keywords = [`${title} ${artist}`.trim(), title];
  const seen = new Set();
  const candidates = [];

  for (const keyword of keywords) {
    const list = await searchMv(keyword, 20);
    for (const item of list) {
      if (seen.has(item.hash)) continue;
      seen.add(item.hash);
      candidates.push({
        ...item,
        score: scoreCandidate(item, { title, artist, durationSec }),
      });
    }
    // 第一轮已经有明显高分的不必再补搜
    if (candidates.some((item) => item.score >= 80)) break;
  }

  candidates.sort((a, b) => b.score - a.score || b.heat - a.heat);

  let lastError = '';
  for (const candidate of candidates.slice(0, 4)) {
    try {
      const page = await readMvPage(candidate.hash);
      const result = await fetchStreams(page.encodeId);
      return {
        ok: true,
        keyword: keywords[0],
        matchScore: candidate.score,
        candidates: candidates.slice(0, 12),
        mv: {
          ...result.mv,
          name: result.mv.name || candidate.name,
          singer: result.mv.singer || candidate.singer,
          durationMs: result.mv.durationMs || candidate.durationSec * 1000,
          cover: result.mv.cover || candidate.cover,
          hash: candidate.hash,
        },
        streams: result.streams,
      };
    } catch (err) {
      lastError = String((err && err.message) || err);
    }
  }

  return {
    ok: false,
    error: candidates.length ? `试了 ${Math.min(4, candidates.length)} 支都取不到流：${lastError}` : '酷狗那边没搜到这支 MV',
    candidates: candidates.slice(0, 12),
  };
}

async function resolveByHash(input) {
  const hash = String(input.hash || '').trim();
  if (!hash) throw new Error('缺少 hash');
  const page = await readMvPage(hash);
  const result = await fetchStreams(page.encodeId);
  return { ok: true, mv: { ...result.mv, hash }, streams: result.streams };
}

module.exports = function activate(runtime) {
  const host = (runtime.host && runtime.host.folium) || { major: 1, minor: 0 };
  runtime.log.info(`MV 影院·酷狗：main 入口已启动（Folium ${host.major}.${host.minor}）`);

  runtime.rpc.handle('resolveBySong', async (input) => {
    try {
      return await resolveBySong(input || {});
    } catch (err) {
      runtime.log.error('resolveBySong 失败', String((err && err.stack) || err));
      return { ok: false, error: String((err && err.message) || err) };
    }
  });

  runtime.rpc.handle('resolveByHash', async (input) => {
    try {
      return await resolveByHash(input || {});
    } catch (err) {
      runtime.log.error('resolveByHash 失败', String((err && err.stack) || err));
      return { ok: false, error: String((err && err.message) || err) };
    }
  });

  runtime.rpc.handle('searchMv', async (input) => {
    try {
      const list = await searchMv(String((input && input.keyword) || ''), Number((input && input.pageSize) || 20));
      return { ok: true, results: list };
    } catch (err) {
      return { ok: false, error: String((err && err.message) || err), results: [] };
    }
  });
};
