// mods/mv-export-button/index.cjs
// 主进程：调 Folia 自带导出拿无声视频，再用本机 ffmpeg 合音成 MP4。

'use strict';

const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const { execFile, spawn } = require('node:child_process');
const { app, dialog } = require('electron');

const FFMPEG_NAME = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';

const exists = (candidate) => {
  try { return fs.statSync(candidate).isFile(); } catch { return false; }
};

const isDirectory = (candidate) => {
  try { return fs.statSync(candidate).isDirectory(); } catch { return false; }
};

const sanitize = (name) => String(name || 'MV')
  .replace(/[\\/:*?"<>|]/g, ' ')
  .replace(/\s+/g, ' ')
  .trim()
  .slice(0, 80) || 'MV';

const uniquePath = (dir, base, ext) => {
  let candidate = path.join(dir, `${base}${ext}`);
  let i = 1;
  while (exists(candidate)) {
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
    resolve(first && exists(first) ? first : null);
  });
});

/**
 * 候选顺序：显式设置 > 环境变量 > Folia 自带完整 ffmpeg > 系统 PATH > 本机常见位置。
 * Folia 自带的 ffmpeg-audio 只有音频编码器，不能拿来合视频，probe 会把它筛掉。
 */
const resolveFfmpeg = async (explicit) => {
  const explicitPath = cleanPath(explicit);
  if (explicitPath && exists(explicitPath)) {
    const probe = await probeEncoders(explicitPath);
    const encoder = encoderFor(probe);
    if (encoder) return { path: explicitPath, explicit: true, encoder };
  }

  const candidates = [];
  if (process.env.FOLIA_FFMPEG_PATH) candidates.push(cleanPath(process.env.FOLIA_FFMPEG_PATH));
  try { candidates.push(path.join(app.getAppPath(), 'ffmpeg-8.1.2', FFMPEG_NAME)); } catch { /* app 未就绪 */ }
  if (process.resourcesPath) candidates.push(path.join(process.resourcesPath, 'ffmpeg', FFMPEG_NAME));
  candidates.push('E:\\常用应用\\小丸工具箱rev190\\tools\\ffmpeg.exe');
  candidates.push('C:\\ffmpeg\\bin\\ffmpeg.exe');
  candidates.push('D:\\ffmpeg\\bin\\ffmpeg.exe');
  candidates.push('E:\\ffmpeg\\bin\\ffmpeg.exe');

  for (const candidate of candidates) {
    if (typeof candidate !== 'string' || !candidate || !exists(candidate)) continue;
    const probe = await probeEncoders(candidate);
    const encoder = encoderFor(probe);
    if (encoder) return { path: candidate, explicit: false, encoder };
  }

  const fromPath = await findOnPath();
  if (fromPath) {
    const probe = await probeEncoders(fromPath);
    const encoder = encoderFor(probe);
    if (encoder) return { path: fromPath, explicit: false, encoder };
  }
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
  let disposed = false;

  const cleanupAudio = async (removeFile = true) => {
    const current = audio;
    audio = null;
    if (!current) return;
    try { current.stream?.destroy(); } catch { /* 忽略 */ }
    if (removeFile) {
      try { await fsp.unlink(current.file); } catch { /* 已没 */ }
    }
  };

  const openAudio = async () => {
    await cleanupAudio(true);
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
      return { ok: true, path: current.file, bytes: stat.size };
    } catch (error) {
      api.log.error('finish audio temp failed', error);
      await cleanupAudio(true);
      return { ok: false, error: 'audio-end-failed' };
    }
  });

  api.rpc.handle('audio-abort', async () => {
    await cleanupAudio(true);
    return { ok: true };
  });

  /** 设置面板里的「选择文件夹」：主进程弹系统目录选择框，返回绝对路径。 */
  api.rpc.handle('pick-output-dir', async (payload) => {
    try {
      const current = cleanPath(payload?.current);
      const result = await dialog.showOpenDialog({
        title: '选择 MV 导出文件夹',
        defaultPath: current || app.getPath('videos'),
        properties: ['openDirectory', 'createDirectory'],
        buttonLabel: '选这个文件夹',
      });
      if (result.canceled) return { ok: false, cancelled: true, path: '' };
      return { ok: true, path: result.filePaths?.[0] || '' };
    } catch (error) {
      api.log.error('pick output dir failed', error);
      return { ok: false, error: String(error?.message || error) };
    }
  });

  api.rpc.handle('export', async (payload) => {
    const spec = payload?.spec || {};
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
      return result;
    } catch (error) {
      api.log.error('render export failed', error);
      return { ok: false, error: String(error?.message || error) };
    }
  });

  api.rpc.handle('mux', async (payload) => {
    const videoPath = String(payload?.videoPath || '');
    const audioPath = String(payload?.audioPath || '');
    if (!exists(videoPath) || !exists(audioPath)) return { ok: false, error: 'missing-input' };

    const ffmpeg = await resolveFfmpeg(payload?.ffmpegPath);
    if (!ffmpeg) return { ok: false, error: 'ffmpeg-not-found' };

    let dir = path.dirname(videoPath);
    const requestedDir = cleanPath(payload?.outputDir);
    if (requestedDir) {
      try {
        if (!isDirectory(requestedDir)) await fsp.mkdir(requestedDir, { recursive: true });
        if (isDirectory(requestedDir)) dir = requestedDir;
      } catch (error) {
        api.log.warn('selected output dir unusable, falling back to Folia Exports', error);
      }
    }
    const base = `${sanitize(payload?.title)} - MV - ${sanitize(payload?.quality).replace(/\s+/g, '')}`;
    const out = uniquePath(dir, base, '.mp4');
    const startSec = Math.max(0, Number(payload?.startSec) || 0);
    const durationSec = Math.max(0, Number(payload?.durationSec) || 0);

    /*
     * 视频已经从 startSec 开始渲染，不能再按 startSec 二次裁它（否则「从当前位置」会双重跳段）。
     * 音频按 startSec 输入定位，再截到视频长度。
     */
    const args = ['-y', '-hide_banner', '-loglevel', 'error', '-i', videoPath];
    if (startSec > 0) args.push('-ss', String(startSec));
    args.push('-i', audioPath, '-map', '0:v:0', '-map', '1:a:0');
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
      return { ok: false, error: 'mux-failed', detail: result.stderr.slice(-1200) };
    }

    try {
      const stat = await fsp.stat(out);
      await fsp.unlink(videoPath).catch(() => {});
      await fsp.unlink(audioPath).catch(() => {});
      return { ok: true, path: out, sizeBytes: stat.size, ffmpeg: ffmpeg.path };
    } catch (error) {
      api.log.error('stat mux output failed', error);
      return { ok: false, error: 'mux-stat-failed' };
    }
  });

  api.onDispose(() => {
    disposed = true;
    void cleanupAudio(true);
  });
};
