/*
 * 导出瘦身（export-shrink）
 *
 * 主进程盯着导出目录，新片子落稳后自动处理；这里只负责设置项、把设置推给主进程、把结果提示出来。
 */

const MODE_LOSSLESS = 'lossless';
const MODE_VISUAL = 'visual';

const cleanPath = (value) => String(value || '').trim().replace(/^["']+|["']+$/g, '').trim();

const fmtMb = (bytes) => {
  const n = Number(bytes) || 0;
  if (n >= 1073741824) return `${(n / 1073741824).toFixed(2)} GB`;
  if (n >= 1048576) return `${(n / 1048576).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(n / 1024))} KB`;
};

const baseName = (file) => String(file || '').split(/[\\/]/).pop() || '视频';

const fmtSec = (sec) => {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, '0')}`;
};

/*
 * 进度浮卡：主进程压一会儿就要「看得见」，不能只有一个转圈的 toast。
 * 固定右下角、不拦鼠标，压缩结束 6 秒后自己收起。
 */
const CARD_ID = 'esx-shrink-card';
let cardTimer = null;

const ensureCard = () => {
  let el = document.getElementById(CARD_ID);
  if (el) return el;
  el = document.createElement('div');
  el.id = CARD_ID;
  el.setAttribute('data-esx-shrink-card', 'true');
  el.style.cssText = [
    'position:fixed', 'right:18px', 'bottom:104px', 'width:318px', 'z-index:2147483000',
    'padding:13px 15px 12px', 'border-radius:14px', 'box-sizing:border-box',
    'background:rgba(17,18,21,0.93)', 'border:1px solid rgba(255,255,255,0.10)',
    'box-shadow:0 18px 44px rgba(0,0,0,0.45)', 'color:#f5f5f7',
    'font:400 13px/1.45 -apple-system,"Segoe UI","Microsoft YaHei",sans-serif',
    'pointer-events:none', 'opacity:0', 'transform:translateY(8px)',
    // 拖窗体的宿主里别让它参与布局
    'user-select:none',
  ].join(';');
  el.innerHTML = `
    <div style="display:flex;align-items:center;gap:8px;margin-bottom:8px">
      <span style="width:7px;height:7px;border-radius:50%;background:#4c9aff;flex:0 0 auto"></span>
      <span style="flex:1 1 auto;font-weight:600;font-size:13px" data-role="title">导出瘦身 · 压缩中</span>
      <span style="font-variant-numeric:tabular-nums;font-size:18px;font-weight:700" data-role="pct">0%</span>
    </div>
    <div style="height:5px;border-radius:3px;background:rgba(255,255,255,0.14);overflow:hidden;margin-bottom:8px">
      <div data-role="bar" style="height:100%;width:0%;border-radius:3px;background:linear-gradient(90deg,#4c9aff,#7bd88f);transition:width .35s ease"></div>
    </div>
    <div style="font-size:12px;color:rgba(245,245,247,0.62);white-space:nowrap;overflow:hidden;text-overflow:ellipsis" data-role="name"></div>
    <div style="font-size:12px;color:rgba(245,245,247,0.75);margin-top:3px" data-role="meta"></div>
  `;
  document.body.appendChild(el);
  requestAnimationFrame(() => {
    el.style.transition = 'opacity .28s ease, transform .28s ease';
    el.style.opacity = '1';
    el.style.transform = 'translateY(0)';
  });
  return el;
};

const setCard = ({ title, pct, name, meta, tone }) => {
  const el = ensureCard();
  const q = (role) => el.querySelector(`[data-role="${role}"]`);
  q('title').textContent = title;
  q('pct').textContent = `${Math.max(0, Math.min(100, Math.round(pct)))}%`;
  q('bar').style.width = `${Math.max(0, Math.min(100, Math.round(pct)))}%`;
  q('name').textContent = name || '';
  q('meta').textContent = meta || '';
  const accent = tone === 'success' ? '#7bd88f' : tone === 'warn' ? '#ffb44c' : tone === 'error' ? '#ff6b6b' : '#4c9aff';
  el.querySelector('span').style.background = accent;
  q('bar').style.background = tone === 'success'
    ? 'linear-gradient(90deg,#4c9aff,#7bd88f)'
    : `linear-gradient(90deg,${accent},${accent})`;
  q('pct').style.color = tone === 'success' ? '#7bd88f' : tone === 'warn' ? '#ffb44c' : tone === 'error' ? '#ff6b6b' : '#ffffff';
  if (cardTimer) { clearTimeout(cardTimer); cardTimer = null; }
  return el;
};

const settleCard = (delay) => {
  if (cardTimer) clearTimeout(cardTimer);
  cardTimer = setTimeout(() => {
    const el = document.getElementById(CARD_ID);
    if (!el) return;
    el.style.opacity = '0';
    el.style.transform = 'translateY(8px)';
    setTimeout(() => { try { el.remove(); } catch { /* 忽略 */ } }, 320);
  }, delay);
};

export default function activate(folium) {
  let settingsHandle = null;
  let offResult = null;
  let offSettings = null;

  const toast = (text, type = 'info') => {
    try { folium.ui?.toast?.(text, { type }); } catch { /* 没有 toast 就静默 */ }
  };

  const readConfig = () => {
    const values = settingsHandle?.settings?.get?.() || {};
    return {
      enabled: values.enabled !== false,
      mode: values.mode === MODE_VISUAL ? MODE_VISUAL : MODE_LOSSLESS,
      crf: Number(values.crf) || 18,
      ssimMin: Number(values.ssimMin) || 0.98,
      psnrMin: Number(values.psnrMin) || 45,
      extraDirs: String(values.extraDirs || ''),
      ffmpegPath: cleanPath(values.ffmpegPath),
      replaceOriginal: values.replaceOriginal === true,
      watchVideosRoot: values.watchVideosRoot === true,
    };
  };

  const pushConfig = async () => {
    try { await folium.rpc.call('config', readConfig()); } catch { /* 主进程没起来就算了 */ }
  };

  try {
    settingsHandle = folium.registries?.settingsSections?.register?.({
      id: 'export-shrink',
      label: { 'zh-CN': '导出瘦身', en: 'Export shrink' },
      description: {
        'zh-CN': '盯住导出目录，新片落稳后自动压小；默认重编画面并用 SSIM 跟原片比对，低于底线就整份作废、原片不动。',
        en: 'Watches the export folder and shrinks new files. By default it re-encodes and checks SSIM against the original, discarding the result when below the floor.',
      },
      settings: [
        {
          key: 'enabled',
          type: 'boolean',
          label: { 'zh-CN': '自动瘦身', en: 'Shrink automatically' },
          description: {
            'zh-CN': '关掉后只保留手动扫描，不再自动处理新文件。',
            en: 'Turn off to keep only manual scanning.',
          },
          defaultValue: true,
        },
        {
          key: 'scanExistingOnce',
          type: 'boolean',
          label: { 'zh-CN': '扫描现有视频（一次性）', en: 'Scan existing videos (one-off)' },
          description: {
            'zh-CN': '默认只处理 Folia 运行期间新出现的导出文件，目录里原有的片子一律不动。要把已存在的片子也压一遍，打开这个开关——扫完会自动关回去。',
            en: 'By default only files that show up while Folia is running are processed. Turn this on to also scan files already sitting in the folders; it flips back off after the pass.',
          },
          defaultValue: false,
        },
        {
          key: 'watchVideosRoot',
          type: 'boolean',
          label: { 'zh-CN': '整个「视频」根目录也纳入监控', en: 'Also watch the whole Videos folder' },
          description: {
            'zh-CN': '默认关。打开后「视频」根目录里新出现的任何视频（包括别的软件刚下好的片子）都会被当成新导出处理，配合「替换原片」还会移动原文件。一般只需要盯「视频\\Folia Exports」；妙控窗把片子存到「视频」根目录时再打开它。',
            en: 'Off by default. When on, any new video anywhere under the Videos folder counts as an export, and with "replace original" on the source file gets moved. Normally you only need Videos\\Folia Exports.',
          },
          defaultValue: false,
        },
        {
          key: 'mode',
          type: 'select',
          label: { 'zh-CN': '处理方式', en: 'Mode' },
          description: {
            'zh-CN': '「无损重封装」只换容器，画面与声音的码流原样搬运，体积通常只小几个百分点；「视感无损」会重编画面，能小一半以上，但严格来说不是逐字节相同——它会用 SSIM 和原片比对，低于阈值自动作废、原片不动。',
            en: 'Remux copies the streams untouched (a few percent smaller). Perceptually lossless re-encodes the video — much smaller, verified against the original with SSIM and discarded when below the threshold.',
          },
          options: [
            {
              value: MODE_VISUAL,
              label: { 'zh-CN': '视感无损重编码（SSIM 校验）', en: 'Perceptually lossless (SSIM checked)' },
            },
            {
              value: MODE_LOSSLESS,
              label: { 'zh-CN': '无损重封装（码流不变，体积基本不降）', en: 'Lossless remux (streams untouched, little saving)' },
            },
          ],
          defaultValue: MODE_VISUAL,
        },
        {
          key: 'crf',
          type: 'number',
          label: { 'zh-CN': '重编质量（CRF，越小越清）', en: 'Quality (CRF, lower is better)' },
          description: {
            'zh-CN': '只在「视感无损」下用。默认 18：妙控窗录出来的片子实测省 40%，SSIM 0.9917、PSNR 48.5dB，肉眼没有差别。调到 14 更接近原片，但只省 5% 左右。',
            en: 'Only used by the perceptually-lossless mode. 18 by default: measured 40% smaller on Remote Window recordings at SSIM 0.9917 / PSNR 48.5dB. 14 is closer to the original but only saves ~5%.',
          },
          min: 12,
          max: 26,
          step: 1,
          defaultValue: 18,
        },
        {
          key: 'ssimMin',
          type: 'number',
          label: { 'zh-CN': 'SSIM 底线', en: 'SSIM floor' },
          description: {
            'zh-CN': '重编结果和原片的结构相似度，低于这个值整份丢掉、原片保留。默认 0.98。高码率源（妙控窗录制）的 SSIM 天然偏低，真正的画质线看下面的 PSNR。',
            en: 'Below this structural similarity the re-encode is thrown away. 0.98 by default; PSNR is the real quality line for high-bitrate sources.',
          },
          min: 0.9,
          max: 0.999,
          step: 0.001,
          defaultValue: 0.98,
        },
        {
          key: 'psnrMin',
          type: 'number',
          label: { 'zh-CN': 'PSNR 底线（dB）', en: 'PSNR floor (dB)' },
          description: {
            'zh-CN': '重编结果和原片的平均峰值信噪比，低于它就作废。默认 45 dB——45 dB 以上肉眼分辨不出差别，实测 CRF 18 在妙控窗录制片上约 48.5 dB。',
            en: 'Average PSNR against the original; below it the result is discarded. 45 dB by default (above 45 dB is visually indistinguishable; CRF 18 measured ~48.5 dB).',
          },
          min: 30,
          max: 60,
          step: 0.5,
          defaultValue: 45,
        },
        {
          key: 'extraDirs',
          type: 'text',
          label: { 'zh-CN': '另外盯的目录（每行一个）', en: 'Extra folders (one per line)' },
          description: {
            'zh-CN': '默认盯「视频\\Folia Exports」和文字PV 记下的导出目录（「视频」根目录默认不盯，要盯请在上一条打开）。存到别处时把目录贴这里；贴进来的目录同样只处理新出现的文件，目录里原有的老片一律不动。',
            en: 'By default it watches Videos\\Folia Exports and the folder 文字PV remembers (the Videos root stays off unless you enable it above). Paste other export folders here; they follow the same new-files-only rule.',
          },
          defaultValue: '',
        },
        {
          key: 'ffmpegPath',
          type: 'text',
          label: { 'zh-CN': 'ffmpeg 路径（留空自动找）', en: 'ffmpeg path (empty = auto)' },
          description: {
            'zh-CN': '先认这里填的，再认 Folia 自带的 resources\\ffmpeg，最后找系统 PATH。',
            en: 'This value first, then Folia\'s bundled resources\\ffmpeg, then PATH.',
          },
          placeholder: 'C:\\ffmpeg\\bin\\ffmpeg.exe',
          defaultValue: '',
        },
        {
          key: 'replaceOriginal',
          type: 'boolean',
          label: { 'zh-CN': '瘦身后替换原片', en: 'Replace the original' },
          description: {
            'zh-CN': '打开后原片会被移进同目录的「原片」文件夹，瘦身版顶替原名。默认关，两份并存。',
            en: 'Moves the original into an "原片" folder beside it and lets the smaller file take its name. Off by default.',
          },
          defaultValue: false,
        },
      ],
    }) || null;
  } catch (error) {
    console.warn('[export-shrink] 注册设置项失败', error);
  }

  // 「扫描现有视频」是个一次性开关：打开就跑一遍历史，跑完自己关回去，避免每轮设置变化都重扫。
  let scanningExisting = false;
  const maybeScanExisting = async () => {
    if (scanningExisting) return;
    const values = settingsHandle?.settings?.get?.() || {};
    if (values.scanExistingOnce !== true) return;
    scanningExisting = true;
    toast('导出瘦身：开始扫描目录里已有的视频…', 'info');
    try {
      const res = await folium.rpc.call('scan-existing', {});
      const count = Array.isArray(res?.watching) ? res.watching.length : 0;
      toast(count ? `导出瘦身：已扫过 ${count} 个目录里的现有视频` : '导出瘦身：没有可处理的目录', 'info');
    } catch (error) {
      toast(`导出瘦身：扫描现有视频失败（${String(error?.message || error)}）`, 'error');
    } finally {
      scanningExisting = false;
      try { settingsHandle?.settings?.set?.({ scanExistingOnce: false }); } catch { /* 宿主不给写就下次再说 */ }
    }
  };

  try {
    offSettings = settingsHandle?.settings?.subscribe?.(() => {
      void pushConfig();
      void maybeScanExisting();
    }) || null;
  } catch { /* 旧宿主没有 subscribe，靠启动时那一次 */ }

  try {
    offResult = folium.rpc.on('result', (payload) => {
      if (!payload) return;
      const name = baseName(payload.file || payload.output);
      const total = Number(payload.totalSec) || 0;

      // 进度：开始 / 编码 / 校验 三个阶段，浮卡一直挂着
      if (payload.ok === null && payload.phase === 'start') {
        setCard({
          title: '导出瘦身 · 压缩中',
          pct: 0,
          name,
          meta: `${fmtMb(payload.before)} · ${payload.mode === 'lossless' ? '无损重封装' : '视感无损重编码'}${total ? ` · 片长 ${fmtSec(total)}` : ''}`,
        });
        return;
      }
      if (payload.ok === null && payload.phase === 'encode') {
        const elapsed = (Number(payload.elapsedMs) || 0) / 1000;
        const pct = Number(payload.pct) || 0;
        const eta = pct > 2 ? Math.max(0, elapsed / (pct / 100) - elapsed) : null;
        setCard({
          title: '导出瘦身 · 压缩中',
          pct,
          name,
          meta: `${fmtMb(payload.before)}${total ? ` · 片长 ${fmtSec(total)}` : ''} · 已用 ${fmtSec(elapsed)}${eta !== null ? ` · 剩余约 ${fmtSec(eta)}` : ''}`,
        });
        return;
      }
      if (payload.ok === null && payload.phase === 'verify') {
        setCard({
          title: '校验画质',
          pct: 100,
          name,
          meta: `${fmtMb(payload.before)} → ${fmtMb(payload.after)} · 正在比对 SSIM / PSNR`,
        });
        return;
      }

      if (payload.ok === true) {
        const saved = Number(payload.savedPct) || 0;
        const label = payload.mode === 'visual' ? '视感无损' : '无损重封装';
        const ssim = Number.isFinite(payload.ssim) ? `，SSIM ${payload.ssim.toFixed(4)}` : '';
        const psnr = Number.isFinite(payload.psnr) ? `、PSNR ${payload.psnr.toFixed(1)} dB` : '';
        setCard({
          title: '瘦身完成',
          pct: 100,
          name,
          meta: `${fmtMb(payload.before)} → ${fmtMb(payload.after)}，省 ${saved}%${ssim}${psnr}${payload.replaced ? ' · 原片已移入「原片」' : ''}`,
          tone: 'success',
        });
        settleCard(6000);
        toast(`${name} 已瘦身（${label}）：${fmtMb(payload.before)} → ${fmtMb(payload.after)}，省 ${saved}%${ssim}${psnr}`, 'success');
        return;
      }
      const error = String(payload.error || '');
      if (error === 'already-tight') {
        toast(`${name} 已经是最紧的了，保持原样`, 'info');
        return;
      }
      if (error === 'already-shrunk') return; // 之前压过，静默跳过
      if (error === 'quality-below') {
        const sq = Number.isFinite(payload.ssim) ? `SSIM ${Number(payload.ssim).toFixed(4)}` : 'SSIM —';
        const pq = Number.isFinite(payload.psnr) ? `PSNR ${Number(payload.psnr).toFixed(1)} dB` : 'PSNR —';
        setCard({ title: '没到画质底线，已作废', pct: 100, name, meta: `${sq} / ${pq} · 原片没动`, tone: 'warn' });
        settleCard(8000);
        toast(`${name} 重编后 ${sq} / ${pq}，没到质量底线，已作废，原片没动`, 'warning');
        return;
      }
      if (error === 'ffmpeg-not-found') {
        setCard({ title: '找不到 ffmpeg', pct: 0, name, meta: '去设置里填 ffmpeg 路径', tone: 'error' });
        settleCard(8000);
        toast('导出瘦身：找不到 ffmpeg，去设置里填路径', 'error');
        return;
      }
      if (error === 'quality-unavailable') {
        setCard({ title: '画质校验没量到，已作废', pct: 100, name, meta: 'SSIM / PSNR 缺项 · 原片没动', tone: 'warn' });
        settleCard(8000);
        toast(`${name} 的 SSIM / PSNR 没量全，结果已作废，原片没动`, 'warning');
        return;
      }
      if (error === 'commit-failed') {
        const where = payload.restoredTo ? `原片已放回 ${payload.restoredTo}` : '原片仍在原处';
        setCard({ title: '瘦身结果没能落地', pct: 100, name, meta: `${String(payload.detail || '')} · ${where}`, tone: 'error' });
        settleCard(9000);
        toast(`${name} 的瘦身结果没能保存：${String(payload.detail || '')}；${where}`, 'error');
        return;
      }
      if (payload.hint === 'container-incompatible') {
        toast(`${name} 是 webm / vp9，装不进 mp4；想要变小小得开「视感无损」`, 'warning');
        return;
      }
      if (error) {
        setCard({ title: '瘦身中断', pct: 0, name, meta: String(error), tone: 'error' });
        settleCard(8000);
        toast(`${name} 没能瘦身：${error}`, 'warning');
      }
    });
  } catch (error) {
    console.warn('[export-shrink] 监听结果失败', error);
  }

  void pushConfig();
  console.info('[export-shrink] activated');

  return () => {
    try { offResult && offResult(); } catch { /* 忽略 */ }
    offResult = null;
    try { offSettings && offSettings(); } catch { /* 忽略 */ }
    offSettings = null;
    try { settingsHandle?.unregister?.(); } catch { /* 忽略 */ }
    settingsHandle = null;
  };
}
