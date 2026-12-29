// mods/mv-export-button/index.cjs
// 主进程：调 Folia 自带导出拿无声视频，再用本机 ffmpeg 合音成 MP4。

'use strict';

const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const { execFile, spawn } = require('node:child_process');

const FFMPEG_NAME = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';

/** 音频临时文件上限：一首歌的音频不会有这么大，超过就当异常请求掐掉。 */
const AUDIO_MAX_BYTES = 256 * 1024 * 1024;
/** 一次音频抓取最多等多久，到点由主进程自己中断，不指望渲染层还活着。 */
const AUDIO_MAX_MS = 240000;
/** 启动时扫掉上一次崩溃留下的音频临时文件。 */
const AUDIO_STALE_MS = 60 * 60 * 1000;

const exists = async (candidate) => {
  try { return (await fsp.stat(candidate)).isFile(); } catch { return false; }
};

const isDirectory = async (candidate) => {
  try { return (await fsp.stat(candidate)).isDirectory(); } catch { return false; }
};

const sanitize = (name) => String(name || 'MV')
  .replace(/[\\/:*?"<>|]/g, ' ')
  .replace(/\s+/g, ' ')
  .trim()
  .slice(0, 80) || 'MV';

const uniquePath = async (dir, base, ext) => {
  let candidate = path.join(dir, `${base}${ext}`);
  let i = 1;
  while (await exists(candidate)) {
    candidate = path.join(dir, `${base} (${i})${ext}`);
    i += 1;
  }
  return candidate;
};

const cleanPath = (value) => String(value || '')
  .trim()
  .replace(/^["']+|["']+$/g, '')
  .trim();

/** 任务 id 只收安全字符，避免渲染层借它拼路径。 */
const taskKey = (value) => {
  const raw = String(value || '').replace(/[^a-zA-Z0-9-]/g, '').slice(0, 48);
  return raw || 'default';
};

/**
 * 只要求 ffmpeg 能出 H.264 + AAC，不绑定 libx264。
 * 新版/精简版 ffmpeg 常常没带 libx264，但有 h264_nvenc / h264_mf。
 */
const probeEncoders = (ffmpegPath) => new Promise((resolve) => {
  execFile(ffmpegPath, ['-hide_banner', '-encoders'], { timeout: 10000, windowsHide: true }, (error, stdout) => {
    if (error) { resolve({ ok: false, libx264: false, nvenc: false, mf: false, aac: false }); return; }
    const text = String(stdout || '');
    resolve({
      ok: true,
      libx264: /\blibx264\b/.test(text),
      nvenc: /\bh264_nvenc\b/.test(text),
      mf: /\bh264_mf\b/.test(text),
      aac: /\baac\b/.test(text),
    });
  });
});

const encoderFor = (probe) => {
  if (!probe?.ok || !probe.aac) return null;
  if (probe.libx264) return 'libx264';
  if (probe.nvenc) return 'h264_nvenc';
  if (probe.mf) return 'h264_mf';
  return null;
};

const findOnPath = () => new Promise((resolve) => {
  execFile(process.platform === 'win32' ? 'where' : 'which', ['ffmpeg'], { timeout: 8000, windowsHide: true }, (error, stdout) => {
    if (error) { resolve(null); return; }
    const first = String(stdout || '').split(/\r?\n/).map((line) => line.trim()).find(Boolean);
    resolve(first || null);
  });
});

const probeCandidate = async (candidate) => {
  if (typeof candidate !== 'string') return null;
  const value = cleanPath(candidate);
  if (!value || !(await exists(value))) return null;
  const probe = await probeEncoders(value);
  const encoder = encoderFor(probe);
  return encoder ? { path: value, encoder } : null;
};

/**
 * 依次认：用户填的路径、FOLIA_FFMPEG_PATH、Folia 自己放 ffmpeg 的几个位置、系统 PATH。
 * 加上宿主位置是为了用户把 ffmpeg 丢进 Folia 的 resources\ffmpeg 后能直接用。
 */
const hostFfmpegCandidates = () => {
  const out = [];
  const push = (value) => { if (value) out.push(value); };
  try {
    if (process.resourcesPath) push(path.join(process.resourcesPath, 'ffmpeg', FFMPEG_NAME));
  } catch { /* 忽略 */ }
  try {
    if (process.execPath) push(path.join(path.dirname(process.execPath), 'resources', 'ffmpeg', FFMPEG_NAME));
  } catch { /* 忽略 */ }
  try {
    if (process.resourcesPath) push(path.join(process.resourcesPath, 'app.asar.unpacked', 'ffmpeg-8.1.2', FFMPEG_NAME));
  } catch { /* 忽略 */ }
  return out;
};

const resolveFfmpeg = async (explicit) => {
  const explicitHit = await probeCandidate(explicit);
  if (explicitHit) return { ...explicitHit, explicit: true };

  const fromEnv = await probeCandidate(process.env.FOLIA_FFMPEG_PATH);
  if (fromEnv) return { ...fromEnv, explicit: false };

  for (const candidate of hostFfmpegCandidates()) {
    const hit = await probeCandidate(candidate);
    if (hit) return { ...hit, explicit: false };
  }

  const fromPath = await findOnPath();
  const pathHit = await probeCandidate(fromPath);
  if (pathHit) return { ...pathHit, explicit: false };

  return null;
};

const runMux = (ffmpegPath, args) => new Promise((resolve) => {
  const child = spawn(ffmpegPath, args, { windowsHide: true });
  let stderr = '';
  child.stderr.on('data', (chunk) => {
    stderr += String(chunk);
    if (stderr.length > 6000) stderr = stderr.slice(-6000);
  });
  child.on('error', (error) => resolve({ code: -1, stderr: String(error?.message || error) }));
  child.on('close', (code) => resolve({ code, stderr }));
});

module.exports = function activate(api) {
  let disposed = false;
  let ownedVideo = '';

  /* ------------------------------------------------------------------- 音频
   * 每个导出任务一份独立状态（taskId），谁超时、谁取消、谁停用，都只动自己那份。
   * 写盘一律走「缓存目录里的临时文件 + 流式限量」，不把整个响应读进内存。
   * -------------------------------------------------------------------- */

  const audioTasks = new Map();

  /** 关掉写句柄、等句柄真正释放，再删文件（Windows 上开着句柄删不掉）。 */
  const killSink = async (task) => {
    if (!task) return;
    const stream = task.stream;
    if (stream) {
      try { stream.destroy(); } catch { /* 忽略 */ }
      if (!stream.closed) {
        await new Promise((resolve) => {
          stream.once('close', resolve);
          setTimeout(resolve, 500);
        });
      }
    }
    if (task.file) {
      try { await fsp.unlink(task.file); } catch { /* 已没 */ }
    }
  };

  const dropTask = async (key, removeFile = true) => {
    const current = audioTasks.get(key);
    if (!current) return;
    audioTasks.delete(key);
    if (!current.done) {
      try { current.controller?.abort?.(new Error('cancel')); } catch { /* 忽略 */ }
    }
    if (current.deadline) { clearTimeout(current.deadline); current.deadline = null; }
    if (removeFile) await killSink(current);
    else { try { current.stream?.destroy(); } catch { /* 忽略 */ } }
  };

  const dropAll = async () => {
    const keys = [...audioTasks.keys()];
    for (const key of keys) await dropTask(key, true);
  };

  const sweepStaleAudio = async () => {
    const dir = api.storage.paths.cache;
    let names = [];
    try { names = await fsp.readdir(dir); } catch { return; }
    const now = Date.now();
    for (const name of names) {
      if (!/^mv-audio-/.test(name)) continue;
      const full = path.join(dir, name);
      try {
        const stat = await fsp.stat(full);
        if (now - stat.mtimeMs > AUDIO_STALE_MS) await fsp.unlink(full);
      } catch { /* 正在用或已没了，跳过 */ }
    }
  };

  const createTask = async (key) => {
    await dropTask(key, true);
    const dir = api.storage.paths.cache;
    await fsp.mkdir(dir, { recursive: true });
    const file = path.join(dir, `mv-audio-${key}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}.bin`);
    const stream = fs.createWriteStream(file, { flags: 'wx' });
    await new Promise((resolve, reject) => {
      stream.once('open', resolve);
      stream.once('error', reject);
    });
    const task = {
      file,
      stream,
      bytes: 0,
      done: false,
      controller: new AbortController(),
      deadline: null,
    };
    audioTasks.set(key, task);
    return task;
  };

  const writePart = (task, buf) => new Promise((resolve, reject) => {
    task.stream.write(buf, (error) => (error ? reject(error) : resolve()));
  });

  /** 收尾：容量与最小长度都在这里判，被判废的任务连文件一起清掉。 */
  const sealTask = async (key, task, { minBytes = 1024 } = {}) => {
    try {
      await new Promise((resolve, reject) => {
        task.stream.end(() => resolve());
        task.stream.once('error', reject);
      });
      const stat = await fsp.stat(task.file);
      if (stat.size < minBytes || stat.size > AUDIO_MAX_BYTES) {
        await dropTask(key, true);
        return { ok: false, error: stat.size > AUDIO_MAX_BYTES ? 'audio-too-large' : 'audio-empty' };
      }
      task.done = true;
      task.bytes = stat.size;
      if (task.deadline) { clearTimeout(task.deadline); task.deadline = null; }
      return { ok: true, path: task.file, bytes: stat.size, taskId: key };
    } catch (error) {
      api.log.error('finish audio temp failed', error);
      await dropTask(key, true);
      return { ok: false, error: 'audio-end-failed' };
    }
  };

  api.rpc.handle('audio-start', async (payload) => {
    if (disposed) return { ok: false, error: 'disposed' };
    const key = taskKey(payload?.taskId);
    try {
      await createTask(key);
      return { ok: true, taskId: key };
    } catch (error) {
      api.log.error('open audio temp failed', error);
      await dropTask(key, true);
      return { ok: false, error: 'audio-open-failed' };
    }
  });

  api.rpc.handle('audio-chunk', async (payload) => {
    if (disposed) return { ok: false, error: 'disposed' };
    const key = taskKey(payload?.taskId);
    const task = audioTasks.get(key);
    if (!task || task.done) return { ok: false, error: 'audio-not-open' };
    try {
      const buf = Buffer.from(String(payload?.data || ''), 'base64');
      if (task.bytes + buf.length > AUDIO_MAX_BYTES) {
        await dropTask(key, true);
        return { ok: false, error: 'audio-too-large' };
      }
      await writePart(task, buf);
      task.bytes += buf.length;
      return { ok: true, bytes: task.bytes };
    } catch (error) {
      api.log.error('write audio chunk failed', error);
      await dropTask(key, true);
      return { ok: false, error: 'audio-write-failed' };
    }
  });

  api.rpc.handle('audio-end', async (payload) => {
    const key = taskKey(payload?.taskId);
    const task = audioTasks.get(key);
    if (!task || task.done) return { ok: false, error: 'audio-not-open' };
    return await sealTask(key, task);
  });

  /* 直接在主进程把音频流抓成临时文件：渲染层分片上传要几十次 RPC，慢且容易超时。
   * net.fetch 走 Chromium 网络栈，folia-mod:// 这类自定义协议也能命中同一个 session。
   * 这里流式读取、限量写入，超时 / 取消 / 停用都会中断请求并只清自己那份临时文件。 */
  api.rpc.handle('audio-fetch', async (payload) => {
    if (disposed) return { ok: false, error: 'disposed' };
    const url = String(payload?.url || '');
    if (!/^(folia-mod|https?|file):/i.test(url)) return { ok: false, error: 'bad-audio-url' };
    const { net } = require('electron');
    if (!net || typeof net.fetch !== 'function') return { ok: false, error: 'net-fetch-unavailable' };

    const key = taskKey(payload?.taskId);
    const deadlineMs = Math.max(5000, Math.min(AUDIO_MAX_MS, Number(payload?.deadlineMs) || AUDIO_MAX_MS));
    let task = null;
    try {
      task = await createTask(key);
      task.deadline = setTimeout(() => {
        try { task.controller.abort(new Error('deadline')); } catch { /* 忽略 */ }
      }, deadlineMs);

      const res = await net.fetch(url, { signal: task.controller.signal });
      if (!res.ok) {
        await dropTask(key, true);
        return { ok: false, error: `audio-http-${res.status}` };
      }

      const reader = res.body && typeof res.body.getReader === 'function' ? res.body.getReader() : null;
      if (reader) {
        for (;;) {
          if (task.controller.signal.aborted) throw new Error('aborted');
          const { done, value } = await reader.read();
          if (done) break;
          const buf = Buffer.from(value);
          if (task.bytes + buf.length > AUDIO_MAX_BYTES) {
            try { await reader.cancel(); } catch { /* 忽略 */ }
            await dropTask(key, true);
            return { ok: false, error: 'audio-too-large' };
          }
          await writePart(task, buf);
          task.bytes += buf.length;
        }
      } else {
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.length > AUDIO_MAX_BYTES) {
          await dropTask(key, true);
          return { ok: false, error: 'audio-too-large' };
        }
        await writePart(task, buf);
        task.bytes += buf.length;
      }

      if (task.controller.signal.aborted) throw new Error('aborted');
      return await sealTask(key, task);
    } catch (error) {
      const aborted = Boolean(task?.controller?.signal?.aborted);
      if (!aborted) api.log.error('audio-fetch failed', error);
      await dropTask(key, true);
      // 停用/超时可能已经把任务从表里摘掉，这里按对象再清一次自己的临时文件。
      await killSink(task);
      if (aborted) return { ok: false, error: 'audio-aborted' };
      return { ok: false, error: `audio-fetch-failed: ${String(error?.message || error)}` };
    }
  });

  api.rpc.handle('audio-abort', async (payload) => {
    await dropTask(taskKey(payload?.taskId), true);
    return { ok: true };
  });

  api.rpc.handle('export', async (payload) => {
    const spec = payload?.spec || {};
    ownedVideo = '';
    try {
      const result = await api.render.exportVideo({
        codec: spec.codec === 'prores' ? 'prores' : 'vp9',
        width: Number(spec.width) || 1920,
        height: Number(spec.height) || 1080,
        fps: Number(spec.fps) || 30,
        startSec: Math.max(0, Number(spec.startSec) || 0),
        endSec: Math.max(0, Number(spec.endSec) || 0),
        background: spec.background === 'transparent' ? 'transparent' : 'theme',
      });
      if (result?.ok && result.outputPath) ownedVideo = String(result.outputPath);
      return result;
    } catch (error) {
      api.log.error('render export failed', error);
      return { ok: false, error: String(error?.message || error) };
    }
  });

  /** 任务栏进度：整窗录制时代留下的通道，离线渲染也用它，不改任何权限策略。 */
  api.rpc.handle('progress', async (payload) => {
    try {
      const { BrowserWindow } = require('electron');
      const windows = BrowserWindow.getAllWindows().filter((win) => !win.isDestroyed());
      const win = BrowserWindow.getFocusedWindow() || windows[0];
      if (!win) return { ok: false };
      const raw = Number(payload?.percent);
      win.setProgressBar(Number.isFinite(raw) && raw >= 0 ? Math.max(0, Math.min(1, raw / 100)) : -1);
      return { ok: true };
    } catch (error) {
      api.log.error('set progress failed', error);
      return { ok: false };
    }
  });

  /**
   * 只用 main 自己记下的两个临时文件，不信任渲染层传来的任何路径：
   * 视频路径来自它自己的 exportVideo，音频按 taskId 找自己那份任务。
   * 成品只写 exportVideo 默认的 Folia Exports 目录，不往任意目录写。
   */
  api.rpc.handle('mux', async (payload) => {
    const videoPath = ownedVideo;
    const key = taskKey(payload?.taskId);
    const audioTask = audioTasks.get(key);
    const audioPath = audioTask?.done ? audioTask.file : '';
    if (!videoPath || !(await exists(videoPath))) {
      await dropTask(key, true);
      return { ok: false, error: 'missing-input' };
    }
    if (!audioPath || !(await exists(audioPath))) {
      await dropTask(key, true);
      return { ok: false, error: 'missing-audio' };
    }

    const ffmpeg = await resolveFfmpeg(payload?.ffmpegPath);
    if (!ffmpeg) {
      await dropTask(key, true);
      return { ok: false, error: 'ffmpeg-not-found' };
    }

    const dir = path.join(api.paths.videos, 'Folia Exports');
    try {
      await fsp.mkdir(dir, { recursive: true });
      if (!(await isDirectory(dir))) throw new Error('not-directory');
    } catch (error) {
      api.log.error('export destination unusable', error);
      await dropTask(key, true);
      return { ok: false, error: 'destination-unusable' };
    }

    const base = `${sanitize(payload?.title)} - MV - ${sanitize(payload?.quality).replace(/\s+/g, '')}`;
    const out = await uniquePath(dir, base, '.mp4');
    const startSec = Math.max(0, Number(payload?.startSec) || 0);
    const durationSec = Math.max(0, Number(payload?.durationSec) || 0);

    /*
     * 视频已经从 startSec 开始渲染，不能再按 startSec 二次裁它（否则「从当前位置」会双重跳段）。
     * 音频按 startSec 输入定位，再截到视频长度。
     *
     * 非 16:9 的画布：宿主只能按 16:9 舞台渲染，直接传 9:16 会被硬拉伸。
     * 这里先拿 16:9 原片，再用 ffmpeg 把完整画面装进目标画布，空出来的地方用同片源的模糊背景补满。
     */
    const outWidth = Math.round(Number(payload?.outputWidth) || 0);
    const outHeight = Math.round(Number(payload?.outputHeight) || 0);
    const fitToTarget = payload?.fit === true
      && outWidth >= 320 && outWidth <= 3840
      && outHeight >= 180 && outHeight <= 3840;

    const args = ['-y', '-hide_banner', '-loglevel', 'error', '-i', videoPath];
    if (startSec > 0) args.push('-ss', String(startSec));
    args.push('-i', audioPath);
    if (fitToTarget) {
      const filter = [
        `[0:v]scale=${outWidth}:${outHeight}:force_original_aspect_ratio=decrease,scale=trunc(iw/2)*2:trunc(ih/2)*2[fg]`,
        `[0:v]scale=${outWidth}:${outHeight}:force_original_aspect_ratio=increase,crop=${outWidth}:${outHeight},gblur=sigma=18:steps=2[bg]`,
        '[bg][fg]overlay=(W-w)/2:(H-h)/2:format=auto,format=yuv420p[v]',
      ].join(';');
      args.push('-filter_complex', filter, '-map', '[v]', '-map', '1:a:0');
    } else {
      args.push('-map', '0:v:0', '-map', '1:a:0');
    }
    if (durationSec > 0) args.push('-t', String(durationSec));
    const encoderArgs = ffmpeg.encoder === 'h264_nvenc'
      ? ['-c:v', 'h264_nvenc', '-preset', 'p5', '-rc', 'vbr', '-cq', '23', '-b:v', '0', '-pix_fmt', 'yuv420p']
      : ffmpeg.encoder === 'h264_mf'
        ? ['-c:v', 'h264_mf', '-pix_fmt', 'yuv420p']
        : ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p'];
    args.push(
      ...encoderArgs,
      '-c:a', 'aac', '-b:a', '192k',
      '-shortest', '-movflags', '+faststart',
      out,
    );

    const result = await runMux(ffmpeg.path, args);
    if (result.code !== 0) {
      api.log.error(`mux failed: ${result.stderr}`);
      await dropTask(key, true);
      return { ok: false, error: 'mux-failed', detail: result.stderr.slice(-1200) };
    }

    try {
      const stat = await fsp.stat(out);
      // 只清理自己刚生成的中间文件；渲染层给不出任何可删路径。
      await fsp.unlink(videoPath).catch(() => {});
      ownedVideo = '';
      await dropTask(key, true);
      return { ok: true, path: out, sizeBytes: stat.size, ffmpeg: ffmpeg.path };
    } catch (error) {
      api.log.error('stat mux output failed', error);
      await dropTask(key, true);
      return { ok: false, error: 'mux-stat-failed' };
    }
  });

  void sweepStaleAudio();

  api.onDispose(() => {
    disposed = true;
    ownedVideo = '';
    void dropAll();
  });
};
