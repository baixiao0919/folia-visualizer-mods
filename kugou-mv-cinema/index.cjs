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
const zlib = require('node:zlib');

/** 就算写了 Accept-Encoding: identity，B 站的弹幕 XML 也会照发 deflate，所以自己解。 */
function decodeBody(buf, encoding) {
  const enc = String(encoding || '').toLowerCase();
  try {
    if (enc === 'gzip' || enc === 'x-gzip') return zlib.gunzipSync(buf);
    if (enc === 'deflate') {
      try {
        return zlib.inflateSync(buf);
      } catch {
        return zlib.inflateRawSync(buf);
      }
    }
    if (enc === 'br') return zlib.brotliDecompressSync(buf);
  } catch {
    /* 解不开就按原样读，下面的正则自然匹配不到 */
  }
  return buf;
}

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
          const body = decodeBody(Buffer.concat(chunks), res.headers['content-encoding']).toString('utf8');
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

/** 表单 POST（B 站点赞 / 投币 / 收藏 / 发弹幕都用 x-www-form-urlencoded）。 */
function postForm(url, form, headers = {}, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(url);
    } catch (err) {
      reject(err);
      return;
    }
    const body = Buffer.from(new URLSearchParams(form).toString(), 'utf8');
    const headersFull = Object.assign(
      {
        'User-Agent': UA,
        Referer: 'https://www.bilibili.com/',
        'Content-Type': 'application/x-www-form-urlencoded',
        'Content-Length': String(body.length),
      },
      headers,
    );
    const transport = parsed.protocol === 'https:' ? https : http;
    const req = transport.request(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || undefined,
        path: `${parsed.pathname}${parsed.search}`,
        method: 'POST',
        headers: headersFull,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolve({
            status: res.statusCode || 0,
            text: decodeBody(Buffer.concat(chunks), res.headers['content-encoding']).toString('utf8'),
          });
        });
      },
    );
    req.setTimeout(timeoutMs, () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end(body);
  });
}

/** 弹幕 XML 里的文本是 HTML 转义的，取出来得还原。 */
function decodeXmlText(input) {
  return String(input || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

/** 酷狗封面：imgurl 里带 {size} 占位，必须换掉，原样请求会 404；顺带升级到 https。 */
function kugouCover(raw, size = '480x270') {
  const text = String(raw || '').trim();
  if (!text) return '';
  return text.replace('{size}', size).replace(/^http:/i, 'https:');
}

/** 酷狗候选的真实封面只藏在 MV 详情页里；搜索接口的 imgurl 是默认图标。批量抠一遍。 */
async function fetchKugouCovers(hashes) {
  const list = Array.from(new Set(hashes.map((h) => String(h || '').trim()).filter(Boolean))).slice(0, 16);
  const covers = {};
  let cursor = 0;
  const worker = async () => {
    while (cursor < list.length) {
      const hash = list[cursor];
      cursor += 1;
      try {
        const html = await requestText(`https://www.kugou.com/mvweb/html/mv_${hash}.html`, {
          Referer: 'https://www.kugou.com/',
        });
        const m = html.match(/https?:\/\/imge\.kugou\.com\/mvpic\/[^"'\s]+?\.(?:jpg|jpeg|png)/i);
        if (m) covers[hash] = m[0].replace(/^http:/i, 'https:');
      } catch {
        /* 单支失败不影响其它 */
      }
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  return covers;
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
      cover: '',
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

  const cover = kugouCover(base.hdpic || base.thumb, '640x360');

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

/* ---------------- 网易云 ---------------- *
 * 两个明文接口，不带账号：
 *   搜索  music.163.com/api/cloudsearch/pc  type=1004（MV）
 *   取流  music.163.com/api/mv/detail      type=mp4 → data.brs 四档带签名地址
 * 地址带 wsSecret/wsTime 时效签名，每次现取。
 */

const NETEASE_LEVELS = { 240: '240P', 480: '480P', 720: '720P', 1080: '1080P' };

const NETEASE_HEADERS = { Referer: 'https://music.163.com/' };

/** 搜 MV（网易云）。 */
async function searchMvNetease(keyword, limit = 20) {
  const query = new URLSearchParams({
    s: String(keyword || '').trim(),
    type: '1004',
    limit: String(limit),
  });
  const json = await getJson(`https://music.163.com/api/cloudsearch/pc?${query.toString()}`, NETEASE_HEADERS);
  const list = (json && json.result && json.result.mvs) || [];
  return list
    .filter((item) => item && item.id)
    .map((item) => ({
      source: 'netease',
      id: String(item.id),
      name: String(item.name || '').trim(),
      singer: String(item.artistName || '').trim(),
      durationSec: Math.round((Number(item.duration) || 0) / 1000),
      cover: String(item.cover || ''),
      heat: Number(item.playCount) || 0,
      publishDate: '',
    }));
}

/** 取流（网易云）：detail 里 brs 四档，一次给全。 */
async function fetchNeteaseStreams(id) {
  const json = await getJson(
    `https://music.163.com/api/mv/detail?id=${encodeURIComponent(id)}&type=mp4`,
    NETEASE_HEADERS,
  );
  const data = json && json.data;
  if (!data) throw new Error('网易云没给这支 MV 的详情');
  const brs = data.brs || {};

  const streams = Object.entries(brs)
    .filter(([, url]) => Boolean(url))
    .map(([key, url]) => ({
      level: Number(key) || 0,
      label: NETEASE_LEVELS[key] || `${key}P`,
      size: 0,
      url: String(url),
      backup: '',
    }))
    .sort((a, b) => a.level - b.level);
  if (!streams.length) throw new Error('这一支 MV 没有可播放的画质');

  return {
    streams,
    mv: {
      id: data.id || id,
      name: String(data.name || ''),
      singer: String(data.artistName || ''),
      durationMs: Number(data.duration) || 0,
      cover: String(data.cover || ''),
      publishTime: String(data.publishTime || ''),
      desc: String(data.desc || ''),
    },
  };
}

/* ---------------- QQ 音乐 ---------------- *
 * 匿名可用（2026-12 实测）：comm 里不带 uin / g_tk、不带任何 cookie，GetMvUrls 照样给地址。
 *   搜索  c.y.qq.com/soso/fcgi-bin/client_search_cp  t=12（MV）→ data.mv.list[].v_id
 *   取流  POST u.y.qq.com/cgi-bin/musicu.fcg  music.stream.MvUrlProxy / GetMvUrls
 *   详情  y.qq.com/n/ryqq_v2/mv/<vid> 的 <title> / og:image（匿名的 mvInfo 接口返回空，用它兜）
 *
 * 关键点：vid 必须是搜索里的 v_id（字母串，如 z0027n118z6），不是数字 mv_id；
 * 地址 = url[0] + fileName(或 cn) + "?vkey=" + vkey，vkey 有效期 24 小时。
 * 匿名只有 ft 10/20/30（360P / 480P / 720P），1080P 起要会员。
 */

const QQ_HEADERS = { Referer: 'https://y.qq.com/' };

const QQ_LEVELS = {
  10: '360P',
  20: '480P',
  30: '720P',
  40: '1080P',
  50: '2K',
  60: '4K',
  70: '4K',
};

function postJson(url, payload, headers = {}, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(url);
    } catch (err) {
      reject(err);
      return;
    }
    const body = Buffer.from(payload, 'utf8');
    const transport = parsed.protocol === 'https:' ? https : http;
    const req = transport.request(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || undefined,
        path: `${parsed.pathname}${parsed.search}`,
        method: 'POST',
        headers: Object.assign(
          {
            'User-Agent': UA,
            'Content-Type': 'application/json;charset=UTF-8',
            'Content-Length': String(body.length),
            'Accept-Encoding': 'identity',
            Referer: 'https://y.qq.com/',
          },
          headers,
        ),
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          if (res.statusCode >= 400) {
            reject(new Error(`http-${res.statusCode}: ${text.slice(0, 160)}`));
            return;
          }
          try {
            resolve(JSON.parse(text));
          } catch {
            reject(new Error(`不是 JSON：${text.slice(0, 120)}`));
          }
        });
      },
    );
    req.setTimeout(timeoutMs, () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end(body);
  });
}

/** QQ 的搜索有时包一层 callback(...)，剥掉再用。 */
function parseLooseJson(text) {
  const trimmed = String(text || '').trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    const stripped = trimmed.replace(/^[A-Za-z_$][\w$]*\s*\(\s*/, '').replace(/\)\s*;?\s*$/, '');
    return JSON.parse(stripped);
  }
}

const httpsify = (url) => String(url || '').trim().replace(/^http:\/\//, 'https://');

/** 搜 MV（QQ 音乐）。 */
async function searchMvQQ(keyword, limit = 20) {
  const query = new URLSearchParams({
    p: '1',
    n: String(limit),
    w: String(keyword || '').trim(),
    t: '12',
    format: 'json',
    cr: '1',
    new_json: '1',
  });
  const text = await requestText(
    `https://c.y.qq.com/soso/fcgi-bin/client_search_cp?${query.toString()}`,
    QQ_HEADERS,
  );
  const json = parseLooseJson(text);
  const list = (json && json.data && json.data.mv && json.data.mv.list) || [];
  return list
    .filter((item) => item && item.v_id)
    .map((item) => ({
      source: 'qq',
      id: String(item.v_id),
      name: String(item.mv_name || '').trim(),
      singer: String(item.singer_name || '').trim(),
      durationSec: Number(item.duration) || 0,
      cover: httpsify(item.mv_pic_url),
      heat: Number(item.play_count) || 0,
      publishDate: String(item.publish_date || ''),
      mvId: item.mv_id || 0,
    }));
}

/** 从 MV 详情页抠歌名 / 歌手 / 封面。 */
async function readQQMvPage(vid) {
  const html = await requestText(
    `https://y.qq.com/n/ryqq_v2/mv/${encodeURIComponent(vid)}`,
    QQ_HEADERS,
  );
  const title = ((html.match(/<title>(.*?)<\/title>/) || [])[1] || '').trim();
  const cover = httpsify((html.match(/property="og:image" content="(.*?)"/) || [])[1] || '');
  const core = title.split('-高清MV在线看')[0].trim();
  let singer = '';
  let name = core;
  const dash = core.indexOf('-');
  if (dash > 0) {
    singer = core.slice(0, dash).trim();
    name = core.slice(dash + 1).trim();
  }
  return { name, singer, cover };
}

/** 模块级存储句柄：activate 时拿到，偏好与匿名取流配置用它。 */
let storageRef = null;
/** 凭证库句柄（api.secrets）：账号 cookie 只存这里，不进 folium.storage 的明文文件。 */
let secretsRef = null;
/** 凭证库里有值、但认不出来（设置里手贴的 Cookie 写错格式）：前端据此提示一次。 */
let qqSecretBad = false;
let biliSecretBad = false;

/** 把 `k=v; k2=v2` 这种 Cookie 头拆成对象；粘贴进来的串和轮询拿到的串都用它。 */
function parseCookieHeader(text) {
  const out = Object.create(null);
  String(text || '')
    .split(/[;\n\r]+/)
    .forEach((part) => {
      const at = part.indexOf('=');
      if (at < 0) return;
      const key = part.slice(0, at).trim();
      const value = part.slice(at + 1).trim();
      if (key) out[key] = value;
    });
  return out;
}

/** 凭证库里可能存着本模组写的 JSON，也可能是设置面板里手动粘的 Cookie 串，两种都认。 */
function qqAuthFromRaw(raw) {
  if (!raw) return null;
  let value = null;
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw);
    } catch {
      value = null;
    }
  } else if (typeof raw === 'object') {
    value = raw;
  }
  if (value && value.keyst) return value;
  const cookies = parseCookieHeader(raw);
  const keyst = String(cookies.qm_keyst || cookies.qqmusic_key || '').trim();
  if (!keyst) return null;
  return { keyst, uin: String(cookies.uin || '').trim(), nick: '', savedAt: Date.now() };
}

function biliAuthFromRaw(raw) {
  if (!raw) return null;
  let value = null;
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw);
    } catch {
      value = null;
    }
  } else if (typeof raw === 'object') {
    value = raw;
  }
  if (value && value.sessdata) return value;
  const cookies = parseCookieHeader(raw);
  const sessdata = String(cookies.SESSDATA || '').trim();
  if (!sessdata) return null;
  return {
    sessdata,
    biliJct: String(cookies.bili_jct || '').trim(),
    dedeUserId: String(cookies.DedeUserID || '').trim(),
    nick: '',
    vip: 0,
    savedAt: Date.now(),
  };
}

/** QQ 登录态：{ keyst, uin, nick, savedAt }，keyst 走凭证库，其余随它一起存。 */
async function readQQAuth() {
  try {
    if (secretsRef && typeof secretsRef.get === 'function') {
      const raw = await secretsRef.get('qqAuth');
      if (raw) {
        const value = qqAuthFromRaw(raw);
        if (value && value.keyst) {
          qqSecretBad = false;
          return value;
        }
        qqSecretBad = true;
      }
    }
  } catch {
    /* 凭证库读不到就当没登录 */
  }
  // 旧版明文迁移：读到就搬进凭证库，再把明文删掉。
  if (!storageRef) return null;
  try {
    const value = await storageRef.get('qqAuth');
    if (!value || typeof value !== 'object' || !value.keyst) return null;
    await writeQQAuth(value);
    try {
      await storageRef.delete('qqAuth');
    } catch {
      /* ignore */
    }
    return value;
  } catch {
    return null;
  }
}

async function writeQQAuth(value) {
  if (!secretsRef || typeof secretsRef.set !== 'function') return false;
  try {
    await secretsRef.set('qqAuth', JSON.stringify(value));
    try {
      if (storageRef) await storageRef.delete('qqAuth');
    } catch {
      /* ignore */
    }
    return true;
  } catch {
    return false;
  }
}

async function clearQQAuth() {
  try {
    // api.secrets 只有 get/has/set/subscribe，没有 delete：写空串就是清掉。
    if (secretsRef && typeof secretsRef.set === 'function') await secretsRef.set('qqAuth', '');
  } catch {
    /* ignore */
  }
  if (!storageRef) return;
  try {
    await storageRef.delete('qqAuth');
  } catch {
    /* ignore */
  }
}

/** QQ 那套 g_tk：对 qm_keyst 逐字符算，和网页请求里的值一致。 */
function qqGtk(keyst) {
  let h = 5381;
  for (let i = 0; i < keyst.length; i += 1) {
    h = (h * 33 + keyst.charCodeAt(i)) >>> 0;
  }
  return h & 0x7fffffff;
}

/** 取流（QQ 音乐）：匿名只有 360P/480P/720P；带登录 cookie 才有机会拿到会员档。 */
async function fetchQQStreams(vid) {
  const auth = await readQQAuth();
  const comm = { ct: 6, cv: 0, format: 'json', platform: 'yqq' };
  const headers = {};
  if (auth && auth.keyst) {
    comm.g_tk = qqGtk(auth.keyst);
    if (auth.uin) comm.uin = String(auth.uin);
    headers.Cookie = `qm_keyst=${auth.keyst}${auth.uin ? `; uin=${auth.uin}` : ''}`;
  }
  const body = JSON.stringify({
    comm,
    mvUrl: {
      module: 'music.stream.MvUrlProxy',
      method: 'GetMvUrls',
      param: { vids: [vid], request_type: 10003, addrtype: 3, format: 264, maxFiletype: 70 },
    },
  });
  const json = await postJson('https://u.y.qq.com/cgi-bin/musicu.fcg', body, headers);
  if (!json || json.code !== 0) {
    throw new Error(`QQ 取流被拒：${(json && (json.code || json.msg)) || '未知'}`);
  }
  const data = json.mvUrl && json.mvUrl.data && json.mvUrl.data[vid];
  if (!data) throw new Error('QQ 没给这支 MV 的地址');

  const streams = [];
  for (const one of data.mp4 || []) {
    if (!one || Number(one.code) !== 0) continue;
    const fileName = String(one.fileName || one.cn || '').trim();
    const host = String((Array.isArray(one.url) && one.url[0]) || '').trim();
    const vkey = String(one.vkey || '').trim();
    if (!fileName || !host || !vkey) continue;
    const base = host.endsWith('/') ? host : `${host}/`;
    const level = Number(one.filetype) || 0;
    streams.push({
      level,
      label: QQ_LEVELS[level] || `${level || '?'}`,
      size: Number(one.fileSize) || 0,
      url: `${base}${fileName}?vkey=${vkey}`,
      backup: '',
    });
  }
  streams.sort((a, b) => a.level - b.level);
  if (!streams.length) throw new Error('这支 MV 没有匿名可用的画质（可能要会员）');

  let meta = { name: '', singer: '', cover: '' };
  try {
    meta = await readQQMvPage(vid);
  } catch {
    // 详情页抠不到不影响播放
  }

  return {
    streams,
    mv: {
      id: data.mv_id || 0,
      name: meta.name,
      singer: meta.singer,
      durationMs: Number(data.duration) || 0,
      cover: meta.cover,
      publishTime: '',
      desc: '',
    },
  };
}

/** QQ 音乐：搜索 + 打分 + 顺着候选往下试。 */
async function resolveBySongQQ(input) {
  const title = String(input.title || '').trim();
  const artist = String(input.artist || '').trim();
  const durationSec = Number(input.durationSec) || 0;
  if (!title) throw new Error('当前这首歌没有歌名');

  const keywords = [`${title} ${artist}`.trim(), title];
  const seen = new Set();
  const candidates = [];

  for (const keyword of keywords) {
    const list = await searchMvQQ(keyword, 20);
    for (const item of list) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      candidates.push({
        ...item,
        score: scoreCandidate(item, { title, artist, durationSec }),
      });
    }
    if (candidates.some((item) => item.score >= 80)) break;
  }

  candidates.sort((a, b) => b.score - a.score || b.heat - a.heat);

  let lastError = '';
  for (const candidate of candidates.slice(0, 4)) {
    try {
      const result = await fetchQQStreams(candidate.id);
      return {
        ok: true,
        source: 'qq',
        keyword: keywords[0],
        matchScore: candidate.score,
        candidates: candidates.slice(0, 12),
        mv: {
          ...result.mv,
          name: result.mv.name || candidate.name,
          singer: result.mv.singer || candidate.singer,
          durationMs: result.mv.durationMs || candidate.durationSec * 1000,
          cover: result.mv.cover || candidate.cover,
          key: candidate.id,
        },
        streams: result.streams,
      };
    } catch (err) {
      lastError = String((err && err.message) || err);
    }
  }

  return {
    ok: false,
    source: 'qq',
    error: candidates.length ? `试了 ${Math.min(4, candidates.length)} 支都取不到流：${lastError}` : 'QQ 音乐那边没搜到这支 MV',
    candidates: candidates.slice(0, 12),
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

/** B 站专属加权：MV 混在翻唱、合集、教学里，光靠歌名歌手不够。 */
function biliBoost(candidate, want) {
  let score = 0;
  const name = String(candidate.name || '');
  if (/官方|official/i.test(name)) score += 10;
  if (/MV|音乐视频|music\s*video/i.test(name)) score += 4;
  const dur = Number(candidate.durationSec) || 0;
  const wantSec = Number(want.durationSec) || 0;
  if (wantSec > 0 && dur > Math.max(900, wantSec * 4)) score -= 25;
  if (dur > 1800) score -= 20;
  return score;
}

/** 网易云：搜索 + 打分 + 顺着候选往下试。 */
async function resolveBySongNetease(input) {
  const title = String(input.title || '').trim();
  const artist = String(input.artist || '').trim();
  const durationSec = Number(input.durationSec) || 0;
  if (!title) throw new Error('当前这首歌没有歌名');

  const keywords = [`${title} ${artist}`.trim(), title];
  const seen = new Set();
  const candidates = [];

  for (const keyword of keywords) {
    const list = await searchMvNetease(keyword, 20);
    for (const item of list) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      candidates.push({
        ...item,
        score: scoreCandidate(item, { title, artist, durationSec }),
      });
    }
    if (candidates.some((item) => item.score >= 80)) break;
  }

  candidates.sort((a, b) => b.score - a.score || b.heat - a.heat);

  let lastError = '';
  for (const candidate of candidates.slice(0, 4)) {
    try {
      const result = await fetchNeteaseStreams(candidate.id);
      return {
        ok: true,
        source: 'netease',
        keyword: keywords[0],
        matchScore: candidate.score,
        candidates: candidates.slice(0, 12),
        mv: {
          ...result.mv,
          name: result.mv.name || candidate.name,
          singer: result.mv.singer || candidate.singer,
          durationMs: result.mv.durationMs || candidate.durationSec * 1000,
          cover: result.mv.cover || candidate.cover,
          key: candidate.id,
        },
        streams: result.streams,
      };
    } catch (err) {
      lastError = String((err && err.message) || err);
    }
  }

  return {
    ok: false,
    source: 'netease',
    error: candidates.length ? `试了 ${Math.min(4, candidates.length)} 支都取不到流：${lastError}` : '网易云那边没搜到这支 MV',
    candidates: candidates.slice(0, 12),
  };
}

/** 搜索 + 打分 + 顺着候选往下试，直到有一支能取到流。 */
async function resolveBySong(input) {
  const source = String((input && input.source) || '');
  if (source === 'netease') return resolveBySongNetease(input || {});
  if (source === 'qq') return resolveBySongQQ(input || {});
  if (source === 'bili') return resolveBySongBili(input || {});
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
        source: 'kugou',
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
          key: candidate.hash,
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

/** 按片源 + 标识取流：kugou 认 hash，netease 认 MV id。 */
async function resolveByKey(input) {
  const source = String((input && input.source) || 'kugou');
  const key = String((input && (input.key || input.id || input.hash)) || '').trim();
  if (!key) throw new Error('缺少片源标识');
  if (source === 'netease') {
    const result = await fetchNeteaseStreams(key);
    return { ok: true, source, mv: { ...result.mv, key }, streams: result.streams };
  }
  if (source === 'qq') {
    const result = await fetchQQStreams(key);
    return { ok: true, source: 'qq', mv: { ...result.mv, key }, streams: result.streams };
  }
  if (source === 'bili') {
    const result = await fetchBiliStreams(key, input && input.qn);
    return {
      ok: true,
      source: 'bili',
      mv: { ...result.mv, key },
      streams: result.streams,
      qualities: result.qualities,
      qn: result.qn,
    };
  }
  const result = await resolveByHash({ hash: key });
  return { ok: true, source: 'kugou', mv: { ...result.mv, key }, streams: result.streams };
}

/* ---------------- B 站 ---------------- *
 * 搜索要带 buvid3（否则 0 结果），取流走 playurl 的 durl（fnval=1）——
 * 匿名就能拿到 1080P 单文件（带音轨），但 CDN 强校验 Referer，
 * 直接给 <video> 会 403，所以起一个只转发 bilivideo 的本机小代理。
 */

let biliCookie = '';
let biliAuth = null;
let biliProxy = null;
let biliProxyBase = '';
/** 当前 B 站账号档案（是否登录 / 昵称 / 是否大会员）。取流要按它选档，所以放在模块级。 */
let biliProfile = { loggedIn: false, nick: '', vip: false, vipLabel: '', expired: false };

function biliHeaders(extra) {
  const cookie = biliCookieString();
  return {
    'User-Agent': UA,
    Referer: 'https://www.bilibili.com/',
    Origin: 'https://www.bilibili.com',
    ...(cookie ? { Cookie: cookie } : {}),
    ...(extra || {}),
  };
}

/** 本机代理转发到 CDN 用的头：只补 UA / Referer / Range，不带登录态。
 *  取流那一步（playurl）才需要 cookie，CDN 地址本身已签名，只看 Referer / UA。 */
function biliCdnHeaders(range) {
  const headers = {
    'User-Agent': UA,
    Referer: 'https://www.bilibili.com/',
    // 别让上游自作主张压缩：Range + gzip 混在一起播放器会拿到半截
    'Accept-Encoding': 'identity',
  };
  if (range) headers.Range = range;
  return headers;
}

/** B 站画质档位：qn → 名字。会员档没大会员时平台会自己降级返回。 */
const BILI_QN = {
  127: { label: '8K', member: true },
  126: { label: '杜比视界', member: true },
  125: { label: 'HDR', member: true },
  120: { label: '4K', member: true },
  116: { label: '1080P60', member: true },
  112: { label: '1080P+', member: true },
  74: { label: '720P60', member: true },
  80: { label: '1080P', member: false },
  64: { label: '720P', member: false },
  32: { label: '480P', member: false },
  16: { label: '360P', member: false },
};

/** 登录态：SESSDATA 就够拿会员档；bili_jct / DedeUserID 顺手带上。 */
function biliCookieString() {
  const parts = [];
  if (biliCookie) parts.push(biliCookie);
  if (biliAuth && biliAuth.sessdata) {
    parts.push(`SESSDATA=${biliAuth.sessdata}`);
    if (biliAuth.biliJct) parts.push(`bili_jct=${biliAuth.biliJct}`);
    if (biliAuth.dedeUserId) parts.push(`DedeUserID=${biliAuth.dedeUserId}`);
  }
  return parts.join('; ');
}

async function readBiliAuth() {
  try {
    if (secretsRef && typeof secretsRef.get === 'function') {
      const raw = await secretsRef.get('biliAuth');
      if (raw) {
        const value = biliAuthFromRaw(raw);
        if (value && value.sessdata) {
          biliSecretBad = false;
          return value;
        }
        biliSecretBad = true;
      }
    }
  } catch {
    /* 凭证库读不到就当没登录 */
  }
  // 旧版明文迁移：读到就搬进凭证库，再把明文删掉。
  if (!storageRef) return null;
  try {
    const value = await storageRef.get('biliAuth');
    if (!value || typeof value !== 'object' || !value.sessdata) return null;
    await writeBiliAuth(value);
    try {
      await storageRef.delete('biliAuth');
    } catch {
      /* ignore */
    }
    return value;
  } catch {
    return null;
  }
}

async function writeBiliAuth(value) {
  biliAuth = value;
  if (!secretsRef || typeof secretsRef.set !== 'function') return false;
  try {
    await secretsRef.set('biliAuth', JSON.stringify(value));
    try {
      if (storageRef) await storageRef.delete('biliAuth');
    } catch {
      /* ignore */
    }
    return true;
  } catch {
    return false;
  }
}

async function clearBiliAuth() {
  biliAuth = null;
  try {
    // api.secrets 只有 get/has/set/subscribe，没有 delete：写空串就是清掉。
    if (secretsRef && typeof secretsRef.set === 'function') await secretsRef.set('biliAuth', '');
  } catch {
    /* ignore */
  }
  if (!storageRef) return;
  try {
    await storageRef.delete('biliAuth');
  } catch {
    /* ignore */
  }
}

async function ensureBiliCookie(force = false) {
  if (biliCookie && !force) return biliCookie;
  biliCookie = '';
  try {
    const json = JSON.parse(
      await requestText('https://api.bilibili.com/x/frontend/finger/spi', {
        'User-Agent': UA,
        Referer: 'https://www.bilibili.com/',
      }),
    );
    const buvid = json && json.data && json.data.b_3;
    if (buvid) biliCookie = `buvid3=${buvid}; b_nut=${Math.floor(Date.now() / 1000)}`;
  } catch {
    /* 拿不到就不缓存：以前这里落一枚写死的假 buvid 并一直留着，
       结果是每次搜索都被 B 站 412 拦，怎么重开都搜不到。下次再取。 */
  }
  return biliCookie;
}

/** durl 的 mid 形如 "4:5" 或 "1:02:03"。 */
function biliDurationSec(text) {
  const parts = String(text || '')
    .trim()
    .split(':')
    .map((n) => Number(n) || 0);
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return parts[0] || 0;
}

function ensureBiliProxy() {
  if (biliProxyBase) return Promise.resolve(biliProxyBase);
  return new Promise((resolve, reject) => {
    // 一次性口令：每次起代理现生成，只放进交给本模组渲染层的地址里，不落盘、不写日志。
    // 本机其他网页即便扫到端口，路径对不上就 404，拿不到任何转发。
    const token = crypto.randomBytes(24).toString('hex');
    const route = `/bili/${token}`;
    const server = http.createServer((req, res) => {
      try {
        const url = new URL(req.url, 'http://127.0.0.1');
        if (url.pathname !== route) {
          res.writeHead(404);
          res.end();
          return;
        }
        const target = new URL(String(url.searchParams.get('u') || ''));
        if (target.protocol !== 'https:' || !/\.bilivideo\.com$/i.test(target.hostname)) {
          res.writeHead(403);
          res.end();
          return;
        }
        const headers = biliCdnHeaders(req.headers.range);
        let headSent = false;
        const upstream = https.request(target, { headers, method: 'GET' }, (up) => {
          const out = { ...up.headers };
          delete out['set-cookie'];
          res.writeHead(up.statusCode || 200, out);
          headSent = true;
          up.pipe(res);
          up.on('error', () => {
            // 传到一半上游断了：只能把这条连接掐了，让播放器自己去触发 error
            try {
              res.destroy();
            } catch {
              /* ignore */
            }
          });
        });
        upstream.on('error', () => {
          if (headSent) {
            try {
              res.destroy();
            } catch {
              /* ignore */
            }
            return;
          }
          try {
            res.writeHead(502);
            res.end();
          } catch {
            /* ignore */
          }
        });
        // 空闲超时：暂停 / 缓冲时连接是闲着的，30s 太短会把还算活的链掐掉（播到一半卡住就是这个）
        upstream.setTimeout(120000, () => upstream.destroy(new Error('upstream idle timeout')));
        req.on('close', () => upstream.destroy());
        upstream.end();
      } catch {
        try {
          res.writeHead(400);
          res.end();
        } catch {
          /* ignore */
        }
      }
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      biliProxy = server;
      biliProxyBase = `http://127.0.0.1:${server.address().port}${route}`;
      resolve(biliProxyBase);
    });
  });
}

function closeBiliProxy() {
  if (!biliProxy) return;
  try {
    biliProxy.close();
  } catch {
    /* ignore */
  }
  biliProxy = null;
  biliProxyBase = '';
}

/** 搜视频（B 站）：MV 混在普通稿件里，靠标题 / UP 主 / 时长打分挑。 */
async function searchMvBili(keyword, limit = 20) {
  await ensureBiliCookie();
  const query = new URLSearchParams({
    search_type: 'video',
    keyword: String(keyword || '').trim(),
    page: '1',
  });
  const url = `https://api.bilibili.com/x/web-interface/search/type?${query.toString()}`;
  const grab = async () => {
    const raw = await requestText(url, biliHeaders());
    try {
      return JSON.parse(raw);
    } catch {
      return { code: -1, message: raw.slice(0, 60) };
    }
  };
  let json = await grab();
  if (json && (json.code === 412 || json.code === -412)) {
    // 指纹 cookie 被风控盯上了：重取一枚（buvid3 会变）再试一次，通常第二次就过
    await ensureBiliCookie(true);
    json = await grab();
  }
  if (!json || json.code !== 0) {
    throw new Error(`B 站搜索被拦（${(json && (json.message || json.code)) || '未知'}）`);
  }
  const list = (json.data && json.data.result) || [];
  return list
    .filter((item) => item && item.bvid)
    .map((item) => {
      const pic = String(item.pic || '').trim();
      return {
        source: 'bili',
        id: String(item.bvid),
        name: String(item.title || '').replace(/<[^>]+>/g, '').trim(),
        singer: String(item.author || '').trim(),
        durationSec: biliDurationSec(item.duration),
        cover: pic ? (pic.startsWith('//') ? `https:${pic}` : pic.replace(/^http:/i, 'https:')) : '',
        heat: Number(item.play) || 0,
        publishDate: item.pubdate ? new Date(item.pubdate * 1000).toISOString().slice(0, 10) : '',
        limit,
      };
    });
}

/** 当前登录账号信息：昵称 + 是否大会员（vip_label.text 形如「年度大会员」）。
 *  state: ok=凭证有效；expired=平台明确说没登录；unknown=没拿到结论（网络/风控）。 */
async function biliNavProbe() {
  try {
    const json = JSON.parse(
      await requestText('https://api.bilibili.com/x/web-interface/nav', biliHeaders()),
    );
    const code = Number(json && json.code);
    const d = json && json.data;
    if (code === -101) return { state: 'expired', code };
    if (!d) return { state: 'unknown', code };
    if (!d.isLogin) return { state: 'expired', code };
    return {
      state: 'ok',
      nick: String(d.uname || ''),
      vip: Boolean(d.vipStatus),
      vipLabel: String((d.vip_label && d.vip_label.text) || ''),
      money: Number(d.money) || 0,
    };
  } catch (err) {
    return { state: 'unknown', error: String((err && err.message) || err) };
  }
}

/** 取流（B 站）：view 拿 cid，playurl 拿 durl 单文件，地址过本机代理补 Referer。
 *  qn 不传时：登录了就要最高档（大会员给 4K），没登录就 80。 */
async function fetchBiliStreams(bvid, qn) {
  await ensureBiliCookie();
  const auth = await readBiliAuth();
  const wantQn = Number(qn) || (auth && auth.sessdata ? (biliProfile.vip ? 120 : 116) : 80);
  const view = JSON.parse(
    await requestText(
      `https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(bvid)}`,
      biliHeaders(),
    ),
  );
  if (!view || view.code !== 0 || !view.data) {
    throw new Error(`B 站详情失败：${(view && view.message) || '未知'}`);
  }
  const info = view.data;
  const cid = Number((info.pages && info.pages[0] && info.pages[0].cid) || info.cid) || 0;
  if (!cid) throw new Error('这支视频没有分 P，拿不到播放地址');

  const play = JSON.parse(
    await requestText(
      `https://api.bilibili.com/x/player/playurl?bvid=${encodeURIComponent(bvid)}&cid=${cid}&qn=${wantQn}&fnval=1&fourk=1`,
      biliHeaders(),
    ),
  );
  if (!play || play.code !== 0 || !play.data) {
    throw new Error(`B 站取流失败：${(play && play.message) || '未知'}`);
  }
  const segments = play.data.durl || [];
  if (!segments.length) throw new Error('这支视频没有可播的地址');
  if (segments.length > 1) throw new Error('这支视频被分段了，整段播不了');

  const base = await ensureBiliProxy();
  const quality = Number(play.data.quality) || 64;
  const accept = Array.isArray(play.data.accept_quality) ? play.data.accept_quality.map(Number) : [];
  // 可选档 = 平台支持、且不高于这次实际拿到的档位（会员档拿不到就不列出来骗人）
  const qualities = accept
    .filter((q) => q <= quality && BILI_QN[q])
    .map((q) => ({ qn: q, label: BILI_QN[q].label, member: Boolean(BILI_QN[q].member) }))
    .sort((a, b) => b.qn - a.qn);
  if (!qualities.length) qualities.push({ qn: quality, label: (BILI_QN[quality] || {}).label || '720P', member: false });
  const label = (BILI_QN[quality] && BILI_QN[quality].label) || '720P';
  const pic = String(info.pic || '').trim();

  return {
    streams: [
      {
        hash: String(bvid),
        level: quality,
        label,
        size: Number(segments[0].size) || 0,
        url: `${base}?u=${encodeURIComponent(segments[0].url)}`,
        backup: '',
      },
    ],
    qualities,
    qn: quality,
    cid,
    mv: {
      id: bvid,
      cid,
      qn: quality,
      name: String(info.title || ''),
      singer: String((info.owner && info.owner.name) || ''),
      durationMs: (Number(info.duration) || 0) * 1000,
      cover: pic ? (pic.startsWith('//') ? `https:${pic}` : pic.replace(/^http:/i, 'https:')) : '',
      publishTime: String(info.pubdate || ''),
      desc: String(info.desc || ''),
    },
  };
}

/** B 站：搜索 + 打分 + 顺着候选往下试。 */
async function resolveBySongBili(input) {
  const title = String(input.title || '').trim();
  const artist = String(input.artist || '').trim();
  const durationSec = Number(input.durationSec) || 0;
  if (!title) throw new Error('当前这首歌没有歌名');

  // 只搜「歌名 + 歌手」这一个关键词：B 站二次搜纯歌名会混进公考、翻唱、合集，列表前后两套看着像卡了
  const primary = `${title} ${artist}`.trim();
  const seen = new Set();
  const candidates = [];

  const absorb = (list) => {
    for (const item of list) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      candidates.push({
        ...item,
        score: scoreCandidate(item, { title, artist, durationSec }) + biliBoost(item, { durationSec }),
      });
    }
  };

  absorb(await searchMvBili(primary, 20));
  // 冷门歌第一轮就那么几条时才补搜歌名
  if (candidates.length < 6 && primary !== title) {
    absorb(await searchMvBili(title, 20));
  }

  candidates.sort((a, b) => b.score - a.score || b.heat - a.heat);

  let lastError = '';
  for (const candidate of candidates.slice(0, 4)) {
    try {
      const result = await fetchBiliStreams(candidate.id, input.qn);
      return {
        ok: true,
        source: 'bili',
        keyword: primary,
        matchScore: candidate.score,
        candidates: candidates.slice(0, 12),
        qualities: result.qualities,
        qn: result.qn,
        mv: {
          ...result.mv,
          name: result.mv.name || candidate.name,
          singer: result.mv.singer || candidate.singer,
          durationMs: result.mv.durationMs || candidate.durationSec * 1000,
          cover: result.mv.cover || candidate.cover,
          key: candidate.id,
        },
        streams: result.streams,
      };
    } catch (err) {
      lastError = String((err && err.message) || err);
    }
  }

  return {
    ok: false,
    source: 'bili',
    error: candidates.length
      ? `试了 ${Math.min(4, candidates.length)} 支都取不到流：${lastError}`
      : 'B 站那边没搜到这支 MV',
    candidates: candidates.slice(0, 12),
  };
}

/** 搜 MV：按来源分发。 */
async function searchBySource(source, keyword, pageSize) {
  if (source === 'netease') return searchMvNetease(keyword, pageSize);
  if (source === 'qq') return searchMvQQ(keyword, pageSize);
  if (source === 'bili') return searchMvBili(keyword, pageSize);
  return searchMv(keyword, pageSize);
}

module.exports = function activate(runtime) {
  const host = (runtime.host && runtime.host.folium) || { major: 1, minor: 0 };
  storageRef = runtime.storage || null;
  secretsRef = runtime.secrets || null;
  runtime.log.info(
    `MV 影院：main 入口已启动（Folium ${host.major}.${host.minor}；凭证库 ${secretsRef ? '可用' : '不可用'}；片源 酷狗 / 网易云 / QQ 音乐 / B站）`,
  );

  /* ---------------- QQ 登录 ---------------- *
   * 主进程开一个网页小窗，用户用手机 QQ 扫码登录 y.qq.com；
   * 每 1.2 秒读一次该会话的 cookie，看到 qm_keyst 就说明登录成功，
   * 存进模组数据文件（下次启动直接用），窗口自动关。
   * 打开时匿名只有 360P/480P/720P；登录后会员账号才有 1080P 起的高档。
   */

  const QQ_LOGIN_PARTITION = 'persist:folia-qq-mv-login';
  let loginWin = null;
  let loginTimer = null;
  let loginDeadline = 0;
  let loginError = '';
  let loginProfile = { loggedIn: false, nick: '', uin: '' };

  const errText = (err) => String((err && err.message) || err);

  const decodeNick = (value) => {
    try {
      return decodeURIComponent(String(value || ''));
    } catch {
      return String(value || '');
    }
  };

  function stopLoginWatch() {
    if (loginTimer) {
      clearInterval(loginTimer);
      loginTimer = null;
    }
  }

  function loginState() {
    return {
      loggedIn: Boolean(loginProfile.loggedIn),
      nick: String(loginProfile.nick || ''),
      uin: loginProfile.uin ? `****${String(loginProfile.uin).slice(-4)}` : '',
      loggingIn: Boolean(loginWin),
      error: loginError,
      /* 凭证库里有值但认不出来（手贴格式错）：前端提示一次，不反复弹 */
      badSecret: Boolean(qqSecretBad),
    };
  }

  async function loadProfile() {
    const auth = await readQQAuth();
    loginProfile = auth
      ? { loggedIn: true, nick: String(auth.nick || ''), uin: String(auth.uin || '') }
      : { loggedIn: false, nick: '', uin: '' };
  }

  function readCookieMap(ses) {
    return ses.cookies.get({}).then((all) => {
      const map = {};
      for (const c of all) if (!map[c.name]) map[c.name] = c.value;
      return map;
    });
  }

  async function openLoginWindow() {
    if (loginWin) return { ok: true, already: true };
    loginError = '';
    let electron;
    try {
      electron = require('electron');
    } catch (err) {
      return { ok: false, error: `宿主不允许开登录窗口：${errText(err)}` };
    }
    const { BrowserWindow, session } = electron;
    if (!BrowserWindow || !session) return { ok: false, error: '宿主没有提供窗口能力' };

    const ses = session.fromPartition(QQ_LOGIN_PARTITION);
    try {
      loginWin = new BrowserWindow({
        width: 480,
        height: 760,
        minWidth: 380,
        minHeight: 520,
        title: '登录 QQ 音乐（手机 QQ 扫码）',
        autoHideMenuBar: true,
        backgroundColor: '#111114',
        webPreferences: {
          partition: QQ_LOGIN_PARTITION,
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        },
      });
    } catch (err) {
      loginWin = null;
      return { ok: false, error: `开窗失败：${errText(err)}` };
    }

    loginWin.setMenuBarVisibility?.(false);
    loginWin.on('closed', () => {
      loginWin = null;
      stopLoginWatch();
    });

    try {
      await loginWin.loadURL('https://y.qq.com/');
    } catch {
      // 页面加载失败也继续等，用户可以在窗口里重试
    }

    loginDeadline = Date.now() + 180000;
    loginTimer = setInterval(async () => {
      if (!loginWin) {
        stopLoginWatch();
        return;
      }
      if (Date.now() > loginDeadline) {
        stopLoginWatch();
        loginError = '等了 3 分钟没等到扫码，重新点一次登录';
        try {
          loginWin.close();
        } catch {
          /* ignore */
        }
        return;
      }
      let map = {};
      try {
        map = await readCookieMap(ses);
      } catch {
        return;
      }
      const keyst = map.qm_keyst || map.qqmusic_key;
      if (!keyst) return;
      const auth = {
        keyst,
        uin: map.uin || map.qqmusic_uin || '',
        nick: decodeNick(map.qqmusic_nick),
        savedAt: Date.now(),
      };
      await writeQQAuth(auth);
      loginProfile = { loggedIn: true, nick: auth.nick, uin: auth.uin };
      loginError = '';
      stopLoginWatch();
      try {
        loginWin.close();
      } catch {
        /* ignore */
      }
    }, 1200);

    return { ok: true };
  }

  loadProfile().catch(() => {});

  runtime.rpc.handle('qqLoginStart', async () => {
    try {
      return await openLoginWindow();
    } catch (err) {
      loginError = errText(err);
      return { ok: false, error: loginError };
    }
  });

  runtime.rpc.handle('qqLoginStatus', async () => loginState());

  runtime.rpc.handle('qqLogout', async () => {
    await clearQQAuth();
    loginProfile = { loggedIn: false, nick: '', uin: '' };
    if (loginWin) {
      try {
        loginWin.close();
      } catch {
        /* ignore */
      }
    }
    return { ok: true };
  });

  /* ---------------- B 站登录 ---------------- *
   * 和 QQ 同一套：开网页小窗，用户用哔哩哔哩 App 扫码；轮询该会话的
   * SESSDATA，拿到就存起来。登录后 playurl 才给 1080P60 / 4K 这些大会员档，
   * 没登录一律只有 1080P。窗口用完自动关。
   */

  const BILI_LOGIN_PARTITION = 'persist:folia-bili-mv-login';
  let biliLoginWin = null;
  let biliLoginTimer = null;
  let biliLoginDeadline = 0;
  let biliLoginError = '';
  biliProfile = { loggedIn: false, nick: '', vip: false, vipLabel: '', expired: false };

  function stopBiliWatch() {
    if (biliLoginTimer) {
      clearInterval(biliLoginTimer);
      biliLoginTimer = null;
    }
  }

  function biliLoginState() {
    return {
      loggedIn: Boolean(biliProfile.loggedIn),
      nick: String(biliProfile.nick || ''),
      vip: Boolean(biliProfile.vip),
      vipLabel: String(biliProfile.vipLabel || ''),
      loggingIn: Boolean(biliLoginWin),
      expired: Boolean(biliProfile.expired),
      error: biliLoginError,
      /* 凭证库里有值但认不出来（手贴格式错）：前端提示一次，不反复弹 */
      badSecret: Boolean(biliSecretBad),
    };
  }

  /* 校验一次凭证（节流，避免前端轮询把 nav 打爆）。
     只有在「本地有凭证、当前显示未登录、且没被平台明确判过期」时才去试：
     成功就恢复登录态，失败不改状态，免得一次网络抖动把用户踢下线。 */
  let biliProbeAt = 0;
  let biliProbing = null;
  async function revalidateBiliAuth() {
    if (biliProbing) return biliProbing;
    biliProbing = (async () => {
      const auth = await readBiliAuth();
      if (!auth) return false;
      biliAuth = auth;
      await ensureBiliCookie().catch(() => {});
      const nav = await biliNavProbe();
      if (nav.state === 'ok') {
        biliProfile = { loggedIn: true, nick: nav.nick, vip: nav.vip, vipLabel: nav.vipLabel, expired: false };
        await writeBiliAuth({ ...auth, nick: nav.nick, vip: nav.vip, vipLabel: nav.vipLabel }).catch(() => {});
        return true;
      }
      if (nav.state === 'expired') {
        biliProfile = { loggedIn: false, nick: '', vip: false, vipLabel: '', expired: true };
      }
      return false;
    })().finally(() => {
      biliProbing = null;
      biliProbeAt = Date.now();
    });
    return biliProbing;
  }

  async function biliLoginStateLive() {
    if (
      biliAuth &&
      !biliProfile.loggedIn &&
      !biliProfile.expired &&
      !biliLoginWin &&
      Date.now() - biliProbeAt > 3000
    ) {
      await revalidateBiliAuth().catch(() => {});
    }
    return biliLoginState();
  }

  async function loadBiliProfile() {
    const auth = await readBiliAuth();
    biliAuth = auth || null;
    if (!auth) {
      biliProfile = { loggedIn: false, nick: '', vip: false, vipLabel: '', expired: false };
      return;
    }
    // 凭证在就先按「已登录」显示，别等 nav：启动那一下外网/风控抖一下，
    // nav 拿不到结论就把人判成未登录，用户又得白扫一次码。
    biliProfile = {
      loggedIn: true,
      nick: String(auth.nick || ''),
      vip: Boolean(auth.vip),
      vipLabel: String(auth.vipLabel || ''),
      expired: false,
    };
    await ensureBiliCookie().catch(() => {});
    const nav = await biliNavProbe();
    if (nav.state === 'ok') {
      biliProfile = { loggedIn: true, nick: nav.nick, vip: nav.vip, vipLabel: nav.vipLabel, expired: false };
      await writeBiliAuth({ ...auth, nick: nav.nick, vip: nav.vip, vipLabel: nav.vipLabel }).catch(() => {});
    } else if (nav.state === 'expired') {
      // 平台明确说没登录：凭证真过期了，留着存档等用户重扫
      biliProfile = { loggedIn: false, nick: '', vip: false, vipLabel: '', expired: true };
    }
  }

  async function openBiliLoginWindow() {
    if (biliLoginWin) return { ok: true, already: true };
    biliLoginError = '';
    let electron;
    try {
      electron = require('electron');
    } catch (err) {
      return { ok: false, error: `宿主不允许开登录窗口：${errText(err)}` };
    }
    const { BrowserWindow, session } = electron;
    if (!BrowserWindow || !session) return { ok: false, error: '宿主没有提供窗口能力' };

    const ses = session.fromPartition(BILI_LOGIN_PARTITION);
    // 每次开窗都先把这套会话的 cookie 清干净：不清的话，里面残留的 SESSDATA
    // 会在 1 秒内把这个窗顶成「已登录」并秒关，用户根本看不到二维码。
    try {
      if (ses && typeof ses.clearStorageData === 'function') {
        await ses.clearStorageData({ storages: ['cookies'] });
      }
      if (ses && ses.cookies && typeof ses.cookies.flushStore === 'function') {
        await ses.cookies.flushStore();
      }
    } catch {
      /* 清不掉也继续，只是可能被旧 cookie 顶掉 */
    }
    try {
      biliLoginWin = new BrowserWindow({
        width: 480,
        height: 760,
        minWidth: 380,
        minHeight: 520,
        title: '登录哔哩哔哩（App 扫码）',
        autoHideMenuBar: true,
        backgroundColor: '#111114',
        webPreferences: {
          partition: BILI_LOGIN_PARTITION,
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        },
      });
    } catch (err) {
      biliLoginWin = null;
      return { ok: false, error: `开窗失败：${errText(err)}` };
    }

    biliLoginWin.setMenuBarVisibility?.(false);
    biliLoginWin.on('closed', () => {
      biliLoginWin = null;
      stopBiliWatch();
    });

    try {
      await biliLoginWin.loadURL('https://passport.bilibili.com/login');
    } catch {
      // 页面没加载出来也继续轮询，用户可以在窗口里刷新
    }

    biliLoginDeadline = Date.now() + 180000;
    biliLoginTimer = setInterval(async () => {
      if (!biliLoginWin) {
        stopBiliWatch();
        return;
      }
      if (Date.now() > biliLoginDeadline) {
        stopBiliWatch();
        biliLoginError = '等了 3 分钟没等到扫码，重新点一次登录';
        try {
          biliLoginWin.close();
        } catch {
          /* ignore */
        }
        return;
      }
      let map = {};
      try {
        map = await readCookieMap(ses);
      } catch {
        return;
      }
      const sessdata = String(map.SESSDATA || '').trim();
      if (!sessdata) return;
      const auth = {
        sessdata,
        biliJct: String(map.bili_jct || ''),
        dedeUserId: String(map.DedeUserID || ''),
        savedAt: Date.now(),
      };
      biliAuth = auth;
      await writeBiliAuth(auth);
      const nav = await biliNav();
      biliProfile = nav
        ? { loggedIn: true, nick: nav.nick, vip: nav.vip, vipLabel: nav.vipLabel }
        : { loggedIn: true, nick: String(auth.nick || ''), vip: false, vipLabel: '' };
      if (nav) await writeBiliAuth({ ...auth, ...{ nick: nav.nick, vip: nav.vip, vipLabel: nav.vipLabel } }).catch(() => {});
      biliLoginError = '';
      stopBiliWatch();
      try {
        biliLoginWin.close();
      } catch {
        /* ignore */
      }
    }, 1200);

    return { ok: true };
  }

  loadBiliProfile().catch(() => {});

  runtime.rpc.handle('biliLoginStart', async () => {
    try {
      return await openBiliLoginWindow();
    } catch (err) {
      biliLoginError = errText(err);
      return { ok: false, error: biliLoginError };
    }
  });

  runtime.rpc.handle('biliLoginStatus', async () => biliLoginStateLive());

  /** 退出登录时把登录窗那套会话的 cookie 一并清掉。
   *  不清的话，下次点「登录」会被这个会话里残留的 SESSDATA 立刻顶回来，像退不掉一样。 */
  async function clearBiliPartition() {
    let electron;
    try {
      electron = require('electron');
    } catch {
      return;
    }
    const session = electron && electron.session;
    if (!session || typeof session.fromPartition !== 'function') return;
    try {
      const ses = session.fromPartition(BILI_LOGIN_PARTITION);
      if (ses && typeof ses.clearStorageData === 'function') {
        await ses.clearStorageData({ storages: ['cookies'] });
      }
    } catch {
      /* ignore */
    }
  }

  runtime.rpc.handle('biliLogout', async () => {
    await clearBiliAuth();
    await clearBiliPartition();
    biliProfile = { loggedIn: false, nick: '', vip: false, vipLabel: '', expired: false };
    if (biliLoginWin) {
      try {
        biliLoginWin.close();
      } catch {
        /* ignore */
      }
    }
    return { ok: true };
  });

  /** 换 B 站档位：按 qn 重新取一条流。 */
  runtime.rpc.handle('biliQuality', async (input) => {
    try {
      const bvid = String((input && input.bvid) || '').trim();
      if (!bvid) return { ok: false, error: '缺少视频 id' };
      const result = await fetchBiliStreams(bvid, Number((input && input.qn) || 0));
      return {
        ok: true,
        streams: result.streams,
        qualities: result.qualities,
        qn: result.qn,
        mv: result.mv,
      };
    } catch (err) {
      return { ok: false, error: errText(err) };
    }
  });

  /* ---------------- B 站互动：点赞 / 投币 / 收藏 / 弹幕 / 在线人数 ---------------- */

  async function biliNeedAuth() {
    const auth = await readBiliAuth();
    if (!auth || !auth.sessdata) throw new Error('要先登录 B 站才能用这个');
    return auth;
  }

  async function biliAidOf(input) {
    const direct = Number((input && input.aid) || 0);
    if (direct > 0) return direct;
    const bvid = String((input && input.bvid) || '').trim();
    if (!bvid) throw new Error('缺少视频 id');
    const view = JSON.parse(
      await requestText(
        `https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(bvid)}`,
        biliHeaders(),
      ),
    );
    if (!view || view.code !== 0 || !view.data) throw new Error('拿不到这支视频的 aid');
    return Number(view.data.aid) || 0;
  }

  async function biliFavFolderId(auth) {
    const json = JSON.parse(
      await requestText(
        `https://api.bilibili.com/x/v3/fav/folder/created/list-all?up_mid=${auth.dedeUserId}`,
        biliHeaders(),
      ),
    );
    const list = (json && json.data && json.data.list) || [];
    const fid = Number((list[0] && list[0].id) || 0);
    if (!fid) throw new Error('这个账号没有默认收藏夹');
    return fid;
  }

  async function biliDoLike(aid, on) {
    const auth = await biliNeedAuth();
    const res = await postForm(
      'https://api.bilibili.com/x/web-interface/archive/like',
      { aid: String(aid), like: on ? '1' : '2', csrf: auth.biliJct },
      biliHeaders(),
    );
    const json = JSON.parse(res.text);
    if (!json || json.code !== 0) {
      // 「重复点赞」= 本来就是赞着的，对三连来说等同成功，不该报失败
      const msg = String((json && json.message) || '');
      if (on && (msg.includes('重复') || Number(json && json.code) === 65004)) return;
      throw new Error(msg || '点赞没成功');
    }
  }

  /** 这稿已经投过几枚（0 / 1 / 2）。拿不到返回 null，按未知处理。 */
  async function biliCoinsAlready(aid) {
    try {
      const json = JSON.parse(
        await requestText(
          `https://api.bilibili.com/x/web-interface/archive/coins?aid=${encodeURIComponent(String(aid))}`,
          biliHeaders(),
        ),
      );
      if (!json || json.code !== 0) return null;
      return Math.max(0, Math.min(2, Number(json.data && json.data.multiply) || 0));
    } catch {
      return null;
    }
  }

  async function biliDoCoin(aid, count, alsoLike) {
    const auth = await biliNeedAuth();
    let n = Math.max(1, Math.min(2, Number(count) || 2));
    // 每人每稿最多 2 枚。先看已经投了几枚，只补差额：
    // 已投 1 枚时再传 multiply=2 会被平台回「非法的投币数量」。
    const already = await biliCoinsAlready(aid);
    if (already !== null) {
      const left = 2 - already;
      if (left <= 0) return 0;
      n = Math.min(n, left);
    }
    const res = await postForm(
      'https://api.bilibili.com/x/web-interface/coin/add',
      {
        aid: String(aid),
        multiply: String(n),
        select_like: alsoLike ? '1' : '0',
        cross_domain: 'true',
        csrf: auth.biliJct,
      },
      biliHeaders(),
    );
    const json = JSON.parse(res.text);
    if (!json || json.code !== 0) {
      const msg = String((json && (json.message || (json.data && json.data.toast_msg))) || '');
      // 已投满 / 数量超限：这稿不能再投了，对三连来说不是失败
      if (
        msg.includes('投币上限') ||
        msg.includes('已经投过') ||
        msg.includes('非法的投币数量') ||
        msg.includes('超过投币')
      ) {
        return 0;
      }
      throw new Error(msg || '投币没成功');
    }
    return n;
  }

  async function biliDoFav(aid, on) {
    const auth = await biliNeedAuth();
    const fid = await biliFavFolderId(auth);
    const form = { rid: String(aid), type: '2', csrf: auth.biliJct };
    if (on) form.add_media_ids = String(fid);
    else form.del_media_ids = String(fid);
    const res = await postForm('https://api.bilibili.com/x/v3/fav/resource/deal', form, biliHeaders());
    const json = JSON.parse(res.text);
    if (!json || json.code !== 0) throw new Error((json && json.message) || '收藏没成功');
    return Number((json.data && json.data.success_num) || 0);
  }

  /** 收藏状态：`resource/ids` 已经返 -400 了，改成翻默认收藏夹列表找 aid（默认夹几十条，最多 6 页）。 */
  async function biliIsFaved(aid, auth) {
    const fid = await biliFavFolderId(auth);
    for (let pn = 1; pn <= 6; pn += 1) {
      const json = JSON.parse(
        await requestText(
          `https://api.bilibili.com/x/v3/fav/resource/list?media_id=${fid}&pn=${pn}&ps=20&platform=web`,
          biliHeaders(),
        ),
      );
      if (!json || json.code !== 0) return null;
      const list = (json.data && json.data.medias) || [];
      if (!list.length) return false;
      if (list.some((item) => Number(item.id) === Number(aid))) return true;
      if (list.length < 20) return false;
    }
    return false;
  }

  /** 一支视频的全部互动数据：数字 + 我赞过没有 / 藏过没有 + 硬币余额。 */
  runtime.rpc.handle('biliStat', async (input) => {
    try {
      await ensureBiliCookie();
      const auth = await readBiliAuth();
      const bvid = String((input && input.bvid) || '').trim();
      if (!bvid) throw new Error('缺少视频 id');
      const view = JSON.parse(
        await requestText(
          `https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(bvid)}`,
          biliHeaders(),
        ),
      );
      if (!view || view.code !== 0 || !view.data) throw new Error('拿不到视频数据');
      const data = view.data;
      const stat = data.stat || {};
      const out = {
        ok: true,
        aid: Number(data.aid) || 0,
        bvid,
        cid:
          Number((input && input.cid) || 0) ||
          Number((data.pages && data.pages[0] && data.pages[0].cid) || data.cid) ||
          0,
        view: Number(stat.view) || 0,
        like: Number(stat.like) || 0,
        coin: Number(stat.coin) || 0,
        favorite: Number(stat.favorite) || 0,
        danmaku: Number(stat.danmaku) || 0,
        hasLike: null,
        faved: null,
        money: null,
      };
      if (auth && auth.sessdata && out.aid) {
        try {
          const r = JSON.parse(
            await requestText(
              `https://api.bilibili.com/x/web-interface/archive/has/like?aid=${out.aid}`,
              biliHeaders(),
            ),
          );
          if (r && r.code === 0) out.hasLike = r.data === 1;
        } catch {
          /* 单步失败不影响其它 */
        }
        try {
          const r = JSON.parse(
            await requestText(
              `https://api.bilibili.com/x/v3/fav/resource/ids?rid=${out.aid}&type=2`,
              biliHeaders(),
            ),
          );
          if (r && r.code === 0) out.faved = Array.isArray(r.data) && r.data.length > 0;
        } catch {
          /* ignore */
        }
        if (out.faved === null) {
          try {
            out.faved = await biliIsFaved(out.aid, auth);
          } catch {
            /* ignore */
          }
        }
        try {
          const r = JSON.parse(
            await requestText('https://api.bilibili.com/x/web-interface/nav', biliHeaders()),
          );
          if (r && r.code === 0 && r.data) out.money = Number(r.data.money) || 0;
        } catch {
          /* ignore */
        }
      }
      return out;
    } catch (err) {
      return { ok: false, error: errText(err) };
    }
  });

  runtime.rpc.handle('biliLike', async (input) => {
    try {
      const aid = await biliAidOf(input);
      const on = Boolean(input && input.on);
      await biliDoLike(aid, on);
      return { ok: true, aid, liked: on };
    } catch (err) {
      return { ok: false, error: errText(err) };
    }
  });

  runtime.rpc.handle('biliCoin', async (input) => {
    try {
      const aid = await biliAidOf(input);
      const n = await biliDoCoin(aid, Number((input && input.count) || 2), Boolean(input && input.like));
      return { ok: true, aid, coin: n };
    } catch (err) {
      return { ok: false, error: errText(err) };
    }
  });

  runtime.rpc.handle('biliFav', async (input) => {
    try {
      const aid = await biliAidOf(input);
      const on = input && input.on !== false;
      const successNum = await biliDoFav(aid, on);
      return { ok: true, aid, faved: on, successNum };
    } catch (err) {
      return { ok: false, error: errText(err) };
    }
  });

  /** 长按赞：一键三连（赞 + 2 币 + 收藏），每步单独回报，不能因为一步失败就谎报全成。 */
  runtime.rpc.handle('biliTriple', async (input) => {
    try {
      const aid = await biliAidOf(input);
      const steps = [];
      let okCount = 0;
      try {
        await biliDoLike(aid, true);
        steps.push('赞');
        okCount += 1;
      } catch (err) {
        steps.push(`赞失败（${String((err && err.message) || err)}）`);
      }
      try {
        const n = await biliDoCoin(aid, 2, true);
        steps.push(n > 0 ? `币×${n}` : '币已投满');
        okCount += 1;
      } catch (err) {
        steps.push(`币失败（${String((err && err.message) || err)}）`);
      }
      try {
        await biliDoFav(aid, true);
        steps.push('藏');
        okCount += 1;
      } catch (err) {
        steps.push(`藏失败（${String((err && err.message) || err)}）`);
      }
      return { ok: okCount > 0, aid, steps, okCount };
    } catch (err) {
      return { ok: false, error: errText(err) };
    }
  });

  /** 弹幕池：拉 XML 解成 [{t, mode, size, color, text}]，客户端自己按播放时间往上飘。 */
  runtime.rpc.handle('biliDanmaku', async (input) => {
    try {
      const cid = Number((input && input.cid) || 0);
      if (!cid) throw new Error('缺少 cid');
      const xml = await requestText(
        `https://api.bilibili.com/x/v1/dm/list.so?oid=${cid}`,
        biliHeaders(),
        20000,
      );
      const list = [];
      const re = /<d\s+p="([^"]*)"[^>]*>([^<]*)<\/d>/g;
      let m = re.exec(xml);
      while (m) {
        const parts = String(m[1]).split(',');
        const t = Number(parts[0]);
        if (Number.isFinite(t) && t >= 0) {
          const text = decodeXmlText(m[2]).replace(/\s+/g, ' ').trim();
          if (text) {
            list.push({
              t: Math.round(t * 100) / 100,
              mode: Number(parts[1]) || 1,
              size: Number(parts[2]) || 25,
              color: Number(parts[3]) || 16777215,
              text: text.slice(0, 100),
            });
          }
        }
        if (list.length >= 4000) break;
        m = re.exec(xml);
      }
      list.sort((a, b) => a.t - b.t);
      return { ok: true, cid, count: list.length, danmaku: list };
    } catch (err) {
      return { ok: false, error: errText(err) };
    }
  });

  /** 同时在线人数（网页上那句「N 人正在看」）。 */
  runtime.rpc.handle('biliOnline', async (input) => {
    try {
      const cid = Number((input && input.cid) || 0);
      const bvid = String((input && input.bvid) || '').trim();
      if (!cid) throw new Error('缺少 cid');
      const json = JSON.parse(
        await requestText(
          `https://api.bilibili.com/x/player/online/total?cid=${cid}${bvid ? `&bvid=${encodeURIComponent(bvid)}` : ''}`,
          biliHeaders(),
        ),
      );
      const data = (json && json.data) || {};
      const probe = String(data.total || '').replace(/[^\d]/g, '');
      return {
        ok: true,
        total: probe,
        count: Number(data.count) || Number(probe) || 0,
      };
    } catch (err) {
      return { ok: false, error: errText(err) };
    }
  });

  /** 发一条弹幕（进度按毫秒传，跟网页一致）。 */
  runtime.rpc.handle('biliSendDanmaku', async (input) => {
    try {
      const auth = await biliNeedAuth();
      const cid = Number((input && input.cid) || 0);
      const text = String((input && input.text) || '').trim();
      if (!cid) throw new Error('缺少 cid');
      if (!text) throw new Error('弹幕不能是空的');
      if (text.length > 100) throw new Error('弹幕最长 100 个字');
      const progress = Math.max(0, Math.round(Number((input && input.progressMs) || 0)));
      const res = await postForm(
        'https://api.bilibili.com/x/v2/dm/post',
        {
          type: '1',
          oid: String(cid),
          msg: text,
          bvid: String((input && input.bvid) || ''),
          progress: String(progress),
          color: String(Number((input && input.color) || 16777215)),
          fontsize: '25',
          pool: '0',
          mode: '1',
          plat: '1',
          csrf: auth.biliJct,
        },
        biliHeaders(),
      );
      const json = JSON.parse(res.text);
      if (!json || json.code !== 0) {
        throw new Error((json && json.message) || '弹幕没发出去');
      }
      return { ok: true, cid, text };
    } catch (err) {
      return { ok: false, error: errText(err) };
    }
  });

  if (typeof runtime.onDispose === 'function') {
    runtime.onDispose(() => {
      closeBiliProxy();
      stopLoginWatch();
      stopBiliWatch();
      if (loginWin) {
        try {
          loginWin.close();
        } catch {
          /* ignore */
        }
        loginWin = null;
      }
      if (biliLoginWin) {
        try {
          biliLoginWin.close();
        } catch {
          /* ignore */
        }
        biliLoginWin = null;
      }
    });
  }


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

  runtime.rpc.handle('resolveByKey', async (input) => {
    try {
      return await resolveByKey(input || {});
    } catch (err) {
      runtime.log.error('resolveByKey 失败', String((err && err.stack) || err));
      return { ok: false, error: String((err && err.message) || err) };
    }
  });

  runtime.rpc.handle('mvCovers', async (input) => {
    try {
      const source = String((input && input.source) || 'kugou');
      const keys = Array.isArray(input && input.keys) ? input.keys : [];
      if (source !== 'kugou' || !keys.length) return { ok: true, covers: {} };
      return { ok: true, covers: await fetchKugouCovers(keys) };
    } catch (err) {
      return { ok: false, covers: {}, error: String((err && err.message) || err) };
    }
  });

  runtime.rpc.handle('searchMv', async (input) => {
    try {
      const source = String((input && input.source) || 'kugou');
      const list = await searchBySource(source, String((input && input.keyword) || ''), Number((input && input.pageSize) || 20));
      return { ok: true, source, results: list };
    } catch (err) {
      return { ok: false, error: String((err && err.message) || err), results: [] };
    }
  });
};
