// mods/visualizer-kinetic/editorPage.mjs
// 文字PV 操作台：把原版单文件编辑台装进一个自建的全屏浮层。
//
// 这里不再注册 host 的 homeTabs（那会在首页导航里多出一个页签），
// 入口改由样式设置面板（client.mjs 的 settingsPanel）里的「文字PV 操作台」按钮打开。
//
// 外层这一份只做三件事：
//   1. 打开时把「当前歌词 + 这首歌存过的工程 + 主题四色」推给页面（inject）；
//   2. 页面每 500ms 回一份快照 → 落进工程库，并广播给正在放的渲染页；
//   3. 播放器的进度/播放态与页面的控制条互相同步。

import {
    applyExportPrefs,
    applyGlobalPrefs,
    globalPrefsEpoch,
    isLiteHost,
    PREFS_KEYS,
    readExportPrefs,
    readKineticProjectMany,
    writeExportPrefs,
    writeGlobalPrefs,
    writeKineticProjectMany,
} from './projectMemory.mjs';
import { editorHtml } from './editorPageHtml.mjs';

/** 页内相对资源（./editor-host.js 等）的落点：模组自己目录下的 jizura/。 */
const JIZURA_BASE = new URL('./jizura/', import.meta.url).href;
const MOD_SOURCE = 'folia-kinetic';
const HOST_SOURCE = 'jizura-editor-host';

/** 当前导出落盘位置的可读名字（用户挑过文件夹就显示文件夹名，否则是相册 Movies/Folia）。 */
const currentExportDirName = () => {
    const bridge = (typeof window !== 'undefined') ? window.FoliaNative : null;
    try {
        const where = bridge && typeof bridge.exportDirWhere === 'function' ? String(bridge.exportDirWhere() || '') : '';
        return where || 'Movies/Folia';
    } catch { return 'Movies/Folia'; }
};

/** srcdoc 没有自己的地址，相对路径只能靠 <base> 指路。 */
const withBase = (html) => {
    const tag = `<base href="${JIZURA_BASE}">`;
    if (/<head[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, (match) => match + tag);
    return tag + html;
};

/**
 * 沙箱文档调 showSaveFilePicker 必抛 SecurityError（"Sandboxed documents aren't allowed to show a file picker"），
 * 所以「保存到文件」那条路一律关掉。导出改成：点按钮 → 先向宿主要素保存路径 → 用户选好 → 才开始编码，
 * 编完由 <a download> 落到那个路径（main 入口按登记的路径直接 setSavePath，不再问第二次）。
 */
/**
 * 页内补丁二：导出设置勾选框 + 一键导出的进度上报。
 * 勾上「全局导出设置」后，比例/分辨率/fps/背景/留中写回宿主（跨歌沿用）；导出范围不碰。
 * 进度不靠改引擎：直接读它自己画的 .exp-box 进度条与「374.2MB · H.264」那句完成文案。
 */
const EXPORT_JS = [
    '(function(){',
    'var prefs={lock:true};',
    'function kpost(m){try{parent.postMessage(Object.assign({source:"kinetic-page"},m),"*");}catch(e){}}',
    'var lockBox=null;',
    'function values(){var g=function(id){return document.getElementById(id);};',
    ' var a=g("eAspect"),r=g("eRes"),f=g("eFps"),k=g("eKey"),c=g("eCenter"),d=document.querySelector(".centerDirSel");',
    ' return {aspect:a?a.value:undefined,res:r?Number(r.value):undefined,fps:f?Number(f.value):undefined,keyBg:k?k.value:undefined,centerFree:c?!!c.checked:undefined,centerDir:d?d.value:undefined};}',
    'function setVal(id,v){var el=document.getElementById(id);if(!el||v===undefined||v===null)return;if(String(el.value)===String(v))return;el.value=v;el.dispatchEvent(new Event("change",{bubbles:true}));}',
    'function applyPrefs(p){if(!p||p.lock===false)return;',
    ' setVal("eAspect",p.aspect);setVal("eRes",p.res);setVal("eFps",p.fps);setVal("eKey",p.keyBg);',
    ' var c=document.getElementById("eCenter");',
    ' if(c&&typeof p.centerFree==="boolean"&&c.checked!==p.centerFree){c.checked=p.centerFree;c.dispatchEvent(new Event("change",{bubbles:true}));}',
    ' var d=document.querySelector(".centerDirSel");',
    ' if(d&&p.centerDir&&d.value!==p.centerDir){d.value=p.centerDir;d.dispatchEvent(new Event("change",{bubbles:true}));}}',
    'function mount(){if(lockBox&&document.body.contains(lockBox))return true;',
    ' var h=[].filter.call(document.querySelectorAll(".easy-sec h3"),function(el){return (el.textContent||"").trim()==="导出";})[0];',
    ' if(!h)return false;',
    ' var row=document.createElement("label");row.className="check";row.id="__kExpLock";row.style.cssText="margin:0 0 10px;";',
    ' row.innerHTML=\'<input type="checkbox" id="__kExpLockBox"><span>全局导出设置<small>勾选后画面比例、分辨率、fps、背景、留出画面中央会记住，换一首歌也沿用；导出范围不锁，每首自己选。</small></span>\';',
    ' h.insertAdjacentElement("afterend",row);',
    ' lockBox=row.querySelector("input");lockBox.checked=prefs.lock!==false;',
    ' lockBox.addEventListener("change",function(){prefs.lock=!!lockBox.checked;var v=values();v.lock=prefs.lock;kpost({type:"export-prefs-set",prefs:v});});',
    // 下面三行是安卓 Lite 壳才有的能力（选目录 / 抓播放缓存 / 缓存上限）；桌面上不显示。
    ' if(window.__kNative){',
    // 保存位置：默认相册 Movies/Folia，点了「选择文件夹」走系统目录选择器（决策权在用户）。
    ' var dr=document.createElement("div");dr.id="__kExpDir";',
    ' dr.style.cssText="margin:-4px 0 10px;display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:12px;";',
    ' dr.innerHTML=\'<span>保存到</span><b id="__kExpDirName" style="font-weight:600;max-width:148px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">Movies/Folia</b><button type="button" id="__kExpDirBtn" style="padding:3px 10px;border-radius:999px;border:1px solid rgba(255,255,255,.22);background:transparent;color:inherit;font:inherit;cursor:pointer;">选择文件夹</button>\';',
    ' row.insertAdjacentElement("afterend",dr);',
    ' var drBtn=dr.querySelector("#__kExpDirBtn");',
    ' drBtn.addEventListener("click",function(){drBtn.textContent="选择中…";kpost({type:"pick-export-dir"});});',
    // 音频：Lite 没有 <audio>，从手机里挑一首给导出用；壳拷进私有 audio/ 后这边重推。
    ' var ar=document.createElement("div");ar.id="__kExpAudio";',
    ' ar.style.cssText="margin:-4px 0 10px;display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:12px;";',
    ' ar.innerHTML=\'<span>音频</span><b id="__kExpAudioName" style="font-weight:600;max-width:132px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">未载入</b><button type="button" id="__kGrabAudioBtn" style="padding:3px 10px;border-radius:999px;border:1px solid rgba(255,255,255,.22);background:transparent;color:inherit;font:inherit;cursor:pointer;">重新抓取</button>\';',
    ' dr.insertAdjacentElement("afterend",ar);',
    ' var grBtn=ar.querySelector("#__kGrabAudioBtn");',
    ' grBtn.addEventListener("click",function(){grBtn.textContent="抓取中…";kpost({type:"grab-audio"});});',
    // 听什么存什么：壳把正在听的那首搬进 audio/，按上限留着，超了淘汰最旧的。
    ' var cr=document.createElement("div");cr.id="__kExpCache";',
    ' cr.style.cssText="margin:-4px 0 10px;display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:12px;";',
    ' cr.innerHTML=\'<span>歌曲缓存</span><b id="__kExpCacheUse" style="font-weight:600;">—</b><label style="display:inline-flex;align-items:center;gap:4px;cursor:pointer;"><input type="checkbox" id="__kExpCacheAuto" checked style="margin:0;">自动缓存</label><button type="button" id="__kExpCacheBtn" style="padding:3px 10px;border-radius:999px;border:1px solid rgba(255,255,255,.22);background:transparent;color:inherit;font:inherit;cursor:pointer;">1G</button>\';',
    ' ar.insertAdjacentElement("afterend",cr);',
    ' var crBtn=cr.querySelector("#__kExpCacheBtn");',
    ' crBtn.addEventListener("click",function(){var lv=[512,1024,2048,5120];var i=lv.indexOf(window.__kCacheLimit||1024);var nxt=lv[(i+1)%lv.length];window.__kCacheLimit=nxt;kpost({type:"cache-limit",mb:nxt});});',
    ' var crAuto=cr.querySelector("#__kExpCacheAuto");',
    ' crAuto.addEventListener("change",function(){kpost({type:"cache-auto",on:!!crAuto.checked});});',
    ' kpost({type:"cache-get"});',
    ' kpost({type:"audio-get"});',
    ' kpost({type:"export-dir-get"});',
    ' }',
    ' return true;}',
    'var tries=0;(function boot(){if(mount())return;if(tries++<80)setTimeout(boot,150);})();',
    'document.addEventListener("change",function(e){var t=e.target;if(!t)return;var id=t.id||"";',
    ' var ok=id==="eAspect"||id==="eRes"||id==="eFps"||id==="eKey"||id==="eCenter"||(t.className&&String(t.className).indexOf("centerDirSel")>=0);',
    ' if(!ok||prefs.lock===false)return;var v=values();v.lock=true;kpost({type:"export-prefs-set",prefs:v});},true);',
    'var watch=null,last=-1,done=false,moves=0,seenMid=false;',
    'function pickBox(){var all=document.querySelectorAll(".exp-box");for(var i=0;i<all.length;i++){if(!all[i].hidden)return all[i];}return null;}',
    'function stopWatch(){if(watch){clearInterval(watch);watch=null;}}',
    'function tick(){if(done)return;var box=pickBox();if(!box)return;',
    ' var bar=box.querySelector(".exp-bar"),txt=box.querySelector(".exp-text"),s=txt?String(txt.textContent||""):"";',
    ' if(s!==window.__kLastTxt){window.__kLastTxt=s;}',
    // 「帧 4468/15491」是引擎逐帧在写的真进度，比宽度条可靠（复用的 DOM 里宽度可能一上来就是 100%）。
    ' var f=s.match(/帧\\s*(\\d+)\\s*\\/\\s*(\\d+)/),pct=-1,working=false;',
    ' if(f){var a=parseFloat(f[1]),b=parseFloat(f[2]);if(b>0){pct=a/b*100;working=true;}}',
    ' if(pct<0&&bar&&bar.style&&bar.style.width)pct=parseFloat(bar.style.width);',
    ' if(isFinite(pct)&&pct>=0&&Math.abs(pct-last)>0.2){last=pct;if(pct>0&&pct<90)seenMid=true;if(pct>0.5)moves++;kpost({type:"export-progress",percent:pct});}',
    // 上一次导出的 100% 和「完成 374.2MB」都会留在 DOM 里：没见它真的动过，就不认完成。
    ' if((working||seenMid)&&moves>=1&&(/完成/.test(s)&&/\\d+(\\.\\d+)?\\s*MB/.test(s))){done=true;stopWatch();kpost({type:"export-done"});return;}}',
    'function startWatch(){done=false;moves=0;seenMid=false;last=-1;',
    ' if(watch){clearInterval(watch);watch=null;}watch=setInterval(tick,250);}',
    'window.addEventListener("message",function(e){var d=e.data;if(!d||d.source!=="folia-kinetic")return;',
    ' if(d.type==="export-prefs"){prefs=d.prefs||prefs;if(lockBox)lockBox.checked=prefs.lock!==false;applyPrefs(prefs);return;}',
    ' if(d.type==="export-dir"){var dn=document.getElementById("__kExpDirName");if(dn&&d.name)dn.textContent=String(d.name);',
    '  var db=document.getElementById("__kExpDirBtn");if(db)db.textContent="选择文件夹";return;}',
    ' if(d.type==="audio"){var an3=document.getElementById("__kExpAudioName");if(an3&&d.name)an3.textContent=String(d.name).replace(/^[0-9a-z]{8}\\s+/i,"").replace(/\\.(flac|mp3|m4a|wav|aac|ogg)$/i,"");',
    '  var gb3=document.getElementById("__kGrabAudioBtn");if(gb3)gb3.textContent="重新抓取";return;}',
    ' if(d.type==="cache"){window.__kCacheLimit=d.limitMb||1024;',
    '  var cu=document.getElementById("__kExpCacheUse");if(cu){var mb=(d.bytes||0)/1048576;cu.textContent=(d.count||0)+" 首 · "+(mb>=1?mb.toFixed(0):mb.toFixed(1))+"MB"+(d.auto?" · 自动":" · 已关");}',
    '  var cb=document.getElementById("__kExpCacheBtn");if(cb)cb.textContent=(d.limitMb>=1024?((d.limitMb/1024)+"G"):(d.limitMb+"M"));',
    '  var ca2=document.getElementById("__kExpCacheAuto");if(ca2)ca2.checked=d.auto!==false;',
    '  return;}',
    ' if(d.type==="export-name"){window.__kExpName=String(d.name||"");return;}',
    ' if(d.type==="export-now"){startWatch();var b=document.getElementById("eMP4")||document.getElementById("btnMP4");',
    '  if(!b){done=true;stopWatch();kpost({type:"export-failed"});return;}',
    '  try{b.click();}catch(err){done=true;stopWatch();kpost({type:"export-failed"});}return;}',
    '});',
    'window.__kExport={values:values,apply:applyPrefs,stop:stopWatch};',
    '})();',
].join('');

/**
 * Lite（安卓壳）的导出落盘：沙箱 iframe 里 showSaveFilePicker 必抛 AbortError、<a download> 也没人接，
 * 所以把 J.saveFile 的 MP4 那一路改成「分块交给壳」——parent 收到后调
 * FoliaNative.beginExport / appendExport / finishExport，字节直接写进手机相册 Movies/Folia。
 * 桌面端（Electron）不注入这一段，走原来的主进程保存框。
 */
const liteSaveScript = [
    'window.__kLiteSave=true;',
    'var liteSeq=0,litePending={};',
    'window.addEventListener("message",function(e){var d=e.data;',
    ' if(!d||d.source!=="folia-kinetic"||d.type!=="lite-ack")return;',
    ' var r=litePending[d.id];if(!r)return;delete litePending[d.id];r(d);});',
    'function liteCall(kind,payload){return new Promise(function(resolve){',
    ' var id=++liteSeq;litePending[id]=resolve;',
    ' try{parent.postMessage(Object.assign({source:"kinetic-page",type:"lite-save",kind:kind,id:id},payload||{}),"*");}',
    ' catch(err){delete litePending[id];resolve({ok:false,error:"post-failed"});return;}',
    ' setTimeout(function(){if(litePending[id]){delete litePending[id];resolve({ok:false,error:"timeout"});}},180000);});}',
    'function liteB64(buf){var u8=new Uint8Array(buf),out="",CH=8192;',
    ' for(var i=0;i<u8.length;i+=CH)out+=String.fromCharCode.apply(null,u8.subarray(i,i+CH));',
    ' return btoa(out);}',
    'function liteSaveBlob(name,blob){',
    ' return liteCall("begin",{name:name}).then(function(r){',
    '  if(!r.ok)throw new Error(r.error==="no-file"?"系统没建出文件（空间或相册权限）":"无法创建文件："+(r.error||""));',
    '  var off=0,CH=2*1024*1024;',
    '  function step(){',
    '   if(off>=blob.size)return Promise.resolve();',
    '   var part=blob.slice(off,Math.min(off+CH,blob.size));off+=CH;',
    '   return part.arrayBuffer().then(function(buf){',
    '    return liteCall("chunk",{b64:liteB64(buf)}).then(function(cr){',
    '     if(!cr.ok)throw new Error("写入失败（存储空间不足？）");',
    '     return step();});});}',
    '  return step().then(function(){return liteCall("end",{});}).then(function(er){',
    '   if(!er.ok)throw new Error("收尾失败："+(er.error||""));return er;});});}',
    'var liteHooked=false;',
    'function liteHook(){',
    ' if(liteHooked||!window.J||typeof window.J.saveFile!=="function")return;',
    ' if(!window.FoliaNative||typeof window.FoliaNative.beginExport!=="function"){liteHooked=true;return;}',
    ' liteHooked=true;',
    ' var orig=window.J.saveFile;',
    ' window.J.saveFile=function(filename,data){',
    '  var name=String(filename||"folia.mp4");',
    '  if(!/\\.mp4$/i.test(name))return orig.call(window.J,filename,data);',
    '  var blob=data instanceof Blob?data:new Blob([data]);',
    '  return liteSaveBlob(name,blob).then(function(){return "saved";}).catch(function(err){',
    '   try{parent.postMessage({source:"kinetic-page",type:"lite-save-failed",error:String(err&&err.message||err)},"*");}catch(e){}',
    '   throw err;});};}',
    'var liteTries=0;(function boot(){liteHook();if(!liteHooked&&liteTries++<80)setTimeout(boot,150);})();',
].join('');

/**
 * 桌面（Electron）的导出落盘：不再让页面发起 blob 下载、由主进程拦宿主会话，
 * 改成「分块交给外层 → rpc → main 用 fs.promises 写到用户选好的路径」。
 * 体验与原来一致：保存框在编码前弹一次，编完直接落盘，进度照走。
 */
const desktopSaveScript = [
    'window.__kHostSave=true;',
    'var hostSeq=0,hostPending={};',
    'window.addEventListener("message",function(e){var d=e.data;',
    ' if(!d||d.source!=="folia-kinetic"||d.type!=="host-save-ack")return;',
    ' var r=hostPending[d.id];if(!r)return;delete hostPending[d.id];r(d);});',
    'function hostCall(kind,payload){return new Promise(function(resolve){',
    ' var id=++hostSeq;hostPending[id]=resolve;',
    ' try{parent.postMessage(Object.assign({source:"kinetic-page",type:"host-save",kind:kind,id:id},payload||{}),"*");}',
    ' catch(err){delete hostPending[id];resolve({ok:false,error:"post-failed"});return;}',
    ' setTimeout(function(){if(hostPending[id]){delete hostPending[id];resolve({ok:false,error:"timeout"});}},180000);});}',
    'function hostB64(buf){var u8=new Uint8Array(buf),out="",CH=8192;',
    ' for(var i=0;i<u8.length;i+=CH)out+=String.fromCharCode.apply(null,u8.subarray(i,i+CH));',
    ' return btoa(out);}',
    'function hostSaveBlob(name,blob){',
    ' return hostCall("begin",{name:name}).then(function(r){',
    '  if(!r.ok){if(r.error==="cancelled")throw new Error("已取消保存");throw new Error("无法创建文件："+(r.error||""));}',
    '  var off=0,CH=2*1024*1024;',
    '  function step(){',
    '   if(off>=blob.size)return Promise.resolve();',
    '   var part=blob.slice(off,Math.min(off+CH,blob.size));off+=CH;',
    '   return part.arrayBuffer().then(function(buf){',
    '    return hostCall("chunk",{b64:hostB64(buf)}).then(function(cr){',
    '     if(!cr.ok)throw new Error("写入失败（磁盘空间或权限）");',
    '     return step();});});}',
    '  return step().then(function(){return hostCall("end",{});}).then(function(er){',
    '   if(!er.ok)throw new Error("收尾失败："+(er.error||""));return er;});});}',
    'var hostHooked=false;',
    'function hostHook(){',
    ' if(hostHooked||!window.J||typeof window.J.saveFile!=="function")return;',
    ' hostHooked=true;',
    ' var orig=window.J.saveFile;',
    ' window.J.saveFile=function(filename,data){',
    '  var name=String(filename||"folia.mp4");',
    '  if(!/\\.(mp4|zip|wav)$/i.test(name))return orig.call(window.J,filename,data);',
    '  var blob=data instanceof Blob?data:new Blob([data]);',
    '  return hostSaveBlob(name,blob).then(function(){return "saved";}).catch(function(err){',
    '   try{parent.postMessage({source:"kinetic-page",type:"host-save-failed",error:String(err&&err.message||err)},"*");',
    '        parent.postMessage({source:"kinetic-page",type:"export-failed"},"*");}catch(e){}',
    '   throw err;});};}',
    'var hostTries=0;(function boot(){hostHook();if(!hostHooked&&hostTries++<80)setTimeout(boot,150);})();',
].join('');

/**
 * 通用兜底：宿主没给保存能力时，退回浏览器原生下载。
 * 只在 J.saveFile 缺失时补一个实现；宿主（Electron / 安卓壳）自带的保存不动。
 */
const webSaveFallbackScript = [
    'function __kSaveBlob(name,blob){try{',
    ' var a=document.createElement("a");var u=URL.createObjectURL(blob);',
    ' a.href=u;a.download=String(name||"folia.mp4");a.rel="noopener";a.style.display="none";',
    ' document.body.appendChild(a);a.click();',
    ' setTimeout(function(){try{a.remove();URL.revokeObjectURL(u);}catch(e){}},8000);',
    ' return true;}catch(e){return false;}}',
    'var __kDlTries=0;',
    'function __kDlHook(){var J=window.J;if(J){',
    ' if(typeof J.saveFile!=="function"){J.saveFile=function(filename,data){',
    '  var blob=(data&&typeof data.arrayBuffer==="function")?data:new Blob([data]);',
    '  if(!__kSaveBlob(filename,blob))throw new Error("这个环境不支持直接下载");',
    '  return "saved";}};',
    ' return;}',
    ' if(__kDlTries++<100)setTimeout(__kDlHook,150);}',
    '__kDlHook();',
].join('');

const withSaveBridge = (html, lite = false) => {
    const tag = [
        '<script>(function(){',
        'try{Object.defineProperty(window,"showSaveFilePicker",{value:undefined,configurable:true,writable:true});}catch(e){try{window.showSaveFilePicker=undefined;}catch(e2){}}',
        'var waiting=null;',
        'var passing=false;',
        // 这一段是独立 IIFE：kpost 必须自己再定义一份，
        // 之前只写在后一个 IIFE（EXPORT_JS）里，这里一调用就 ReferenceError，
        // preventDefault 已挡掉原生流程，于是点「导出 MP4」什么都不发生。
        'function kpost(m){try{parent.postMessage(Object.assign({source:"kinetic-page"},m),"*");}catch(e){}}',
        'function tip(text){var d=document.getElementById("__kTip");if(!d){d=document.createElement("div");d.id="__kTip";d.style.cssText="position:fixed;z-index:2147483647;left:50%;top:14px;transform:translateX(-50%);background:rgba(20,20,22,.92);color:#fff;font:13px/1.6 system-ui,sans-serif;padding:8px 16px;border-radius:9px;box-shadow:0 6px 20px rgba(0,0,0,.35);pointer-events:none";document.body.appendChild(d);}d.textContent=text;}',
        'function untip(){var d=document.getElementById("__kTip");if(d)d.remove();}',
        'window.__kineticSaveTarget=null;',
        'function ask(name){return new Promise(function(res){',
        '  waiting=res;',
        '  try{parent.postMessage({source:"kinetic-page",type:"pick-path",name:name},"*");}catch(e){waiting=null;res(null);return;}',
        '  setTimeout(function(){if(waiting===res){waiting=null;res(null);}},300000);',
        '});}',
        'window.addEventListener("message",function(e){',
        '  var d=e.data;',
        '  if(!d||d.source!=="folia-kinetic")return;',
        '  if(d.type==="picked-path"){',
        '    window.__kineticSaveTarget=d.path||null;',
        '    var r=waiting;waiting=null;',
        '    if(r)r(d.path||null);',
        '    return;',
        '  }',
        '  if(d.type==="auto-path"){window.__kAutoPath=d.path||null;return;}',
        '  if(d.type==="audio-pending"){window.__kAudioPending=true;return;}',
        '  if(d.type==="audio-failed"){window.__kAudioPending=false;return;}',
        '  if(d.type==="audio"&&(d.blob||d.buffer)){',
        '    window.__kAudioPending=false;',
        '    try{',
        '      var inp=document.getElementById("audioFile");',
        '      if(!inp)return;',
        '      var f=new File([d.blob||d.buffer],d.name||"audio.mp3");',
        '      var dt=new DataTransfer();dt.items.add(f);',
        '      inp.files=dt.files;',
        '      inp.dispatchEvent(new Event("change",{bubbles:true}));',
        '    }catch(err){try{console.warn("kinetic audio",err);}catch(e2){}}',
        '  }',
        '});',
        'document.addEventListener("click",function(e){',
        '  var b=e.target&&e.target.closest?e.target.closest("#eMP4,#btnMP4"):null;',
        '  if(!b)return;',
        '  if(passing)return;',
        // 只在「确实有一份在编码」时忽略这次点击：看可见的 .exp-box 里那句「帧 x/y」。
        // 上游若没有 .exp-box（类名变了），退回整页找「帧 x/y」，宁可多拦一次也不排第二条。
        '  var boxes=document.querySelectorAll(".exp-box"),busyBox=null;',
        '  for(var bi=0;bi<boxes.length;bi++){var bx=boxes[bi];if(bx.hidden||!bx.offsetParent)continue;',
        '   if(/帧\\s*\\d+\\s*\\/\\s*\\d+/.test(bx.textContent||"")){busyBox=bx;break;}}',
        '  if(!busyBox&&!boxes.length&&document.body.innerText.indexOf("帧 ")>=0)busyBox=true;',
        '  if(busyBox)return;',
        '  e.preventDefault();e.stopPropagation();',
        '  var proceed=function(p){',
        '    if(!p){try{parent.postMessage({source:"kinetic-page",type:"export-cancelled"},"*");}catch(e){}return;}',
        '    try{parent.postMessage({source:"kinetic-page",type:"export-start"},"*");}catch(e){}',
        '    var go=function(){passing=true;try{b.click();}catch(er2){}finally{passing=false;}};',
        '    var needWait=function(){',
        '      if(window.__kAudioPending)return true;',
        '      var an=document.getElementById("audioName");',
        '      return !!(an&&an.textContent.indexOf("正在分析")>=0);',
        '    };',
        '    var nw=needWait();',
        '    if(!nw){go();return;}',
        '    tip("正在准备歌曲音频，请稍候…");',
        '    var t0=Date.now();',
        '    var wait=function(){',
        '      if(!needWait()||Date.now()-t0>240000){untip();go();return;}',
        '      setTimeout(wait,400);',
        '    };',
        '    wait();',
        '  };',
        '  var auto=window.__kAutoPath;',
        '  if(window.__kLiteSave===true){window.__kineticSaveTarget="lite";proceed("lite");return;}',
        '  if(auto){window.__kAutoPath=null;window.__kineticSaveTarget=auto;proceed(auto);return;}',
        '  var t=(window.__kExpName||(window.J&&J.ui&&J.ui.project&&(J.ui.project.title||""))||"jizura");',
        '  ask(String(t)+".mp4").then(proceed);',
        '},true);',
        '})();',
        lite ? liteSaveScript : desktopSaveScript,
        webSaveFallbackScript,
        `window.__kNative=${lite ? 'true' : 'false'}&&!!(window.FoliaNative&&window.FoliaNative.beginExport);`,
        EXPORT_JS,
        '</script>',
    ].join('');
    return /<\/body>/i.test(html) ? html.replace(/<\/body>/i, `${tag}</body>`) : html + tag;
};

const toLrc = (lines) => lines.map((line) => {
    const minutes = Math.floor(Math.max(0, line.startTime) / 60);
    const seconds = Math.max(0, line.startTime) - minutes * 60;
    return `[${String(minutes).padStart(2, '0')}:${seconds.toFixed(2).padStart(5, '0')}]${line.fullText}`;
}).join('\n');

/** 与渲染侧同一套键：有「来源 + id」用它，没有退回「歌名 + 歌手」。 */
const resolveSongKey = (song) => {
    if (!song) return null;
    if (song.source && song.id) return `${song.source}:${song.id}`;
    const title = song.title || '';
    if (!title) return null;
    return `${title}|${song.artist || ''}`;
};

/** 与舞台同一套「多键」规则：歌名键在前、id 键在后，存读都覆盖两种。 */
const resolveSongKeys = (song) => {
    if (!song) return [];
    const keys = [];
    const title = String(song.title || '').trim();
    if (title) keys.push(`${title}|${String(song.artist || '').trim()}`);
    if (song.source && song.id) keys.push(`${song.source}:${song.id}`);
    return keys;
};

const resolveFontFamily = (theme) => {
    if (!theme) return '';
    if (theme.fontFamily) return theme.fontFamily;
    const stack = Array.isArray(theme.fontFamilyStack) ? theme.fontFamilyStack : [];
    return stack[0] || '';
};

/** 只把纯数据挑出来发给页面：主题对象里不需要的函数一概不带。 */
const themePayload = (theme) => (theme ? {
    backgroundColor: theme.backgroundColor,
    primaryColor: theme.primaryColor,
    secondaryColor: theme.secondaryColor,
    accentColor: theme.accentColor,
    wordColors: theme.wordColors,
} : null);

/**
 * 在一个已经挂到 body 上的容器里装载编辑台。
 *
 * @param {any} folium
 * @param {HTMLElement} container 全屏浮层容器（调用方负责 append / remove）
 * @param {{ theme?: any; themeGetter?: () => any; onClose?: () => void; onReady?: () => void; background?: boolean; autoGenerate?: boolean; onDone?: (ok: boolean, reason?: string) => void }} options
 * @returns {{ destroy: () => void; isReady: () => boolean; inject: () => void; startAuto: (options?: { settleMs?: number }) => Promise<{ ok: boolean; reason?: string }>; signature: () => string; injectedSignature: () => string }}
 */
export const mountEditorOverlay = (folium, container, options = {}) => {
    const close = typeof options.onClose === 'function' ? options.onClose : () => undefined;
    // 后台生成：不压历史、不挂 Esc / 滑动、不同步走带，只借这个编辑台跑一次「一键生成」。
    const background = options.background === true;
    const autoGenerate = options.autoGenerate === true;
    const onDone = typeof options.onDone === 'function' ? options.onDone : null;
    const wrap = document.createElement('div');
    // 全面屏手机：底部手势条会盖住操作台的走带条，这里让出 safe-area，整页缩到可用区域内。
    wrap.style.cssText = 'position:absolute;top:0;left:0;right:0;bottom:env(safe-area-inset-bottom, 0px);overflow:hidden;background:#0b0b0c;';
    container.appendChild(wrap);

    const frame = document.createElement('iframe');
    frame.title = '文字PV 操作台';
    frame.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;border:0;';
    frame.setAttribute('allow', 'autoplay');
    // 只给脚本权限：页面拿不到宿主 origin，localStorage / IndexedDB 一律不可见；
    // 与宿主的交互全走 postMessage（jizura/editor-host.js）。
    // allow-downloads 是导出要用的：没有它 Chromium 会把 <a download> 静默丢掉，文件根本不落盘。
    frame.setAttribute('sandbox', 'allow-scripts allow-downloads');
    // Lite（安卓壳）：页面里没有保存框可弹，导出改成壳直接写手机相册（见 liteSaveScript）。
    const liteSave = isLiteHost(folium) && typeof window.FoliaNative?.beginExport === 'function';
    // 与渲染页同一条路：html 当字符串进 srcdoc，<base> 把 ./editor-host.js 指回 jizura/。
    frame.srcdoc = withSaveBridge(withBase(editorHtml), liteSave);
    wrap.appendChild(frame);

    // 返回只走手势与 Esc，不放任何悬浮按钮：左右两侧边缘往内划都能关台，中间照常编辑。

    // 浮层铺满整窗，返回只留 Esc：不再放箭头钮（点它容易误触页面内容，而且焦点在页面里时也点不到）。
    // Esc 要「一定能退回」，所以外层窗口和页面内部各挂一份捕获监听：焦点落在 iframe 里时，
    // keydown 不会冒泡到外层，只挂外层会漏。

    const disposers = [];
    let ready = false;
    let closed = false;

    /* ---- 关闭：Esc / 左右缘滑动 ---- */
    // 编辑台是 sandbox="allow-scripts" 的 iframe：页面里的键盘与触摸事件都到不了外层，
    // 由 jizura/editor-host.js 转成 postMessage 指令（escape / swipe），这里统一关台。
    // 不再往宿主 history 里压记录，免得和宿主自己的路由抢返回键。

    const playback = folium.playback.getState();
    let songKeys = resolveSongKeys(playback.song);
    let songKey = songKeys[0] || null;
    let lines = folium.lyrics.getLines();
    let lrc = toLrc(lines);
    let theme = options.theme || null;
    let fontFamily = resolveFontFamily(theme);

    /** 每次注入前现读一次歌曲 / 歌词 / 主题：预热的那份编辑台要能跟着换歌换皮肤复用。 */
    const refreshContext = () => {
        let song = null;
        try { song = folium.playback.getState().song; } catch { song = null; }
        songKeys = resolveSongKeys(song);
        songKey = songKeys[0] || null;
        try { lines = folium.lyrics.getLines(); } catch { lines = []; }
        lrc = toLrc(lines);
        if (typeof options.themeGetter === 'function') {
            try { theme = options.themeGetter() || theme; } catch { /* 保底用上一次的 */ }
        }
        fontFamily = resolveFontFamily(theme);
    };

    /**
     * 只用来判断「这份页面里的东西还跟外面一不一样」，不用很精确。
     * 换歌／换词／换皮肤／改了全局开关都要能变 —— 最后一节就是为了让改了开关后页面重注一次。
     */
    const signatureOf = () => `${songKey || ''}|${lrc.length}|${lrc.slice(0, 48)}|${String((theme && (theme.id || theme.name || theme.key)) || '')}|${globalPrefsEpoch()}`;
    let injectedSignature = '';
    let injectedAt = 0;

    const post = (message) => {
        frame.contentWindow?.postMessage({ source: MOD_SOURCE, ...message }, '*');
    };

    /*
     * 壳的「选择音频」回来后从这里进：音频已经拷进私有 audio/，
     * 这边把名字回灌给面板，并强制重推一次（audioSrcSent 清空），编辑台换掉旧音频。
     */
    if (typeof window !== 'undefined') {
        window.__foliaAudioPicked = (raw) => {
            let info = null;
            try { info = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch { info = null; }
            if (!info || !info.ok) {
                const why = info && info.error ? String(info.error) : '未选择音频';
                post({ type: 'audio', name: '' });
                try { folium.ui?.toast?.(`音频没导进来：${why}`, { type: 'error' }); } catch { /* 忽略 */ }
                return;
            }
            post({ type: 'audio', name: String(info.name || '') });
            if (typeof info.count === 'number') {
                post({ type: 'cache', count: info.count, bytes: info.bytes, limitMb: info.limitMb, auto: true });
            }
            audioSrcSent = '';
            window.__kNativeAudioMissed = false;
            exportWanted = true;
            try { pushSongAudio(true); } catch (error) { console.warn('[kinetic] 重推音频失败', error); }
        };
    }
    if (typeof window !== 'undefined') {
        window.__foliaExportDirPicked = (raw) => {
            let name = '';
            try {
                const info = typeof raw === 'string' ? JSON.parse(raw) : raw;
                if (info && info.ok && info.name) name = String(info.name);
            } catch (error) { name = ''; }
            post({ type: 'export-dir', name: name || currentExportDirName() });
        };
    }

    /**
     * 把正在放的这首歌推进编辑台。
     * 编辑台拿不到音频时，导出的 MP4 只有画面没有声音（页面会提示「未载入音乐」）。
     * 音源就是播放页 <audio> 的 folia-mod:// 地址，主窗口能直接读。
     */
    let audioSrcSent = '';
    let audioFetching = false;
    /** 后台编辑台要不要这份音频：一键导出时会临时打开。 */
    let exportWanted = false;
    // 同一首歌只下一次：28MB 走 Range 并行也要一分钟上下，缓存成 Blob 供重建的编辑台秒发。
    // 挂在 window 上：关台再开、换歌不丢，只有换 src 才重新下载。
    const audioCache = (window.__kineticAudioCache ||= { src: '', blob: null });
    const audioLog = (text) => {
        try {
            const box = window.__kineticPush || (window.__kineticPush = []);
            box.push(`${new Date().toISOString().slice(11, 19)} ${text}`);
            if (box.length > 40) box.shift();
        } catch { /* 忽略 */ }
    };
    const pushSongAudio = async (force = false) => {
        // 预热的编辑台只服务「一键生成」，用不到音频：不拉，省一次 28MB 下载。
        // 一键导出要用：调用方传 force（exportWanted）放行。
        if (background && !force && !exportWanted) return;
        if (!ready || audioFetching) return;
        let src = '';
        try {
            const el = document.querySelector('audio');
            src = el ? (el.currentSrc || el.src || '') : '';
        } catch { src = ''; }
        if (window.__kPushSrc !== src) {
            window.__kPushSrc = src;
            audioLog(`src=${src.slice(0, 60)}`);
        }
        if (!src) {
            // Lite：歌是汽水/别的播放器在放，WebView 里没有 <audio>。改从手机目录取一首：
            // 壳的 audioExportInfo/audioExportChunk（Music/Folia 优先），拼成 File 塞给引擎。
            const nativeAudio = window.FoliaNative;
            if (!nativeAudio || typeof nativeAudio.audioExportInfo !== 'function') return;
            if (audioFetching) return;
            let info = '';
            try { info = String(nativeAudio.audioExportInfo() || ''); } catch { info = ''; }
            if (!info) {
                if (window.__kNativeAudioMissed !== true) {
                    window.__kNativeAudioMissed = true;
                    audioLog('native: no file under Music/Folia');
                }
                return;
            }
            if (audioSrcSent === info) return;
            audioFetching = true;
            post({ type: 'audio-pending' });
            try {
                const parts = info.split('|');
                const fileName = parts[1] || 'audio.mp3';
                const total = Number(parts[2]) || 0;
                const STEP = 512 * 1024;
                const chunks = [];
                for (let off = 0; off < total; off += STEP) {
                    const b64 = String(nativeAudio.audioExportChunk(off, STEP) || '');
                    if (!b64) break;
                    const bin = atob(b64);
                    const bytes = new Uint8Array(bin.length);
                    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
                    chunks.push(bytes);
                }
                if (!chunks.length) {
                    audioLog('native: empty');
                    post({ type: 'audio-failed' });
                } else {
                    const type = /\.wav$/i.test(fileName) ? 'audio/wav'
                        : /\.flac$/i.test(fileName) ? 'audio/flac'
                            : /\.(m4a|aac)$/i.test(fileName) ? 'audio/mp4' : 'audio/mpeg';
                    post({ type: 'audio', name: fileName, blob: new Blob(chunks, { type }) });
                    audioSrcSent = info;
                    audioLog(`native: sent ${total}B ${fileName}`);
                }
            } catch (error) {
                audioLog(`native error ${error && error.message ? error.message : error}`);
                post({ type: 'audio-failed' });
            } finally {
                audioFetching = false;
            }
            return;
        }
        if (!/^(folia-mod|file|blob|https?):/i.test(src)) return;
        let title = 'audio';
        try { title = folium.playback.getState().song?.title || 'audio'; } catch { /* 忽略 */ }
        const name = `${title}.mp3`;
        if (audioCache.src === src && audioCache.blob) {
            if (audioSrcSent === src) return;
            audioSrcSent = src;
            post({ type: 'audio-pending' });
            post({ type: 'audio', name, blob: audioCache.blob });
            audioLog('cache-hit');
            return;
        }
        if (audioSrcSent === src) return;
        audioFetching = true;
        post({ type: 'audio-pending' });
        try {
            // folia-mod:// 的流一次读到底要 90 秒左右，但支持 Range：分 6 路并行拼回来，十秒内拿完。
            const blob = new Blob([await (async () => {
                const t0 = performance.now();
                const grab = async (range) => {
                    const ctl = new AbortController();
                    const timer = setTimeout(() => ctl.abort(), 20000);
                    try {
                        return await fetch(src, { headers: { Range: range }, cache: 'no-store', signal: ctl.signal });
                    } finally {
                        clearTimeout(timer);
                    }
                };
                const probe = await grab('bytes=0-1');
                const total = Number(((probe.headers.get('content-range') || '').split('/')[1]) || 0);
                audioLog(`probe ${probe.status} total=${total}`);
                if (!total) return new Uint8Array(await probe.arrayBuffer());
                const chunk = 2 * 1024 * 1024;
                const starts = [];
                for (let s = 0; s < total; s += chunk) starts.push(s);
                const out = new Uint8Array(total);
                let next = 0;
                const worker = async () => {
                    while (next < starts.length) {
                        const s = starts[next++];
                        const e = Math.min(total, s + chunk) - 1;
                        const res = await grab(`bytes=${s}-${e}`);
                        if (!res.ok && res.status !== 206) throw new Error(`range ${res.status}`);
                        out.set(new Uint8Array(await res.arrayBuffer()), s);
                    }
                };
                await Promise.all(Array.from({ length: Math.min(6, starts.length) }, worker));
                audioLog(`parallel ${starts.length} parts ${total} bytes in ${Math.round(performance.now() - t0)}ms`);
                return out;
            })()]);
            audioSrcSent = src;
            audioCache.src = src;
            audioCache.blob = blob;
            post({ type: 'audio', name, blob });
            audioLog('sent');
        } catch (error) {
            audioLog(`error ${error && error.message ? error.message : error}`);
            console.warn('[kinetic] 取当前音频失败', error);
            post({ type: 'audio-failed' });
            // 失败不清 audioSrcSent，免得每 300ms 重试一次；切歌换 src 会再试。
            audioSrcSent = src;
        } finally {
            audioFetching = false;
        }
    };

    /** 把歌词与存过的工程注进去；页面没就绪就等它的 ready。 */
    const sendInject = () => {
        if (!ready) return;
        refreshContext();
        // 全局开关/主题铺在单曲工程之上：切歌之后界面也该还是用户勾的那一套。
        // 导出锁（比例/分辨率/fps/背景/留中）再压在最后：换歌不回到默认，导出范围仍按每首自己的选。
        const saved = applyExportPrefs(applyGlobalPrefs(readKineticProjectMany(songKeys) || {}));
        post({
            type: 'inject',
            songKey,
            songKeys,
            lrc,
            // 存过的工程原样带上：风格、比例、fx、配色、字体、手动时间、逐字覆写都在里面。
            project: saved,
            theme: themePayload(theme),
            fontFamily,
            // 导出设置一起给页面：勾选框的初始状态与「锁住的那几项」都由它决定。
            exportPrefs: readExportPrefs(),
        });
        injectedSignature = signatureOf();
        injectedAt = Date.now();
        // 预热的那份也会被直接拿来当操作台，音频一起推过去，免得导出没声音。
        pushSongAudio(exportWanted);
    };

    /* ---- 后台一键生成：等页面就绪 → 点编辑台那颗「一键生成」→ 等快照落库 ---- */
    let autoState = 'idle';
    let autoClickedAt = 0;
    const autoWatchdogs = [];
    let autoDone = null;
    const finishAuto = (ok, reason) => {
        if (autoState === 'done' || autoState === 'idle') return;
        autoState = 'done';
        autoWatchdogs.forEach((id) => window.clearTimeout(id));
        autoWatchdogs.length = 0;
        if (autoDone) {
            const resolve = autoDone;
            autoDone = null;
            try { resolve({ ok, reason }); } catch { /* 忽略 */ }
        }
        try {
            onDone?.(ok, reason);
        } catch (error) {
            console.warn('[kinetic] 一键生成回调失败', error);
        }
    };
    const runAuto = (settleMs = 700) => {
        if (autoState !== 'idle' && autoState !== 'done') return;
        autoState = 'waiting';
        const startedAt = Date.now();
        let tries = 0;
        const attempt = () => {
            if (closed || autoState === 'done') return;
            if (!ready) {
                // 页面还在载入引擎：最多等 12 秒。
                if (Date.now() - startedAt > 12000 || ++tries > 200) {
                    finishAuto(false, 'not-ready');
                    return;
                }
                window.setTimeout(attempt, 60);
                return;
            }
            post({ type: 'auto' });
            autoState = 'running';
            autoClickedAt = Date.now();
            window.__kineticAuto = { clickAt: autoClickedAt, snaps: 0, lastSnapAt: 0, snapBytes: 0, settleMs };
            autoWatchdogs.push(window.setTimeout(() => finishAuto(false, 'timeout'), 26000));
        };
        // 刚注入完的页面要一点时间把工程落到界面上，否则一键生成读的是空工程；
        // 页面早就注好了（预热复用）就几乎不用等。
        autoWatchdogs.push(window.setTimeout(attempt, Math.max(0, settleMs)));
    };

    /** 给外面直接催一次生成，跑完返回结果；同一份预热页面可以反复用。 */
    const startAuto = (config = {}) => new Promise((resolve) => {
        if (closed) {
            resolve({ ok: false, reason: 'closed' });
            return;
        }
        if (autoState === 'done') autoState = 'idle';
        if (autoState !== 'idle') {
            resolve({ ok: false, reason: 'busy' });
            return;
        }
        autoDone = resolve;
        runAuto(typeof config.settleMs === 'number' ? config.settleMs : 700);
    });

    /* ---- 一键导出：点一次 #eMP4，页面报进度，编完落盘 ---- */
    let exportState = 'idle';
    let exportResolve = null;
    let exportTimer = null;
    const finishExport = (ok, reason) => {
        if (exportState === 'idle' || exportState === 'done') return;
        exportState = 'done';
        if (exportTimer) {
            window.clearTimeout(exportTimer);
            exportTimer = null;
        }
        // 后台台导完就不必再养着音频了；下次导出会重新打开。
        exportWanted = false;
        const resolve = exportResolve;
        exportResolve = null;
        try { resolve?.({ ok, reason }); } catch { /* 忽略 */ }
    };

    /** 后台/前台都可用：让页面自己走「选路径 → 编码 → 落盘」，进度从 DOM 上报。 */
    const startExport = () => new Promise((resolve) => {
        if (closed) {
            resolve({ ok: false, reason: 'closed' });
            return;
        }
        if (exportState === 'waiting' || exportState === 'running') {
            resolve({ ok: false, reason: 'busy' });
            return;
        }
        exportState = 'waiting';
        exportResolve = resolve;
        exportWanted = true;
        const startedAt = Date.now();
        const attempt = () => {
            if (closed) {
                finishExport(false, 'closed');
                return;
            }
            if (!ready) {
                // Lite 冷启动现装一份引擎要 20~40 秒（4.5MB 页面 + 字体），比桌面宽一截；
                // 再叠上把歌的音频送进去、离线解码分析（几十 MB 的歌要十几秒），给到 100 秒。
                if (Date.now() - startedAt > 100000) {
                    finishExport(false, 'not-ready');
                    return;
                }
                window.setTimeout(attempt, 80);
                return;
            }
            // 预热的那份可能还停在上次的歌上：先按当前播放注入一遍（顺带把音频打开）。
            try { sendInject(); } catch (error) { console.warn('[kinetic] 导出前注入失败', error); }
            let name = 'jizura.mp4';
            try {
                const songTitle = String(folium.playback.getState().song?.title || '').trim();
                if (songTitle) name = `${songTitle.replace(/[\\/:*?"<>|]/g, '_')}.mp4`;
            } catch { /* 拿不到歌名就用兜底名 */ }
            post({ type: 'export-name', name });
            const kick = (autoPath) => {
                // 一键导出不弹保存框：宿主先定好落点，页面直接开工，进度一路走到 100%。
                post({ type: 'auto-path', path: autoPath || null });
                post({ type: 'export-now' });
                exportState = 'running';
                window.__kineticExport = { startedAt: Date.now(), percent: 0 };
                if (exportTimer) window.clearTimeout(exportTimer);
                // 整曲 4K/60 也到不了这个量级；留足余量，超时只是别让按钮永远转圈。
                exportTimer = window.setTimeout(() => finishExport(false, 'timeout'), 20 * 60 * 1000);
            };
            // Lite：落点由壳的 ExportSink 直接给（相册 Movies/Folia），没有 auto-save-path 这条 rpc，
            // 问了也没人答，请求会一直挂着、按钮永远停在 1%。所以这里直接开跑，路径交给 lite 分支。
            const liteSink = typeof window.FoliaNative?.beginExport === 'function';
            if (liteSink) {
                kick(null);
                return;
            }
            Promise.resolve()
                .then(() => folium.rpc.call('auto-save-path', { name }))
                .then((result) => kick(result && result.path))
                .catch((error) => {
                    console.warn('[kinetic] 自动落点失败，退回页面兜底', error);
                    kick(null);
                });
        };
        window.setTimeout(attempt, 40);
    });

    /* ---- 编辑台 → 外层 ---- */
    let channel = null;
    if (typeof BroadcastChannel !== 'undefined') {
        channel = new BroadcastChannel('kinetic-project');
    }

    /* ---- Lite：页面分块推上来的 MP4 字节 → 壳直接写进手机相册 ---- */
    let liteHandle = null;
    const onLiteSave = (data) => {
        const reply = (payload) => post({ type: 'lite-ack', id: data.id, ...payload });
        const native = window.FoliaNative;
        try {
            if (data.kind === 'begin') {
                if (!native || typeof native.beginExport !== 'function') { reply({ ok: false, error: 'no-bridge' }); return; }
                const handle = String(native.beginExport(String(data.name || 'folia.mp4')) || '0');
                if (!handle || handle === '0') { reply({ ok: false, error: 'no-file' }); return; }
                liteHandle = handle;
                reply({ ok: true });
                return;
            }
            if (data.kind === 'chunk') {
                const ok = native && liteHandle ? Boolean(native.appendExport(Number(liteHandle), String(data.b64 || ''))) : false;
                reply({ ok, error: ok ? undefined : 'write' });
                return;
            }
            if (data.kind === 'end') {
                const result = native && liteHandle ? String(native.finishExport(Number(liteHandle)) || '') : 'ERR:no-handle';
                liteHandle = null;
                if (result.indexOf('OK:') === 0) {
                    const cut = result.lastIndexOf(':');
                    const name = result.substring(3, cut);
                    const bytes = Number(result.substring(cut + 1)) || 0;
                    window.__foliaLiteExport = { name, bytes, at: Date.now() };
                    reply({ ok: true, name, bytes });
                } else {
                    window.__foliaLiteError = { message: result, at: Date.now() };
                    reply({ ok: false, error: result });
                }
                return;
            }
            if (data.kind === 'abort') {
                if (native && liteHandle) native.abortExport(Number(liteHandle));
                liteHandle = null;
                reply({ ok: true });
            }
        } catch (error) {
            console.warn('[kinetic] 写盘失败', error);
            reply({ ok: false, error: String((error && error.message) || error) });
        }
    };

    /* ---- 桌面：页面分块推上来的编码结果 → rpc → main 流式写盘 ---- */
    let hostToken = null;
    const onHostSave = (data) => {
        const reply = (payload) => post({ type: 'host-save-ack', id: data.id, ...payload });
        try {
            if (data.kind === 'begin') {
                hostToken = `kinetic-${Date.now()}`;
                Promise.resolve()
                    .then(() => folium.rpc.call('export-open', { id: hostToken, name: data.name }))
                    .then((result) => {
                        if (result && result.ok) {
                            reply({ ok: true, path: result.path });
                            return;
                        }
                        reply({ ok: false, error: (result && result.error) || 'open-failed' });
                    })
                    .catch((error) => reply({ ok: false, error: String((error && error.message) || error) }));
                return;
            }
            if (data.kind === 'chunk') {
                Promise.resolve()
                    .then(() => folium.rpc.call('export-write', { id: hostToken, b64: data.b64 }))
                    .then((result) => reply({ ok: Boolean(result && result.ok), error: result && result.error }))
                    .catch((error) => reply({ ok: false, error: String((error && error.message) || error) }));
                return;
            }
            if (data.kind === 'end') {
                Promise.resolve()
                    .then(() => folium.rpc.call('export-end', { id: hostToken }))
                    .then((result) => {
                        if (result && result.ok) {
                            reply({ ok: true, path: result.path, name: result.name, bytes: result.size });
                            return;
                        }
                        reply({ ok: false, error: (result && result.error) || 'end-failed' });
                    })
                    .catch((error) => reply({ ok: false, error: String((error && error.message) || error) }))
                    .then(() => { hostToken = null; });
                return;
            }
            if (data.kind === 'abort') {
                Promise.resolve()
                    .then(() => folium.rpc.call('export-abort', { id: hostToken || '' }))
                    .then(() => reply({ ok: true }))
                    .catch(() => reply({ ok: true }))
                    .then(() => { hostToken = null; });
            }
        } catch (error) {
            console.warn('[kinetic] 导出写盘失败', error);
            reply({ ok: false, error: String((error && error.message) || error) });
        }
    };

    const onMessage = (event) => {
        if (event.source !== frame.contentWindow) return;
        const data = event.data;
        if (!data) return;

        // 桌面导出：页面把编码结果分块推上来，这里转给 main 流式写到已选路径。
        if (data.source === 'kinetic-page' && data.type === 'host-save') {
            onHostSave(data);
            return;
        }
        if (data.source === 'kinetic-page' && data.type === 'host-save-failed') {
            console.warn('[kinetic] 导出写盘失败：', String(data.error || 'error'));
            return;
        }

        // Lite 导出：页面把 MP4 分块推上来，这里交给壳（FoliaNative）直接写进相册。
        if (data.source === 'kinetic-page' && data.type === 'lite-save') {
            onLiteSave(data);
            return;
        }
        if (data.source === 'kinetic-page' && data.type === 'lite-save-failed') {
            window.__foliaLiteError = { message: String(data.error || 'error'), at: Date.now() };
            return;
        }

        // 编辑台点导出时先来要保存路径：交给 main 入口弹系统保存框，选好再开始编码。
        if (data.source === 'kinetic-page' && data.type === 'pick-path') {
            Promise.resolve()
                .then(() => folium.rpc.call('pick-save-path', { name: data.name }))
                .then((result) => post({ type: 'picked-path', path: (result && result.path) || null }))
                .catch((error) => {
                    console.warn('[kinetic] 保存框失败', error);
                    post({ type: 'picked-path', path: null });
                });
            return;
        }

        // 导出设置（勾选框 + 锁住的那几项）：页面自己画 UI，值统一放宿主这边。
        if (data.source === 'kinetic-page' && data.type === 'export-prefs-get') {
            post({ type: 'export-prefs', prefs: readExportPrefs() });
            return;
        }

        // 保存位置：读当前目录名 / 弹系统的「选择文件夹」。
        if (data.source === 'kinetic-page' && data.type === 'export-dir-get') {
            post({ type: 'export-dir', name: currentExportDirName() });
            return;
        }
        if (data.source === 'kinetic-page' && data.type === 'pick-export-dir') {
            const bridge = (typeof window !== 'undefined') ? window.FoliaNative : null;
            if (bridge && typeof bridge.pickExportDir === 'function') {
                try { bridge.pickExportDir(); } catch (error) { console.warn('[kinetic] 选目录失败', error); }
            } else {
                post({ type: 'export-dir', name: currentExportDirName() });
                try { folium.ui?.toast?.('这个外壳还不能选目录，先存到相册 Movies/Folia', { type: 'info' }); } catch { /* 忽略 */ }
            }
            return;
        }
        if (data.source === 'kinetic-page' && data.type === 'export-prefs-set') {
            writeExportPrefs(data.prefs || {});
            post({ type: 'export-prefs', prefs: readExportPrefs() });
            return;
        }

        // 音频：读当前那首 / 弹系统的「选择音频」（壳拷进私有 audio/ 后回调 __foliaAudioPicked）。
        if (data.source === 'kinetic-page' && data.type === 'audio-get') {
            const bridge = (typeof window !== 'undefined') ? window.FoliaNative : null;
            let name = '';
            try {
                const info = bridge && typeof bridge.audioExportInfo === 'function' ? String(bridge.audioExportInfo() || '') : '';
                if (info) name = info.split('|')[1] || '';
            } catch { name = ''; }
            post({ type: 'audio', name });
            return;
        }
        if (data.source === 'kinetic-page' && data.type === 'grab-audio') {
            const bridge = (typeof window !== 'undefined') ? window.FoliaNative : null;
            if (bridge && typeof bridge.grabCachedAudio === 'function') {
                try { bridge.grabCachedAudio(); } catch (error) { console.warn('[kinetic] 抓缓存失败', error); }
            } else {
                post({ type: 'audio', name: '' });
                try { folium.ui?.toast?.('这个外壳还不能从播放缓存取歌', { type: 'info' }); } catch { /* 忽略 */ }
            }
            return;
        }
        if (data.source === 'kinetic-page' && data.type === 'cache-get') {
            const bridge = (typeof window !== 'undefined') ? window.FoliaNative : null;
            let st = null;
            try {
                st = bridge && typeof bridge.audioCacheStatus === 'function'
                    ? JSON.parse(String(bridge.audioCacheStatus() || ''))
                    : null;
            } catch { st = null; }
            if (st) post({ type: 'cache', count: st.count, bytes: st.bytes, limitMb: st.limitMb, auto: st.auto });
            return;
        }
        if (data.source === 'kinetic-page' && data.type === 'cache-limit') {
            const bridge = (typeof window !== 'undefined') ? window.FoliaNative : null;
            let st = null;
            try {
                st = bridge && typeof bridge.setAudioCacheLimit === 'function'
                    ? JSON.parse(String(bridge.setAudioCacheLimit(Number(data.mb) || 1024) || ''))
                    : null;
            } catch { st = null; }
            if (st) post({ type: 'cache', count: st.count, bytes: st.bytes, limitMb: st.limitMb, auto: st.auto });
            return;
        }
        if (data.source === 'kinetic-page' && data.type === 'cache-auto') {
            const bridge = (typeof window !== 'undefined') ? window.FoliaNative : null;
            let st = null;
            try {
                st = bridge && typeof bridge.setAutoAudioCache === 'function'
                    ? JSON.parse(String(bridge.setAutoAudioCache(!!data.on) || ''))
                    : null;
            } catch { st = null; }
            if (st) post({ type: 'cache', count: st.count, bytes: st.bytes, limitMb: st.limitMb, auto: st.auto });
            else post({ type: 'cache', count: 0, bytes: 0, limitMb: 1024, auto: false });
            return;
        }
        if (data.source === 'kinetic-page' && data.type === 'pick-audio') {
            const bridge = (typeof window !== 'undefined') ? window.FoliaNative : null;
            if (bridge && typeof bridge.pickAudioFile === 'function') {
                try { bridge.pickAudioFile(); } catch (error) { console.warn('[kinetic] 选音频失败', error); }
            } else {
                post({ type: 'audio', name: '' });
                try { folium.ui?.toast?.('这个外壳还不能选音频，请把歌拷进应用 audio 目录', { type: 'info' }); } catch { /* 忽略 */ }
            }
            return;
        }

        // 一键导出：保存框已经选好，编码开始。
        if (data.source === 'kinetic-page' && data.type === 'export-start') {
            if (exportState === 'waiting') exportState = 'running';
            if (exportTimer) {
                window.clearTimeout(exportTimer);
                exportTimer = window.setTimeout(() => finishExport(false, 'timeout'), 20 * 60 * 1000);
            }
            try { options.onExportProgress?.(0); } catch { /* 忽略 */ }
            return;
        }
        if (data.source === 'kinetic-page' && data.type === 'export-progress') {
            const pct = Math.max(1, Math.min(100, Math.round(Number(data.percent) || 0)));
            if (window.__kineticExport) window.__kineticExport.percent = pct;
            try { options.onExportProgress?.(pct); } catch { /* 面板可能已经关了 */ }
            return;
        }
        if (data.source === 'kinetic-page' && data.type === 'export-done') {
            finishExport(true, 'done');
            return;
        }
        if (data.source === 'kinetic-page' && data.type === 'export-cancelled') {
            finishExport(false, 'cancelled');
            return;
        }
        if (data.source === 'kinetic-page' && data.type === 'export-failed') {
            finishExport(false, 'failed');
            return;
        }

        if (data.source !== HOST_SOURCE) return;

        if (data.type === 'ready') {
            ready = true;
            sendInject();
            try { options.onReady?.(); } catch (error) { console.warn('[kinetic] 就绪回调失败', error); }
            if (autoGenerate) runAuto();
            return;
        }

        if (data.type === 'snapshot') {
            const project = data.project;
            if (!project || !songKey) return;
            // 面板上的开关与主题是全局的：用户在这首歌里改一次，之后每首歌都按这一套来。
            const prefsPatch = {};
            for (const key of PREFS_KEYS) {
                if (project[key] !== undefined) prefsPatch[key] = project[key];
            }
            writeGlobalPrefs(prefsPatch);
            // plan 一并存：下次放这首歌能直接复用这份排版，不用引擎再算。
            // 两个键都写：舞台的 song 可能没有 id，只写 id 键就会「存了但播放页读不到」。
            writeKineticProjectMany(songKeys, { ...project, plan: data.plan || project.plan || null });
            if (window.__kineticAuto) {
                window.__kineticAuto.snaps += 1;
                window.__kineticAuto.lastSnapAt = Date.now();
                try { window.__kineticAuto.snapBytes = JSON.stringify(project).length; } catch { /* 忽略 */ }
            }
            if (channel) {
                channel.postMessage({ type: 'project', songKey, songKeys, project });
                if (data.plan) {
                    channel.postMessage({ type: 'plan', songKey, songKeys, sourceLyrics: lrc, plan: data.plan });
                }
            }
            // 等到带 plan 的那份快照才算生成完（带 plan 说明引擎真的排完了新的一版）。
            if (autoState === 'running') {
                const hasPlan = Boolean(data.plan || (project && project.plan));
                if (hasPlan && Date.now() - autoClickedAt > 100) finishAuto(true, 'done');
            }
            return;
        }

        if (data.type === 'close' || data.type === 'escape' || data.type === 'swipe') {
            close();
            return;
        }

        if (data.type === 'auto-miss') {
            finishAuto(false, 'not-ready');
            return;
        }

        if (data.type === 'toggle-play') {
            try { folium.playback.toggle(); } catch (error) { console.warn('[kinetic] 播放切换失败', error); }
            return;
        }

        if (data.type === 'user-seek' && Number.isFinite(data.time)) {
            try { folium.playback.seekToLyricTime(Math.max(0, data.time)); } catch (error) { console.warn('[kinetic] 跳转失败', error); }
            return;
        }

        if (data.type === 'volume' && Number.isFinite(data.volume)) {
            try { folium.playback.setVolume(data.volume); } catch (error) { console.warn('[kinetic] 设音量失败', error); }
        }
    };
    window.addEventListener('message', onMessage);

    /* ---- 外层 → 编辑台：播放头与播放态 ---- */
    let lastPlaying = null;
    let lastPosition = null;
    const syncTransport = () => {
        if (!ready) return;
        let state;
        try {
            state = folium.playback.getState();
        } catch {
            return;
        }
        if (!state.song) return;
        const playing = state.state === 'playing';
        if (playing !== lastPlaying) {
            lastPlaying = playing;
            post({ type: 'set-playing', playing });
        }
        const position = state.position;
        if (Number.isFinite(position) && (lastPosition === null || Math.abs(position - lastPosition) > 0.35)) {
            lastPosition = position;
            post({ type: 'seek', time: position });
        }
        // 换歌后音源会变：补一份新的给编辑台，否则导出还是没声音。
        pushSongAudio();
    };
    if (!background) {
        const timer = window.setInterval(syncTransport, 300);
        disposers.push(() => window.clearInterval(timer));
    }

    /* ---- 关闭：返回钮 / Esc ---- */
    const destroy = () => {
        if (closed) return;
        closed = true;
        autoWatchdogs.forEach((id) => window.clearTimeout(id));
        autoWatchdogs.length = 0;
        if (autoDone) {
            const resolve = autoDone;
            autoDone = null;
            try { resolve({ ok: false, reason: 'closed' }); } catch { /* 忽略 */ }
        }
        if (exportState === 'waiting' || exportState === 'running') finishExport(false, 'closed');
        disposers.forEach((fn) => { try { fn(); } catch { /* 忽略 */ } });
        window.removeEventListener('message', onMessage);
        window.removeEventListener('keydown', onKeydown, true);
        window.removeEventListener('keyup', onKeydown, true);
        if (channel) channel.close();
        wrap.remove();
    };

    const isEsc = (event) => event.key === 'Escape' || event.key === 'Esc' || event.code === 'Escape' || event.keyCode === 27;

    const onKeydown = (event) => {
        if (!isEsc(event)) return;
        event.preventDefault();
        event.stopPropagation();
        close();
    };

    /* ---- 关闭：Esc（外层窗口中按 Esc） ---- */
    // iframe 里按 Esc 由 editor-host 转 'escape' 消息回来；这里只管焦点在外层的情况。
    if (!background) {
        window.addEventListener('keydown', onKeydown, true);
        window.addEventListener('keyup', onKeydown, true);
    }

    disposers.push(destroy);

    return {
        destroy,
        isReady: () => ready,
        inject: () => sendInject(),
        startAuto,
        startExport,
        signature: () => { refreshContext(); return signatureOf(); },
        injectedSignature: () => injectedSignature,
        injectedAt: () => injectedAt,
    };
};
