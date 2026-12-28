// mods/mv-export-button/index.cjs
// 主进程：调 Folia 自带导出拿无声视频，再用本机 ffmpeg 合音成 MP4。

'use strict';

const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const { execFile, spawn } = require('node:child_process');

const FFMPEG_NAME = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';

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
  let audio = null;
  let ownedAudio = '';
  let ownedVideo = '';
  let disposed = false;

  const cleanupAudio = async (removeFile = true) => {
    const current = audio;
    audio = null;
    if (!current) return;
    try { current.stream?.destroy(); } catch { /* 忽略 */ }
    if (removeFile && current.file) {
      try { await fsp.unlink(current.file); } catch { /* 已没 */ }
    }
  };

  const openAudio = async () => {
    await cleanupAudio(true);
    ownedAudio = '';
    const dir = api.storage.paths.cache;
    await fsp.mkdir(dir, { recursive: true });
    const file = path.join(dir, `mv-audio-${Date.now()}-${Math.random().toString(16).slice(2, 8)}.bin`);
    const stream = fs.createWriteStream(file, { flags: 'w' });
    await new Promise((resolve, reject) => {
      stream.once('open', resolve);
      stream.once('error', reject);
    });
    audio = { file, stream, bytes: 0 };
    return { ok: true };
  };

  api.rpc.handle('audio-start', async () => {
    try { return await openAudio(); } catch (error) {
      api.log.error('open audio temp failed', error);
      return { ok: false, error: 'audio-open-failed' };
    }
  });

  api.rpc.handle('audio-chunk', async (payload) => {
    if (!audio || disposed) return { ok: false, error: 'audio-not-open' };
    try {
      const buf = Buffer.from(String(payload?.data || ''), 'base64');
      await new Promise((resolve, reject) => {
        audio.stream.write(buf, (error) => (error ? reject(error) : resolve()));
      });
      audio.bytes += buf.length;
      return { ok: true, bytes: audio.bytes };
    } catch (error) {
      api.log.error('write audio chunk failed', error);
      await cleanupAudio(true);
      ownedAudio = '';
      return { ok: false, error: 'audio-write-failed' };
    }
  });

  api.rpc.handle('audio-end', async () => {
    const current = audio;
    if (!current) return { ok: false, error: 'audio-not-open' };
    try {
      await new Promise((resolve, reject) => {
        current.stream.end(() => resolve());
        current.stream.once('error', reject);
      });
      const stat = await fsp.stat(current.file);
      audio = null;
      ownedAudio = current.file;
      return { ok: true, path: current.file, bytes: stat.size };
    } catch (error) {
      api.log.error('finish audio temp failed', error);
      await cleanupAudio(true);
      ownedAudio = '';
      return { ok: false, error: 'audio-end-failed' };
    }
  });

  /* 直接在主进程把音频流抓成临时文件：渲染层分片上传要几十次 RPC，慢且容易超时。
   * net.fetch 走 Chromium 网络栈，folia-mod:// 这类自定义协议也能命中同一个 session。 */
  api.rpc.handle('audio-fetch', async (payload) => {
    const url = String(payload?.url || '');
    if (!/^(folia-mod|https?|file):/i.test(url)) return { ok: false, error: 'bad-audio-url' };
    try {
      const { net } = require('electron');
      if (!net || typeof net.fetch !== 'function') return { ok: false, error: 'net-fetch-unavailable' };
      const dir = api.storage.paths.cache;
      await fsp.mkdir(dir, { recursive: true });
      await cleanupAudio(true);
      const file = path.join(dir, `mv-audio-${Date.now()}-${Math.random().toString(16).slice(2, 8)}.bin`);
      const res = await net.fetch(url);
      if (!res.ok) return { ok: false, error: `audio-http-${res.status}` };
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < 1024) return { ok: false, error: 'audio-empty' };
      await fsp.writeFile(file, buf);
      ownedAudio = file;
      return { ok: true, path: file, bytes: buf.length };
    } catch (error) {
      api.log.error('audio-fetch failed', error);
      return { ok: false, error: `audio-fetch-failed: ${String(error?.message || error)}` };
    }
  });

  api.rpc.handle('audio-abort', async () => {
    await cleanupAudio(true);
    ownedAudio = '';
    return { ok: true };
  });

  /* ---------------------------------------------------------------- 实时录制
   * 渲染层录完的 MP4/WebM 分片写进 Folia Exports。
   * 目录只认宿主给的 videos 目录，文件名由这里自己拼，不收渲染层的任何路径。
   * ---------------------------------------------------------------------- */

  let recording = null;

  const cleanupRecording = async (removeFile = true) => {
    const current = recording;
    recording = null;
    if (!current) return;
    try { current.stream?.destroy(); } catch { /* 忽略 */ }
    if (removeFile && current.file) {
      try { await fsp.unlink(current.file); } catch { /* 已没 */ }
    }
  };

  const exportsDir = async () => {
    const dir = path.join(api.paths.videos, 'Folia Exports');
    await fsp.mkdir(dir, { recursive: true });
    if (!(await isDirectory(dir))) throw new Error('not-directory');
    return dir;
  };

  /**
   * 把主窗口的采集源交给渲染端：视觉器画在 WebGL 画布上（preserveDrawingBuffer 关闭），
   * 画布本身抓不到像素，只能录整窗。
   */
  api.rpc.handle('capture-source', async () => {
    try {
      const { BrowserWindow, desktopCapturer, session } = require('electron');
      const windows = BrowserWindow.getAllWindows().filter((win) => !win.isDestroyed());
      const win = BrowserWindow.getFocusedWindow() || windows[0];
      if (!win) return { ok: false, error: 'no-window' };
      const id = typeof win.getMediaSourceId === 'function' ? win.getMediaSourceId() : '';
      const [width, height] = win.getContentSize();
      if (!id) return { ok: false, error: 'no-source-id' };
      const sources = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 0, height: 0 } });
      const source = sources.find((item) => item.id === id) || sources[0];
      if (!source) return { ok: false, error: 'no-source' };
      // 现代 Electron 抓窗口要过 display media 授权：这里指到本窗口，渲染端 getDisplayMedia 即用。
      session.defaultSession.setDisplayMediaRequestHandler((request, callback) => {
        callback({ video: source });
      });
      session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
        const allow = permission === 'display-capture' || permission === 'media' || permission === 'mediaKeySystem';
        callback(allow);
      });
      return { ok: true, id, width, height, title: source.name };
    } catch (error) {
      api.log.error('capture source failed', error);
      return { ok: false, error: 'capture-source-failed', detail: String(error && (error.message || error)) };
    }
  });

  api.rpc.handle('capture-release', async () => {    try {
      const { session } = require('electron');
      session.defaultSession.setDisplayMediaRequestHandler(null);
      session.defaultSession.setPermissionRequestHandler(null);
      return { ok: true };
    } catch {
      return { ok: false };
    }
  });

  /** 整窗录制时进度条会被录进画面，改在任务栏图标上显示。 */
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

  api.rpc.handle('rec-start', async (payload) => {
    try {
      await cleanupRecording(true);
      const dir = await exportsDir();
      const ext = payload?.ext === '.webm' ? '.webm' : '.mp4';
      const base = `${sanitize(payload?.title)} - MV - ${sanitize(payload?.quality).replace(/\s+/g, '')}`;
      const file = await uniquePath(dir, base, ext);
      const stream = fs.createWriteStream(file, { flags: 'w' });
      await new Promise((resolve, reject) => {
        stream.once('open', resolve);
        stream.once('error', reject);
      });
      recording = { file, stream, bytes: 0 };
      return { ok: true, path: file };
    } catch (error) {
      api.log.error('open recording failed', error);
      return { ok: false, error: 'rec-open-failed' };
    }
  });

  api.rpc.handle('rec-chunk', async (payload) => {
    if (!recording || disposed) return { ok: false, error: 'rec-not-open' };
    try {
      const buf = Buffer.from(String(payload?.data || ''), 'base64');
      await new Promise((resolve, reject) => {
        recording.stream.write(buf, (error) => (error ? reject(error) : resolve()));
      });
      recording.bytes += buf.length;
      return { ok: true, bytes: recording.bytes };
    } catch (error) {
      api.log.error('write recording chunk failed', error);
      await cleanupRecording(true);
      return { ok: false, error: 'rec-write-failed' };
    }
  });

  api.rpc.handle('rec-end', async () => {
    const current = recording;
    if (!current) return { ok: false, error: 'rec-not-open' };
    try {
      await new Promise((resolve, reject) => {
        current.stream.end(() => resolve());
        current.stream.once('error', reject);
      });
      const stat = await fsp.stat(current.file);
      recording = null;
      return { ok: true, path: current.file, sizeBytes: stat.size };
    } catch (error) {
      api.log.error('finish recording failed', error);
      await cleanupRecording(true);
      return { ok: false, error: 'rec-end-failed' };
    }
  });

  api.rpc.handle('rec-abort', async () => {
    await cleanupRecording(true);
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

  /**
   * 只用 main 自己记下的两个临时文件，不信任渲染层传来的任何路径。
   * 成品只写 exportVideo 默认的 Folia Exports 目录，不往任意目录写。
   */
  api.rpc.handle('mux', async (payload) => {
    const videoPath = ownedVideo;
    const audioPath = ownedAudio;
    if (!videoPath || !(await exists(videoPath))) return { ok: false, error: 'missing-input' };
    if (!audioPath || !(await exists(audioPath))) return { ok: false, error: 'missing-audio' };

    const ffmpeg = await resolveFfmpeg(payload?.ffmpegPath);
    if (!ffmpeg) return { ok: false, error: 'ffmpeg-not-found' };

    const dir = path.join(api.paths.videos, 'Folia Exports');
    try {
      await fsp.mkdir(dir, { recursive: true });
      if (!(await isDirectory(dir))) throw new Error('not-directory');
    } catch (error) {
      api.log.error('export destination unusable', error);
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
      try { await fsp.unlink(audioPath); } catch { /* 已没 */ }
      ownedAudio = '';
      return { ok: false, error: 'mux-failed', detail: result.stderr.slice(-1200) };
    }

    try {
      const stat = await fsp.stat(out);
      // 只清理自己刚生成的中间文件；渲染层给不出任何可删路径。
      await fsp.unlink(videoPath).catch(() => {});
      await fsp.unlink(audioPath).catch(() => {});
      ownedVideo = '';
      ownedAudio = '';
      return { ok: true, path: out, sizeBytes: stat.size, ffmpeg: ffmpeg.path };
    } catch (error) {
      api.log.error('stat mux output failed', error);
      return { ok: false, error: 'mux-stat-failed' };
    }
  });

  api.onDispose(() => {
    disposed = true;
    ownedVideo = '';
    ownedAudio = '';
    void cleanupAudio(true);
    void cleanupRecording(true);
  });
};



