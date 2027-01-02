// 启动即全屏 — 每次打开 Folia 自动把窗口切成满屏（任务栏、标题栏都不再挡着）
//
// 宿主没有「启动时全屏」这个选项，唯一可靠的做法是点它自己的那颗「进入全屏」按钮：
// 走的是宿主原本的窗口逻辑，不碰窗口 API、不写宿主设置、不联网。

const FIELDS = [
    {
        key: 'onLaunch',
        type: 'boolean',
        label: { 'zh-CN': '每次启动自动全屏', en: 'Fullscreen on launch' },
        description: {
            'zh-CN': '启动约一秒后自动进全屏。关掉就只在命令面板里手动切。',
            en: 'Enter fullscreen about a second after the window opens. Turn off to only switch by command.',
        },
        defaultValue: true,
    },
];

const ENTER_RE = /进入全屏|全屏模式|Enter fullscreen|Go fullscreen/i;
const EXIT_RE = /退出全屏|退出全萤幕|Exit fullscreen|Leave fullscreen/i;

export default function activate(folium) {
    let section = null;
    try {
        section = folium.registries?.settingsSections?.register?.({
            id: 'auto-fullscreen',
            label: { 'zh-CN': '启动即全屏', en: 'Launch fullscreen' },
            description: {
                'zh-CN': '打开 Folia 就自动满屏，底下那条任务栏和窗口按钮都不再挡画面。',
                en: 'Go fullscreen on every launch so the taskbar and window buttons stop covering the picture.',
            },
            settings: FIELDS,
        });
    } catch { /* 老宿主没有设置区就用默认值 */ }

    const config = () => {
        const v = (() => { try { return section?.settings?.get?.() || {}; } catch { return {}; } })();
        return { onLaunch: v.onLaunch !== false };
    };

    const labelOf = (el) => `${el.getAttribute?.('aria-label') || ''} ${el.getAttribute?.('title') || ''}`.trim();

    /** 宿主那颗全屏按钮：全屏前进叫「进入全屏」，全屏后叫「退出全屏」，就靠它判断状态。 */
    const findToggle = () => {
        const list = [...document.querySelectorAll('button,[role="button"]')];
        return list.find((el) => ENTER_RE.test(labelOf(el)) || EXIT_RE.test(labelOf(el))) || null;
    };

    const isFullscreen = () => {
        const btn = findToggle();
        if (btn) return EXIT_RE.test(labelOf(btn));
        return Boolean(document.fullscreenElement);
    };

    /** 全屏按钮在宿主的顶栏里，可能还没挂出来，也可能透明不可见——用程序点击，不依赖坐标。 */
    const enter = () => {
        const btn = findToggle();
        if (!btn) return 'missing';
        if (EXIT_RE.test(labelOf(btn))) return 'already';
        btn.click();
        return 'clicked';
    };

    const exit = () => {
        const btn = findToggle();
        if (!btn) return 'missing';
        if (ENTER_RE.test(labelOf(btn))) return 'already';
        btn.click();
        return 'clicked';
    };

    const toggle = () => (isFullscreen() ? exit() : enter());

    /* ── 启动自动全屏：等按钮挂出来再点，点一次就收工 ───────────── */
    let autoTimer = 0;
    let autoDone = false;
    let tries = 0;

    const stopAuto = () => {
        if (autoTimer) { clearInterval(autoTimer); autoTimer = 0; }
    };

    const autoStep = () => {
        if (autoDone) return stopAuto();
        tries += 1;
        const btn = findToggle();
        if (btn) {
            if (EXIT_RE.test(labelOf(btn))) {
                // 已经是全屏（宿主自己恢复的），不用再动
                autoDone = true;
                return stopAuto();
            }
            btn.click();
            autoDone = true;
            stopAuto();
            // 有些情况下宿主首帧还没布局完会吃掉这次点击，隔一下补一次
            window.setTimeout(() => {
                if (isFullscreen()) return;
                try { findToggle()?.click(); } catch { /* 忽略 */ }
            }, 1600);
            return;
        }
        if (tries > 150) stopAuto(); // 约 45 秒还没出现就放弃，不打扰
    };

    const startAuto = () => {
        stopAuto();
        autoDone = false;
        tries = 0;
        autoTimer = window.setInterval(autoStep, 300);
        autoStep();
    };

    if (config().onLaunch) window.setTimeout(startAuto, 900);

    /* ── 命令面板 ─────────────────────────────────────────────── */
    const L = (zh, en) => ({ 'zh-CN': zh, en });
    try {
        folium.registries.commands.register({
            id: 'auto-fullscreen-toggle',
            label: L('切换全屏', 'Toggle fullscreen'),
            keywords: ['全屏', '满屏', 'fullscreen', 'fs', '窗口'],
            run() {
                const r = toggle();
                if (r === 'missing') return '没找到宿主的全屏按钮，先切到播放页再试';
                return isFullscreen() ? '已进入全屏' : '已退出全屏';
            },
        });
        folium.registries.commands.register({
            id: 'auto-fullscreen-enter',
            label: L('进入全屏', 'Enter fullscreen'),
            keywords: ['全屏', '进入全屏', 'fullscreen', 'max'],
            run() {
                const r = enter();
                if (r === 'missing') return '没找到宿主的全屏按钮';
                return r === 'already' ? '本来就在全屏' : '已进入全屏';
            },
        });
    } catch { /* 老宿主没有命令面板就算了 */ }

    try {
        window.__autoFullscreen = {
            state: () => ({ fullscreen: isFullscreen(), config: config(), autoDone }),
            enter,
            exit,
            toggle,
            kick: startAuto,
        };
    } catch { /* 忽略 */ }

    try {
        folium.onDispose?.(() => {
            stopAuto();
            try { delete window.__autoFullscreen; } catch { /* 忽略 */ }
        });
    } catch { /* 忽略 */ }
}
