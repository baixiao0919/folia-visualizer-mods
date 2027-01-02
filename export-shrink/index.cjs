// mods/export-shrink/index.cjs
// 主进程：盯着导出目录，新片子落稳后自动用 ffmpeg 瘦身。
// 两种口径：
//   lossless —— 只重新封容器（-c copy），视频/音频码流一个字节都不动；
//   visual   —— libx264 CRF 重编视频、音频原样 copy，编完用 SSIM + PSNR 双指标跟原片比对，
//               两项都得有效且都过线，否则整份作废，绝不拿有损结果替换原片。
//
// 处理范围：默认只处理「运行期间新出现的文件」；目录里原本就有的历史片子必须用户手动点一次
// 「扫描现有视频」才会动。临时文件按任务独占命名，提交一律不覆盖，失败会把原片放回原位并如实报错。

'use strict';

const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const { execFile, spawn } = require('node:child_process');

const FFMPEG_NAME = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
const VIDEO_EXT = new Set(['.mp4', '.webm', '.mov', '.m4v', '.mkv']);
// 妙控窗是边录边写同一个文件：只要 size 连续两轮不变就认为写完了，
// 所以轮询要勤、落稳门槛要短，导出停下来三四秒内就能开压。
const POLL_MS = 1000;
const SETTLE_MS = 1500;

const defaults = {
  enabled: true,
  mode: 'visual',
  crf: 18,
  ssimMin: 0.98,
  psnrMin: 45,
  extraDirs: '',
  ffmpegPath: '',
  replaceOriginal: false,
  // 「视频」根目录里可能混着别的软件写的片子，默认不盯；要用得自己打开一次。
  watchVideosRoot: false,
};

const exists = async (p) => {
  try { return (await fsp.stat(p)).isFile(); } catch { return false; }
};
const isDir = async (p) => {
  try { return (await fsp.stat(p)).isDirectory(); } catch { return false; }
};
const cleanPath = (v) => String(v || '').trim().replace(/^["']+|["']+$/g, '').trim();
const mb = (n) => Math.round((Number(n) || 0) / 1048576 * 10) / 10;

/**
 * 半路被掐掉的 ffmpeg（faststart 第二趟还没写完）会留下一个没有 moov 的壳子。
 * 只认 moov 在文件头附近的结果，别把坏文件当成品端出去。
 */
const hasMoov = async (file) => {
  let handle;
  try {
    handle = await fsp.open(file, 'r');
    const size = (await handle.stat()).size;
    const head = Buffer.alloc(Math.min(size, 8 * 1024 * 1024));
    await handle.read(head, 0, head.length, 0);
    if (head.includes(Buffer.from('moov'))) return true;
    // 没开 faststart 的片子 moov 在尾部
    const tailLen = Math.min(size, 8 * 1024 * 1024);
    const tail = Buffer.alloc(tailLen);
    await handle.read(tail, 0, tailLen, size - tailLen);
    return tail.includes(Buffer.from('moov'));
  } catch {
    return false;
  } finally {
    try { await handle?.close(); } catch { /* 忽略 */ }
  }
};

/* ---------------- 不覆盖写入 ---------------- */

/**
 * 把 from 提交到 dir 下的 base+ext，绝不覆盖已有文件：
 * 先尝试硬链接（同目录、同盘，原子且遇同名直接 EEXIST），
 * 宿主的盘不支持硬链接时退到 COPYFILE_EXCL（独占创建，同样不会覆盖）。
 * 同名被占了就往后挑 `base (1)`、`base (2)`…… 最多 200 次。
 */
const commitUnique = async (from, dir, base, ext) => {
  for (let i = 0; i < 200; i += 1) {
    const target = path.join(dir, i === 0 ? `${base}${ext}` : `${base} (${i})${ext}`);
    let linked = false;
    try {
      await fsp.link(from, target);
      linked = true;
    } catch (error) {
      if (error?.code === 'EEXIST') continue;
      if (error?.code === 'EPERM' || error?.code === 'ENOSYS' || error?.code === 'EXDEV' || error?.code === 'EACCES') {
        try {
          await fsp.copyFile(from, target, fs.constants.COPYFILE_EXCL);
          linked = true;
        } catch (copyError) {
          if (copyError?.code === 'EEXIST') continue;
          throw copyError;
        }
      } else {
        throw error;
      }
    }
    if (linked) {
      try { await fsp.unlink(from); } catch { /* 源留一份也不影响结果 */ }
      return target;
    }
  }
  throw new Error('commit-conflict');
};

/* ---------------- ffmpeg 定位 ---------------- */

const probeEncoders = (ffmpegPath) => new Promise((resolve) => {
  execFile(ffmpegPath, ['-hide_banner', '-encoders'], { timeout: 10000, windowsHide: true }, (error, stdout) => {
    if (error) { resolve({ ok: false }); return; }
    const text = String(stdout || '');
    resolve({
      ok: true,
      libx264: /\blibx264\b/.test(text),
      nvenc: /\bh264_nvenc\b/.test(text),
      mf: /\bh264_mf\b/.test(text),
    });
  });
});

const hostCandidates = () => {
  const out = [];
  const push = (v) => { if (v) out.push(v); };
  try {
    if (process.resourcesPath) {
      push(path.join(process.resourcesPath, 'ffmpeg', FFMPEG_NAME));
      push(path.join(process.resourcesPath, 'app.asar.unpacked', 'ffmpeg-8.1.2', FFMPEG_NAME));
    }
  } catch { /* 忽略 */ }
  try {
    if (process.execPath) push(path.join(path.dirname(process.execPath), 'resources', 'ffmpeg', FFMPEG_NAME));
  } catch { /* 忽略 */ }
  try {
    const { app } = require('electron');
    push(path.join(app.getPath('userData'), 'ffmpeg', FFMPEG_NAME));
  } catch { /* 忽略 */ }
  return out;
};

const findByCandidate = async (candidate) => {
  const value = cleanPath(candidate);
  if (!value || !(await exists(value))) return null;
  const probe = await probeEncoders(value);
  return probe.ok ? { path: value, probe } : null;
};

const findOnPath = () => new Promise((resolve) => {
  execFile(process.platform === 'win32' ? 'where' : 'which', [FFMPEG_NAME.replace(/\.exe$/, '')], { timeout: 8000, windowsHide: true }, (error, stdout) => {
    if (error) { resolve(null); return; }
    resolve(String(stdout || '').split(/\r?\n/).map((l) => l.trim()).find(Boolean) || null);
  });
});

let ffmpegCache = null;
const resolveFfmpeg = async (explicit) => {
  const wanted = cleanPath(explicit);
  if (ffmpegCache && ffmpegCache.path === wanted && await exists(ffmpegCache.path)) return ffmpegCache;
  const chain = [];
  if (wanted) chain.push(wanted);
  if (process.env.FOLIA_FFMPEG_PATH) chain.push(process.env.FOLIA_FFMPEG_PATH);
  chain.push(...hostCandidates());
  for (const candidate of chain) {
    const hit = await findByCandidate(candidate);
    if (hit) { ffmpegCache = { path: hit.path, probe: hit.probe, explicit: hit.path === wanted }; return ffmpegCache; }
  }
  const fromPath = await findOnPath();
  const hit = await findByCandidate(fromPath);
  if (hit) { ffmpegCache = { path: hit.path, probe: hit.probe, explicit: false }; return ffmpegCache; }
  ffmpegCache = null;
  return null;
};

/* ---------------- ffmpeg 执行 ---------------- */

const run = (bin, args, onLine) => new Promise((resolve) => {
  let child;
  try {
    child = spawn(bin, args, { windowsHide: true });
  } catch (error) {
    resolve({ code: -1, stderr: String(error?.message || error) });
    return;
  }
  let stderr = '';
  let stdout = '';
  const feed = (chunk, isErr) => {
    const text = String(chunk);
    if (isErr) stderr = (stderr + text).slice(-20000); else stdout = (stdout + text).slice(-20000);
    if (onLine) for (const line of text.split(/\r?\n/)) if (line.trim()) onLine(line.trim(), isErr);
  };
  child.stdout?.on('data', (c) => feed(c, false));
  child.stderr?.on('data', (c) => feed(c, true));
  child.once('error', (error) => resolve({ code: -1, stderr: String(error?.message || error) }));
  child.once('close', (code) => resolve({ code, stderr, stdout }));
  run.current = child;
});

const encoderArgs = (hit, crf) => {
  if (hit?.probe?.libx264) return ['-c:v', 'libx264', '-preset', 'medium', '-crf', String(crf), '-pix_fmt', 'yuv420p'];
  if (hit?.probe?.nvenc) return ['-c:v', 'h264_nvenc', '-preset', 'p7', '-rc', 'vbr', '-cq', String(crf), '-b:v', '0', '-pix_fmt', 'yuv420p'];
  if (hit?.probe?.mf) return ['-c:v', 'h264_mf', '-pix_fmt', 'yuv420p'];
  return null;
};

// 只读元数据，几十毫秒就能拿到总时长，用来把 ffmpeg 的 time= 换算成百分比。
const probeDuration = (bin, file) => new Promise((resolve) => {
  execFile(bin, ['-hide_banner', '-i', file], { timeout: 15000, windowsHide: true }, (error, stdout, stderr) => {
    const text = String(stderr || stdout || '');
    const m = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(text);
    if (!m) { resolve(null); return; }
    resolve(Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]));
  });
});

const stampOf = (line) => {
  const m = /time=(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(line);
  if (!m) return null;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
};

/* ---------------- 模组主体 ---------------- */

module.exports = (api) => {
  let disposed = false;
  let config = { ...defaults };
  let timer = null;
  let scanning = false;
  let busy = false;
  const watching = new Map(); // fullPath -> { size, firstSeen }
  const arrivals = new Set(); // 运行期间新出现的文件（自动处理的唯一来源）
  // 每个目录各自一份「上次成功扫描」的基线：目录里原有的片子永远不算新导出。
  // 目录读失败时保留原基线，恢复后照旧比对，不会把老片当成新片。
  const baselines = new Map(); // dir -> { at, files: Map<name, { size, mtimeMs }> }
  // 用户手动点「扫描现有视频」时放行一段时间：落稳要两轮轮询，只放行一轮会把刚认下的文件丢掉。
  let existingUntil = 0;
  let done = new Set();
  let doneLoaded = false;

  const say = (level, ...rest) => {
    try { api.log?.[level]?.('[export-shrink]', ...rest); } catch { /* 忽略 */ }
    try {
      const dir = api.storage?.paths?.data;
      if (!dir) return;
      fs.mkdirSync(dir, { recursive: true });
      const line = `${new Date().toISOString()} ${level} ${rest.map((v) => (v instanceof Error ? v.message : String(v))).join(' ')}\n`;
      fs.appendFileSync(path.join(dir, 'export-shrink.log'), line, 'utf8');
      const file = path.join(dir, 'export-shrink.log');
      const bytes = fs.statSync(file).size;
      if (bytes > 200000) {
        const kept = fs.readFileSync(file, 'utf8').split('\n').slice(-400).join('\n');
        fs.writeFileSync(file, kept, 'utf8');
      }
    } catch { /* 日志写不了也不影响主流程 */ }
  };

  // 通知失败只记一笔，绝不能因为推送异常把主流程带崩。
  const push = (name, payload) => {
    try { api.rpc.send(name, payload); } catch (error) {
      say('warn', 'push failed', name, error && error.message);
    }
  };

  const loadDone = async () => {
    if (doneLoaded) return;
    doneLoaded = true;
    try {
      const saved = await api.storage.get('done');
      if (Array.isArray(saved)) done = new Set(saved.slice(-3000).map(String));
    } catch { /* 首次就是空的 */ }
  };

  const saveDone = async () => {
    try { await api.storage.set('done', [...done].slice(-3000)); } catch { /* 不影响主流程 */ }
  };

  const kineticExportDir = async () => {
    try {
      const { app } = require('electron');
      const file = path.join(app.getPath('userData'), 'kinetic-export-dir.txt');
      const text = cleanPath(await fsp.readFile(file, 'utf8'));
      return text && (await isDir(text)) ? text : '';
    } catch { return ''; }
  };

  const watchDirs = async () => {
    const list = [];
    const add = async (dir) => {
      const value = cleanPath(dir);
      if (!value || list.includes(value)) return;
      if (await isDir(value)) list.push(value);
    };
    try { await add(path.join(api.paths.videos, 'Folia Exports')); } catch { /* 忽略 */ }
    // 妙控窗的「导出视频」走系统保存框，默认落在「视频」根目录；不想被它管到的可以在设置里关掉
    if (config.watchVideosRoot) { try { await add(api.paths.videos); } catch { /* 忽略 */ } }
    await add(await kineticExportDir());
    for (const line of String(config.extraDirs || '').split(/[\r\n;]+/)) await add(line);
    return list;
  };

  // 同一份片子 + 同一套参数才算「处理过」；文件被重写过（mtime 变了）就重新来一次。
  const keyOf = (file, stat) => `${file}|${stat?.size ?? 0}|${Math.round(stat?.mtimeMs ?? 0)}|${config.mode}|${config.crf}|${config.ssimMin}|${config.psnrMin}`;

  // 本模组自己产出的临时文件：`xxx 瘦身.esx-<token>.partial.mp4`
  const OWN_TEMP = / 瘦身\.esx-[a-z0-9-]+\.partial\.mp4$/i;
  const SHRUNK_NAME = (base) => new RegExp(`^${String(base).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} 瘦身( \\(\\d+\\))?\\.mp4$`);

  /* ---- 无损重封装 ---- */
  const remux = (hit, src, out, onProgress) => run(hit.path, [
    '-y', '-hide_banner', '-loglevel', 'error', '-stats',
    '-i', src,
    '-map', '0',
    '-c', 'copy',
    '-movflags', '+faststart',
    out,
  ], onProgress);

  /* ---- 视感无损重编 ---- */
  const reencode = async (hit, src, out, onProgress) => {
    const enc = encoderArgs(hit, Math.max(12, Math.min(26, Number(config.crf) || 18)));
    if (!enc) return { code: -1, stderr: 'no-h264-encoder' };
    return run(hit.path, [
      '-y', '-hide_banner', '-loglevel', 'error', '-stats',
      '-i', src,
      '-map', '0:v:0', '-map', '0:a?',
      ...enc,
      '-c:a', 'copy',
      '-movflags', '+faststart',
      out,
    ], onProgress);
  };

  // 一次解码同时算 SSIM 与 PSNR：两把尺子都得量出来，任一没量到就当作校验失败。
  const measureQuality = async (hit, src, candidate) => {
    let ssim = null;
    let psnr = null;
    const read = (line) => {
      const s = /SSIM.*All:([0-9.]+)/.exec(line) || /All:([0-9.]+)\s*\(/.exec(line);
      if (s && /ssim/i.test(line)) ssim = Number(s[1]);
      const p = /PSNR.*average:([0-9.]+)/.exec(line);
      if (p) psnr = Number(p[1]);
    };
    const result = await run(hit.path, [
      '-hide_banner', '-loglevel', 'info',
      '-i', candidate, '-i', src,
      '-filter_complex', '[0:v]split=2[a][b];[1:v]split=2[c][d];[a][c]ssim;[b][d]psnr',
      '-f', 'null', '-',
    ], read);
    if (ssim === null || psnr === null) {
      const text = result.stderr || '';
      const s = /\[Parsed_ssim_0[^\]]*\][^\n]*All:([0-9.]+)/.exec(text);
      if (s) ssim = Number(s[1]);
      const p = /\[Parsed_psnr_0[^\]]*\][^\n]*average:([0-9.]+)/.exec(text);
      if (p) psnr = Number(p[1]);
    }
    return { ssim, psnr };
  };

  /* ---- 成品落地：默认并存，开了替换才把原片挪进「原片」，全程不覆盖 ---- */
  const finish = async (src, temp, before, after, quality, mode) => {
    const dir = path.dirname(src);
    const ext = path.extname(src);
    const base = path.basename(src, ext);
    const ssim = quality?.ssim ?? null;
    const psnr = quality?.psnr ?? null;
    let output = null;
    let original = null;

    if (config.replaceOriginal) {
      const vault = path.join(dir, '原片');
      let backup = null;
      try {
        await fsp.mkdir(vault, { recursive: true });
        backup = await commitUnique(src, vault, `${base}${ext}`, '');
      } catch (error) {
        // 原片挪不动就退回并存，绝不硬写覆盖
        say('warn', 'move original into 原片 failed, keep both', src, error);
        backup = null;
      }
      if (backup) {
        try {
          output = await commitUnique(temp, dir, base, '.mp4');
          original = backup;
        } catch (error) {
          // 提交失败：把原片原样搬回去，再如实报错
          let restored = null;
          try { restored = await commitUnique(backup, dir, `${base}${ext}`, ''); }
          catch (restoreError) { say('error', 'restore original failed', backup, restoreError); }
          say('error', 'commit failed', src, error);
          push('result', {
            ok: false, file: src, mode, before, after, error: 'commit-failed',
            detail: String(error?.message || error), restoredTo: restored || backup,
          });
          return false;
        }
      }
    }

    if (!output) {
      try {
        output = await commitUnique(temp, dir, `${base} 瘦身`, '.mp4');
      } catch (error) {
        say('error', 'commit failed', src, error);
        push('result', {
          ok: false, file: src, mode, before, after, error: 'commit-failed',
          detail: String(error?.message || error),
        });
        return false;
      }
    }

    say('info', 'done', src, mode, before, after, 'ssim=', ssim, 'psnr=', psnr, 'out=', output);
    push('result', {
      ok: true, file: src, output, mode, before, after,
      savedPct: before > 0 ? Math.round((1 - after / before) * 1000) / 10 : 0,
      savedMb: mb(before - after), ssim, psnr,
      replaced: Boolean(original), original: original || null,
    });
    return true;
  };

  /* ---- 单个文件处理 ---- */
  const handleFile = async (src) => {
    const ext = path.extname(src).toLowerCase();
    const base = path.basename(src, path.extname(src));
    const dir = path.dirname(src);
    const srcStat = await fsp.stat(src);
    const before = srcStat.size;
    const hit = await resolveFfmpeg(config.ffmpegPath);
    if (!hit) {
      push('result', { ok: false, file: src, error: 'ffmpeg-not-found' });
      return;
    }

    // 之前已经瘦过一次的片子（同名带「瘦身」）不重复压，免得越压越糊。
    // 只看不删：别的文件是不是成品由改名那一刻的独占写入保证，这里绝不动手上没有的文件。
    try {
      for (const name of await fsp.readdir(dir)) {
        if (!SHRUNK_NAME(base).test(name)) continue;
        const candidate = path.join(dir, name);
        let size = 0;
        try { size = (await fsp.stat(candidate)).size; } catch { continue; }
        if (size > 4096 && await hasMoov(candidate)) {
          say('info', 'already shrunk, skip', src);
          push('result', { ok: false, file: src, mode: config.mode, before, error: 'already-shrunk' });
          return;
        }
      }
    } catch { /* 读不到目录就照常往下走 */ }

    // 任务独占的临时文件：名字带本次进程+时间戳，绝不会撞上别人的半成品。
    const token = `${process.pid.toString(36)}${Date.now().toString(36)}`;
    let temp = '';
    for (let i = 0; i < 50; i += 1) {
      const candidate = path.join(dir, `${base} 瘦身.esx-${token}${i ? `-${i}` : ''}.partial.mp4`);
      if (!(await exists(candidate))) { temp = candidate; break; }
    }
    if (!temp) {
      push('result', { ok: false, file: src, error: 'temp-conflict' });
      return;
    }
    let committed = false;

    try {
      const totalSec = await probeDuration(hit.path, src);
      push('result', { ok: null, file: src, phase: 'start', mode: config.mode, before, totalSec });
      say('info', 'handling', src, config.mode, before, 'ffmpeg=', hit.path, 'temp=', temp);

      if (config.mode === 'lossless') {
        const remuxStarted = Date.now();
        const result = await remux(hit, src, temp, (line) => {
          const doneSec = stampOf(line);
          if (doneSec === null || !totalSec) return;
          const pct = Math.min(99, Math.max(1, Math.round((doneSec / totalSec) * 100)));
          push('result', { ok: null, file: src, phase: 'encode', pct, before, totalSec, elapsedMs: Date.now() - remuxStarted });
        });
        if (result.code !== 0 || !(await exists(temp)) || !(await hasMoov(temp))) {
          say('warn', 'remux failed', src, result.stderr.slice(-600));
          push('result', {
            ok: false, file: src, mode: 'lossless', before, error: 'remux-failed',
            // webm / vp9 之类装不进 mp4：这时只有重编一条路
            hint: ext === '.mp4' || ext === '.mov' || ext === '.m4v' ? null : 'container-incompatible',
          });
          return;
        }
        const after = (await fsp.stat(temp)).size;
        if (after >= before * 0.999) {
          push('result', { ok: false, file: src, mode: 'lossless', before, after: before, error: 'already-tight' });
          return;
        }
        committed = await finish(src, temp, before, after, null, 'lossless');
        return;
      }

      // visual
      const encStarted = Date.now();
      let lastPct = -1;
      const enc = await reencode(hit, src, temp, (line) => {
        const doneSec = stampOf(line);
        if (doneSec === null || !totalSec) return;
        const pct = Math.min(99, Math.max(1, Math.round((doneSec / totalSec) * 100)));
        if (pct <= lastPct) return;
        lastPct = pct;
        push('result', { ok: null, file: src, phase: 'encode', pct, before, totalSec, elapsedMs: Date.now() - encStarted });
      });
      if (enc.code !== 0 || !(await exists(temp)) || !(await hasMoov(temp))) {
        say('warn', 'reencode failed', src, enc.stderr.slice(-600));
        push('result', { ok: false, file: src, mode: 'visual', before, error: 'encode-failed' });
        return;
      }
      const after = (await fsp.stat(temp)).size;
      push('result', { ok: null, file: src, phase: 'verify', pct: 100, before, after, totalSec, elapsedMs: Date.now() - encStarted });
      const quality = await measureQuality(hit, src, temp);
      say('info', 'encoded', src, before, after, 'ssim=', quality.ssim, 'psnr=', quality.psnr);
      const ssimMin = Number(config.ssimMin) || 0.98;
      const psnrMin = Number(config.psnrMin) || 45;
      // 双指标校验：两项都必须量到，缺一项就算校验不完整，整份作废。
      if (quality.ssim === null || quality.psnr === null) {
        say('warn', 'quality metric missing, discard', src, quality.ssim, quality.psnr);
        push('result', {
          ok: false, file: src, mode: 'visual', before, after, error: 'quality-unavailable',
          ssim: quality.ssim, psnr: quality.psnr, ssimMin, psnrMin,
        });
        return;
      }
      if (quality.ssim < ssimMin || quality.psnr < psnrMin) {
        say('info', 'below quality gate, kept original', src, quality.ssim, quality.psnr);
        push('result', {
          ok: false, file: src, mode: 'visual', before, after, error: 'quality-below',
          ssim: quality.ssim, psnr: quality.psnr, ssimMin, psnrMin,
        });
        return;
      }
      if (after >= before * 0.999) {
        push('result', { ok: false, file: src, mode: 'visual', before, after, error: 'already-tight', ssim: quality.ssim, psnr: quality.psnr });
        return;
      }
      committed = await finish(src, temp, before, after, quality, 'visual');
    } finally {
      // 只清理本任务自己创建的临时文件；成品已经提交的话 temp 早就不在了
      if (!committed) { try { await fsp.unlink(temp); } catch { /* 没留下就算了 */ } }
    }
  };

  /* ---- 扫描 ---- */
  const tick = async () => {
    if (disposed || scanning || busy || !config.enabled) return;
    scanning = true;
    try {
      await loadDone();
      const dirs = await watchDirs();
      const now = Date.now();
      const ready = [];
      const candidates = [];
      const stats = new Map(); // fullPath -> stat（本轮实际读到的文件）
      let pendingNewest = 0;
      const seen = new Set();

      for (const dir of dirs) {
        if (disposed) break;
        let entries = null;
        try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { entries = null; }
        // 读不到就带着原基线等下一轮：绝不把目录里已有的老片当成刚出现的新片
        if (!entries) continue;

        const present = new Map(); // name -> { full, stat }
        for (const entry of entries) {
          if (!entry.isFile()) continue;
          const name = entry.name;
          if (name.startsWith('.') || name.startsWith('~')) continue;
          const ext = path.extname(name).toLowerCase();
          if (!VIDEO_EXT.has(ext)) continue;
          const full = path.join(dir, name);
          seen.add(full);
          // 本模组自己的产物与临时文件：一律不碰（半路被打断的临时文件也不替别人删）
          if (OWN_TEMP.test(name)) continue;
          if (/瘦身/.test(name)) continue;
          const stat = await fsp.stat(full).catch(() => null);
          if (!stat) continue;
          present.set(name, { full, stat });
          stats.set(full, stat);
        }

        // 本目录第一次成功扫描：先把里面已有的片子全部记成基线，一个都不动。
        // 运行中新冒出来的目录（含用户刚填的目录、重新打开的「视频」根目录、重启监控后第一次扫到）
        // 走的都是这一步，所以目录里的老片永远不会被当成新导出。
        // 唯一例外是「此刻还在写」的那份（mtime 就在刚刚），那是正在进行的导出。
        const base = baselines.get(dir);
        if (!base) {
          const freshBase = { at: now, files: new Map() };
          for (const [name, item] of present) {
            freshBase.files.set(name, { size: item.stat.size, mtimeMs: item.stat.mtimeMs });
            if (item.stat.mtimeMs >= now - SETTLE_MS) arrivals.add(item.full);
          }
          baselines.set(dir, freshBase);
        } else {
          for (const [name, item] of present) {
            const stat = item.stat;
            const prev = base.files.get(name);
            // 只有「建基线之后被写过」的文件才算运行期间的新导出：
            // 目录里原有的老片、读失败恢复后重新看到的老片、新出现目录里的老片，mtime 都早于基线。
            const fresh = stat.mtimeMs >= base.at - SETTLE_MS;
            const changed = !prev || prev.size !== stat.size || Math.abs(prev.mtimeMs - stat.mtimeMs) > 1000;
            if (!changed) continue;
            base.files.set(name, { size: stat.size, mtimeMs: stat.mtimeMs });
            if (!fresh) continue; // 挪回来 / 改名但内容是老的，只更新基线，不入队
            arrivals.add(item.full);
          }
          // 目录里已经不存在的文件从基线里清掉；读失败的目录整份基线原样保留。
          for (const name of [...base.files.keys()]) if (!present.has(name)) base.files.delete(name);
        }
      }

      for (const full of [...arrivals]) if (!seen.has(full)) arrivals.delete(full);
      for (const full of [...watching.keys()]) if (!seen.has(full)) watching.delete(full);

      // 队列里的片子每轮都要重新进候选：落稳判定需要连着几轮看到同一份文件
      for (const full of arrivals) {
        const stat = stats.get(full);
        if (stat) candidates.push({ full, stat, isNew: true });
      }
      // 用户手动放行的窗口里，目录里原有的老片也一起当候选（仍需走落稳与查重）
      if (Date.now() < existingUntil) {
        const queued = new Set(candidates.map((c) => c.full));
        for (const [full, stat] of stats) if (!queued.has(full)) candidates.push({ full, stat, isNew: false });
      }

      for (const item of candidates) {
        if (disposed) break;
        const full = item.full;
        const stat = item.stat;
        // 处理范围：只认「运行期间新出现的文件」；目录里原有的历史片要用户手动放行
        if (!item.isNew && Date.now() >= existingUntil) continue;
        // 键必须带 size + mtime：只按路径记，失败的文件下一轮就对不上，会被反复重跑。
        if (done.has(keyOf(full, stat))) { arrivals.delete(full); continue; }
        if (stat.mtimeMs > now - SETTLE_MS) { if (stat.mtimeMs > pendingNewest) pendingNewest = stat.mtimeMs; continue; } // 可能还在写
        const prev = watching.get(full);
        if (!prev || prev.size !== stat.size) {
          watching.set(full, { size: stat.size, firstSeen: now });
          if (stat.mtimeMs > pendingNewest) pendingNewest = stat.mtimeMs;
          continue;
        }
        if (now - prev.firstSeen < SETTLE_MS) { if (stat.mtimeMs > pendingNewest) pendingNewest = stat.mtimeMs; continue; }
        watching.delete(full);
        ready.push({ full, stat });
      }

      // 先扫完所有目录再动手：刚导出的新片可能还在落盘（这一轮被跳过的正是它），
      // 若边扫边压，目录里的旧片会先把位置占住，新导出的就得排到后面去。
      // 顺序按写入时间从新到旧。
      ready.sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs);
      if (ready.length && pendingNewest > ready[0].stat.mtimeMs) {
        scanning = false;
        return;
      }
      for (const item of ready) {
        if (busy || disposed) break;
        busy = true;
        try {
          await handleFile(item.full);
        } catch (error) {
          say('error', 'handle failed', item.full, error);
          push('result', { ok: false, file: item.full, error: 'exception', detail: String(error?.message || error) });
        } finally {
          // 成功失败都记一笔：失败的文件别每 3 秒重来一次，除非它又被写过（mtime 变了）。
          done.add(keyOf(item.full, item.stat));
          arrivals.delete(item.full);
          void saveDone();
          busy = false;
        }
      }
    } catch (error) {
      say('error', 'scan failed', error);
    } finally {
      scanning = false;
    }
  };

  const start = () => {
    if (timer) clearInterval(timer);
    timer = setInterval(() => { void tick(); }, POLL_MS);
    void tick();
  };

  api.rpc.handle('config', async (payload) => {
    const next = { ...defaults, ...(payload && typeof payload === 'object' ? payload : {}) };
    next.crf = Math.max(12, Math.min(26, Number(next.crf) || 18));
    next.ssimMin = Math.max(0.9, Math.min(0.999, Number(next.ssimMin) || 0.98));
    next.psnrMin = Math.max(30, Math.min(60, Number(next.psnrMin) || 45));
    next.mode = next.mode === 'visual' ? 'visual' : 'lossless';
    // 「视频」根目录必须用户明确打开才盯：里面可能混着别的软件写的片子。
    next.watchVideosRoot = next.watchVideosRoot === true;
    const changed = JSON.stringify(next) !== JSON.stringify(config);
    config = next;
    if (changed) { done = new Set(); doneLoaded = false; watching.clear(); }
    start();
    return { ok: true, watching: await watchDirs(), ffmpeg: ffmpegCache?.path || null, autoNewOnly: true };
  });

  // 用户明确要求处理目录里已有的片子（历史）时才走这里：放行一小段时间，够了就自动收回。
  api.rpc.handle('scan-existing', async () => {
    existingUntil = Date.now() + 180000;
    try {
      await tick();
    } finally { /* 交给轮询继续把落稳的文件排队，时间到自动收回 */ }
    return { ok: true, watching: await watchDirs(), windowMin: 3 };
  });

  api.rpc.handle('status', async () => ({
    ok: true,
    ffmpeg: (await resolveFfmpeg(config.ffmpegPath))?.path || null,
    watching: await watchDirs(),
    autoNewOnly: true,
    queued: arrivals.size,
  }));

  api.onDispose(() => {
    disposed = true;
    if (timer) clearInterval(timer);
    timer = null;
    try { if (run.current && !run.current.killed) run.current.kill(); } catch { /* 忽略 */ }
  });
};
