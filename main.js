const { app, BrowserWindow, ipcMain, screen, desktopCapturer, powerMonitor, globalShortcut, shell, session, dialog, clipboard, nativeImage, Tray, Menu } = require('electron');
// Giữ thư mục dữ liệu từ trước khi đổi tên app, để không mất cài đặt và dữ liệu cũ (KEEP-OLD)
app.setPath('userData', require('path').join(app.getPath('appData'), 'Mon Cam')); // KEEP-OLD
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const { Recorder, BT709 } = require('./lib/recorder');
const { run, probe, ffmpegPath, ffEnv } = require('./lib/ff');
const { joinFiles, muxSegment, addCover } = require('./lib/compose');
const { renderSegments, makeGif, cleanSegs } = require('./lib/segments');
const { grabHdr } = require('./lib/hdrgrab');

const APP_TITLE = 'M Cam';
const HEADER_H = 58;
const isWin = process.platform === 'win32';

if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }
// Màn hình bật HDR: không cho video đi đường overlay phần cứng (đường đó hiểu sai màu video SDR → cháy sáng)
app.commandLine.appendSwitch('disable-direct-composition-video-overlays');

// ---------- Cài đặt ----------
const userDir = app.getPath('userData');
const settingsFile = path.join(userDir, 'settings.json');
const DEFAULTS = {
  format: 'mp4', fps: 30, quality: 'medium', cursor: true, clickFx: false, audio: true,
  countdown: false, hideWhileRec: true, openEditorAfter: true,
  outDir: path.join(app.getPath('videos'), 'Mon Cam'),
  shotDir: path.join(app.getPath('pictures'), 'Mon Cam'),
  closeToTray: true, launchAtLogin: false, trayTipShown: false,
  rememberShot: true, lastShot: null, rememberRegion: true, hdrShot: true,
  showKeys: false, keysCorner: 'bl',
  gifFps: 15, gifScale: 75, lastRegion: null, homeBounds: null, edBounds: null,
};
let settings = { ...DEFAULTS };
try { settings = { ...DEFAULTS, ...JSON.parse(fs.readFileSync(settingsFile, 'utf8')) }; } catch {}
// Bản 2.1.1 để "Chụp kiểu tương thích HDR" mặc định bật → chuyển về tắt 1 lần (chụp kiểu thường luôn nét)
if (settings.hdrCaptureV !== 2) { settings.hdrCapture = false; settings.hdrCaptureV = 2; }
function saveSettings() {
  try { fs.mkdirSync(userDir, { recursive: true }); fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2)); } catch {}
}
const dirs = {
  thumbs: path.join(userDir, 'thumbs'),
  sources: path.join(userDir, 'gif-sources'),
  tmp: path.join(userDir, 'tmp'),
};
Object.values(dirs).forEach(d => fs.mkdirSync(d, { recursive: true }));

const preload = path.join(__dirname, 'preload.js');
const page = f => path.join(__dirname, 'src', f);
let win = null;

// ---------- Cửa sổ chính ----------
// Màn chính gọn; khi mở màn Xem lại & cắt thì cửa sổ nở rộng ra, quay về thì thu lại
const SIZES = {
  home: { w: 440, h: 400, minW: 430, minH: 340, key: 'homeBounds2' },
  editor: { w: 1040, h: 700, minW: 860, minH: 580, key: 'edBounds' },
};
let layout = 'home';
function createMain() {
  const z = SIZES.home;
  const b = settings.homeBounds2 || {};
  win = new BrowserWindow({
    title: APP_TITLE, backgroundColor: '#1F2126',
    width: b.width || z.w, height: b.height || z.h, x: b.x, y: b.y, minWidth: z.minW, minHeight: z.minH,
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#1F2126', symbolColor: '#FFFFFF', height: HEADER_H },
    autoHideMenuBar: true, show: false,
    icon: path.join(__dirname, 'build', 'icon.png'),
    webPreferences: { preload, backgroundThrottling: false },
  });
  win.loadFile(page('index.html'));
  win.once('ready-to-show', () => { if (!process.argv.includes('--hidden')) win.show(); });
  const keep = () => {
    if (!win || win.isMinimized() || win.isMaximized() || win._resizing) return;
    settings[SIZES[layout].key] = win.getBounds();
    saveSettings();
  };
  win.on('resize', keep); win.on('move', keep);
  win.on('close', e => {
    if (quitting || !settings.closeToTray) return;
    e.preventDefault();
    win.hide();
    if (!settings.trayTipShown && tray) {
      settings.trayTipShown = true; saveSettings();
      try { tray.displayBalloon({ title: 'M Cam vẫn đang chạy', content: 'Bấm PrtSc để chụp ảnh. Chuột phải icon ở khay để quay hoặc thoát hẳn.', iconType: 'info' }); } catch {}
    }
  });
  win.on('closed', () => { win = null; });
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', e => e.preventDefault());   // thả file lỡ ra ngoài vùng xử lý: không để trang bị thay
}
function setLayout(mode) {
  if (!win || !SIZES[mode] || mode === layout) return;
  const old = win.getBounds();
  layout = mode;
  const z = SIZES[mode], saved = settings[z.key];
  if (win.isMaximized()) return;
  win._resizing = true;
  win.setMinimumSize(Math.min(z.minW, old.width), Math.min(z.minH, old.height));
  let w = saved ? saved.width : z.w, h = saved ? saved.height : z.h;
  // giữ tâm cửa sổ, không cho tràn khỏi màn hình
  const wa = screen.getDisplayMatching(old).workArea;
  w = Math.min(w, wa.width); h = Math.min(h, wa.height);
  let x = Math.round(old.x + (old.width - w) / 2), y = Math.round(old.y + (old.height - h) / 2);
  x = Math.min(Math.max(x, wa.x), wa.x + wa.width - w); y = Math.min(Math.max(y, wa.y), wa.y + wa.height - h);
  win.setBounds({ x, y, width: w, height: h }, true);
  win.setMinimumSize(z.minW, z.minH);
  setTimeout(() => { if (win) win._resizing = false; }, 400);
}
const send = (ch, data) => { if (win && !win.isDestroyed()) win.webContents.send(ch, data); };
function showMain() { if (!win) return; if (win.isMinimized()) win.restore(); win.show(); win.focus(); }

app.on('second-instance', showMain);
app.on('before-quit', () => { quitting = true; });

// Âm thanh máy: getDisplayMedia trong cửa sổ chính trả về tiếng loopback của Windows
function setupAudioCapture() {
  session.defaultSession.setDisplayMediaRequestHandler((req, cb) => {
    desktopCapturer.getSources({ types: ['screen'] }).then(s => {
      try { cb(isWin ? { video: s[0], audio: 'loopback' } : { video: s[0] }); } catch {}
    }, () => { try { cb({}); } catch {} });
  });
}

// ---------- Toạ độ ----------
// Electron dùng toạ độ DIP; ffmpeg cần pixel thật của màn hình
function toPhysical(rect) {
  let r = rect;
  if (isWin) r = screen.dipToScreenRect(null, rect);
  else { const d = screen.getDisplayMatching(rect); const s = d.scaleFactor; r = { x: rect.x * s, y: rect.y * s, width: rect.width * s, height: rect.height * s }; }
  const x = Math.round(r.x), y = Math.round(r.y);
  let w = Math.round(r.width), h = Math.round(r.height);
  w -= w % 2; h -= h % 2;
  return { x, y, w: Math.max(2, w), h: Math.max(2, h) };
}

// Chụp 1 màn hình thành PNG (data URL) bằng ffmpeg gdigrab
function grabDisplay(d) {
  return new Promise((resolve, reject) => {
    const r = screen.dipToScreenRect(null, d.bounds);
    const args = ['-hide_banner', '-loglevel', 'error', '-f', 'gdigrab', '-framerate', '5', '-draw_mouse', '0',
      '-offset_x', String(Math.round(r.x)), '-offset_y', String(Math.round(r.y)),
      '-video_size', `${Math.round(r.width)}x${Math.round(r.height)}`, '-i', 'desktop',
      '-frames:v', '1', '-c:v', 'png', '-compression_level', '1', '-f', 'image2pipe', '-'];
    const p = spawn(ffmpegPath(), args, { windowsHide: true, env: ffEnv });
    const chunks = [];
    const t = setTimeout(() => { try { p.kill(); } catch {} }, 5000);
    p.stdout.on('data', c => chunks.push(c));
    p.on('error', e => { clearTimeout(t); reject(e); });
    p.on('close', code => {
      clearTimeout(t);
      const buf = Buffer.concat(chunks);
      if (code === 0 && buf.length > 100) resolve('data:image/png;base64,' + buf.toString('base64'));
      else reject(new Error('gdigrab ' + code));
    });
  });
}

// Kích thước pixel thật của 1 màn (Windows: hỏi thẳng hệ điều hành, không tin scaleFactor có thể đã cũ)
function physSize(d) {
  if (isWin) { try { const r = screen.dipToScreenRect(null, d.bounds); return { w: Math.round(r.width), h: Math.round(r.height) }; } catch {} }
  return { w: Math.round(d.size.width * d.scaleFactor), h: Math.round(d.size.height * d.scaleFactor) };
}
// Chụp nền cho từng màn bằng Chromium, xin ĐÚNG kích thước của màn đó (mỗi cỡ màn hỏi riêng, để màn nhỏ
// không bị phóng to theo màn lớn). Ảnh nhận về nhỏ hơn kích thước thật → coi là hỏng (sẽ bị mờ) → trả null.
async function grabChromium(displays) {
  const out = displays.map(() => null), log = [];
  const groups = new Map();
  displays.forEach((d, i) => { const p = physSize(d), k = p.w + 'x' + p.h; if (!groups.has(k)) groups.set(k, { p, idx: [] }); groups.get(k).idx.push(i); });
  for (const { p, idx } of groups.values()) {
    let src = [];
    try { src = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: p.w, height: p.h } }); } catch {}
    for (const i of idx) {
      const d = displays[i];
      const m = src.find(x => String(x.display_id) === String(d.id)) || (displays.length === 1 ? src[0] : null);
      if (!m) { log.push(`${d.id}: không có nguồn`); continue; }
      const z = m.thumbnail.getSize();
      log.push(`${d.id}: cần ${p.w}x${p.h} scale ${d.scaleFactor} · nhận ${z.width}x${z.height}`);
      if (z.width < p.w - 2 || z.height < p.h - 2) continue;   // thiếu pixel → sẽ mờ
      out[i] = m.thumbnail.toDataURL();
    }
  }
  return { out, log };
}
// Màn đang bật HDR? (Chromium báo không gian màu tuyến tính scRGB / PQ / HLG cho màn HDR)
function isHdrDisplay(d) { return /linear|scrgb|pq|hlg|2084|hdr/i.test(String(d.colorSpace || '')) || (d.depthPerComponent || 8) > 8; }
// Chụp các màn HDR bằng khung 16-bit rồi đổi màu đúng như mắt thấy (lib/hdrgrab.js).
// ddagrab đánh số màn theo DXGI, không cho toạ độ → ghép với màn Electron theo kích thước; trùng cỡ thì so ảnh nhỏ với ảnh gdigrab.
async function grabHdrDisplays(displays, want, sdr, log) {
  const out = displays.map(() => null), shots = [];
  // chụp mọi màn cùng lúc (không chờ lần lượt) cho nhanh
  const t0 = Date.now();
  await Promise.all(Array.from({ length: Math.min(8, displays.length) }, (_, k) => grabHdr(k)
    .then(g => { shots.push({ k, ...g }); log.push(`HDR16 màn DXGI ${k}: ${g.w}x${g.h} · ${g.info}`); })
    .catch(e => log.push(`HDR16 màn DXGI ${k}: lỗi ${shortErr(e)}`))));
  shots.sort((a, b) => a.k - b.k);
  log.push(`HDR16 chụp xong sau ${Date.now() - t0} ms`);
  const tiny = img => { try { const b = img.resize({ width: 32, height: 18, quality: 'good' }).toBitmap(); const v = []; for (let i = 0; i < b.length; i += 4) v.push(b[i] + b[i + 1] + b[i + 2]); return v; } catch { return null; } };
  const used = new Set();
  displays.forEach((d, i) => {
    if (!want[i]) return;
    const p = physSize(d);
    const cands = shots.filter(s => !used.has(s.k) && Math.abs(s.w - p.w) <= 2 && Math.abs(s.h - p.h) <= 2);
    let pick = cands[0];
    if (cands.length > 1 && sdr[i]) {   // trùng cỡ: chọn ảnh giống ảnh gdigrab nhất
      const ref = tiny(nativeImage.createFromDataURL(sdr[i]));
      let best = Infinity;
      for (const c of cands) {
        const v = tiny(nativeImage.createFromBitmap(c.bgra, { width: c.w, height: c.h }));
        if (!ref || !v) continue;
        let dsum = 0; for (let j = 0; j < v.length; j++) dsum += Math.abs(v[j] - ref[j]);
        if (dsum < best) { best = dsum; pick = c; }
      }
    }
    if (!pick) { log.push(`${d.id}: HDR16 không có ảnh cỡ ${p.w}x${p.h}`); return; }
    used.add(pick.k);
    out[i] = nativeImage.createFromBitmap(pick.bgra, { width: pick.w, height: pick.h }).toDataURL();
    log.push(`${d.id}: dùng ảnh HDR16 (DXGI ${pick.k})`);
  });
  return out;
}
// Nhật ký ngắn mỗi lần chụp (để tìm nguyên nhân khi ảnh bị mờ): %APPDATA%/Mon Cam/shot-log.txt, giữ 60 dòng
function shotLog(lines) {
  try {
    const f = path.join(userDir, 'shot-log.txt');
    let old = []; try { old = fs.readFileSync(f, 'utf8').split('\n').filter(Boolean); } catch {}
    const now = new Date().toISOString().replace('T', ' ').slice(0, 19);
    fs.writeFileSync(f, [...old, ...lines.map(l => now + '  ' + l)].slice(-60).join('\n') + '\n');
  } catch {}
}

// ---------- Chọn vùng ----------
// Vùng đã chọn lần trước (nếu nằm trên màn này) để hiện sẵn khi chọn vùng mới
function lastRectOn(d, region = settings.lastRegion) {
  const l = region && region.dip;
  if (!l) return null;
  const b = d.bounds;
  if (l.x < b.x || l.y < b.y || l.x + l.width > b.x + b.width || l.y + l.height > b.y + b.height) return null;
  return { x: l.x - b.x, y: l.y - b.y, w: l.width, h: l.height };
}
let overlays = [];
let selecting = null;
// Cửa sổ chọn vùng được tạo sẵn và giấu ngoài màn hình (trong suốt, không nhận chuột).
// Khi cần chỉ việc đưa vào đúng màn hình → hiện tức thì, không có hiệu ứng mở cửa sổ của Windows.
const OFF = -32000;
const pool = new Map();   // displayId -> BrowserWindow
function overlayFor(d) {
  let o = pool.get(d.id);
  if (o && !o.isDestroyed()) return o;
  o = new BrowserWindow({
    x: OFF, y: OFF, width: d.bounds.width, height: d.bounds.height,
    frame: false, transparent: false, backgroundColor: '#000000', resizable: false, movable: false,
    skipTaskbar: true, alwaysOnTop: true, fullscreenable: false, show: false, hasShadow: false, enableLargerThanScreen: true,
    type: isWin ? 'toolbar' : undefined,   // không hiện trong Alt+Tab
    webPreferences: { preload, backgroundThrottling: false },
  });
  o.setOpacity(0);
  o.setIgnoreMouseEvents(true);
  o.loadFile(page('overlay.html'));
  o.webContents.on('did-finish-load', () => { o.webContents.setZoomFactor(1); o.webContents.setVisualZoomLevelLimits(1, 1).catch(() => {}); });
  o.webContents.on('zoom-changed', () => o.webContents.setZoomFactor(1));   // Ctrl+lăn chuột không được phóng ảnh
  o._ready = new Promise(r => o.webContents.once('did-finish-load', r));
  o.once('ready-to-show', () => o.showInactive());
  o.on('closed', () => { if (pool.get(d.id) === o) pool.delete(d.id); });
  pool.set(d.id, o);
  return o;
}
function parkOverlay(o) {
  if (!o || o.isDestroyed()) return;
  o.webContents.send('sel:reset');
  o.setOpacity(0);
  o.setIgnoreMouseEvents(true);
  o.setBounds({ x: OFF, y: OFF, width: o.getBounds().width, height: o.getBounds().height });
}
// Cửa sổ chọn vùng để sẵn lâu ngày có thể giữ thông số màn hình cũ (đổi Scale, cắm/rút màn, ngủ dậy, Remote Desktop)
// → bỏ hết và tạo mới, giống như mở lại app
function renewOverlays() {
  if (selecting) return setTimeout(renewOverlays, 2000);
  for (const [id, o] of pool) { if (!o.isDestroyed()) o.destroy(); pool.delete(id); }
  setTimeout(warmOverlays, 800);
}
function onMetrics(e, d, changed) { if (!changed || changed.some(c => c !== 'workArea')) renewOverlays(); }
function warmOverlays() {
  const ids = new Set(screen.getAllDisplays().map(d => d.id));
  for (const [id, o] of pool) if (!ids.has(id)) { if (!o.isDestroyed()) o.destroy(); pool.delete(id); }
  screen.getAllDisplays().forEach(overlayFor);
}

async function startSelection(opts = {}) {
  if (rec || selecting) return;
  selecting = true;
  const mainWasVisible = win && win.isVisible() && !win.isMinimized();
  // Chọn vùng QUAY: ẩn hẳn Mon Cam ngay từ đầu (trước khi chụp ảnh nền) và giữ ẩn tới khi quay xong / huỷ.
  // Chụp ảnh: giữ nguyên cửa sổ như cũ.
  if (!opts.shot && mainWasVisible) { win.hide(); await new Promise(r => setTimeout(r, 250)); }
  const displays = screen.getAllDisplays();
  // Mặc định chụp bằng Chromium (đúng độ phân giải thật, nét ở mọi Scale). Ảnh Chromium trả về thiếu pixel
  // (hay gặp sau khi đổi màn / Scale / ngủ dậy) → tự chụp lại màn đó bằng ffmpeg ở độ phân giải gốc.
  // Bật "Chụp chuẩn màu": chụp bằng ffmpeg gdigrab (mọi màn cùng lúc) → app như Zalo không bị trắng chói. Tắt = Chromium, nhanh hơn
  let grabs = displays.map(() => null), log = [];
  const t0 = Date.now();
  let how = 'Chromium';
  if (opts.shot) log.push('màn: ' + displays.map(d => `${d.id} ${d.colorSpace || '?'} ${d.depthPerComponent || '?'}bit${isHdrDisplay(d) ? ' (HDR)' : ''}`).join(' | '));
  if (isWin && opts.shot && settings.hdrShot !== false) {
    how = 'chuẩn màu (gdigrab)';
    const hdr = displays.map(isHdrDisplay);
    // màn HDR: thử chụp khung 16-bit rồi đổi màu (gdigrab trên màn HDR thật vẫn có thể bị chói); chạy song song với gdigrab
    const [gdi, h16] = await Promise.all([
      Promise.all(displays.map(d => grabDisplay(d).catch(() => null))),
      hdr.some(Boolean) ? grabHdrDisplays(displays, hdr, displays.map(() => null), log).catch(e => { log.push('HDR16 lỗi: ' + shortErr(e)); return []; }) : Promise.resolve([]),
    ]);
    grabs = displays.map((d, i) => h16[i] || gdi[i]);
    if (h16.some(Boolean)) how = 'chuẩn màu (HDR16 + gdigrab)';
    log.push('chuẩn màu: gdigrab ' + gdi.map(g => g ? 'ok' : 'lỗi').join(','));
  }
  if (grabs.some(g => !g)) {
    const c = await grabChromium(displays);
    log.push(...c.log);
    grabs = grabs.map((g, i) => g || c.out[i]);
    if (isWin) {
      const miss = grabs.map((g, i) => g ? -1 : i).filter(i => i >= 0);
      for (const i of miss) {
        grabs[i] = await grabDisplay(displays[i]).catch(() => null);
        log.push(`${displays[i].id}: ảnh Chromium thiếu pixel → chụp lại bằng ffmpeg: ${grabs[i] ? 'ok' : 'lỗi'}`);
      }
    }
    if (grabs.some(g => !g)) {   // đường cùng: dùng ảnh Chromium dù nhỏ còn hơn không có
      let src = [];
      try { src = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 7680, height: 4320 } }); } catch {}
      grabs = grabs.map((g, i) => g || ((src.find(x => String(x.display_id) === String(displays[i].id)) || src[i] || {}).thumbnail || { toDataURL: () => null }).toDataURL());
    }
  }
  if (opts.shot) { log.push(`chụp nền xong sau ${Date.now() - t0} ms · cách: ${how}`); shotLog(log); }
  const cursorId = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).id;
  return new Promise(resolve => {
    if (opts.shot) { shotActive = true; armCtrlWatch(true); }
    const done = res => {
      if (shotActive) { shotActive = false; armCtrlWatch(false); }
      overlays.forEach(parkOverlay); overlays = [];
      selecting = null;
      ['sel:done', 'sel:cancel', 'sel:clear-others', 'shot:done', 'sel:ready', 'sel:arm'].forEach(c => ipcMain.removeAllListeners(c));
      if (!res && mainWasVisible && !opts.shot) showMain();
      if (res) res.mainWasVisible = mainWasVisible;
      resolve(res);
    };
    ipcMain.on('sel:done', (e, r) => {
      const d = displays.find(x => x.id === r.displayId) || screen.getPrimaryDisplay();
      const dip = { x: d.bounds.x + r.rect.x, y: d.bounds.y + r.rect.y, width: r.rect.width, height: r.rect.height };
      settings.cursor = r.cursor; settings.audio = r.audio; saveSettings();
      send('settings', settings);
      done({ dip, phys: toPhysical(dip), full: !!r.full });
    });
    ipcMain.on('sel:cancel', () => done(null));
    ipcMain.on('shot:done', (e, r) => {
      try {
        const o = overlays.find(x => !x.isDestroyed() && x.webContents === e.sender);
        const g = r.diag || {}, b = o ? o.getBounds() : {};
        shotLog([`→ xuất ảnh màn ${r.displayId}: cửa sổ ${b.width}x${b.height} (trang ${g.win}) dpr ${g.dpr} zoom ${o ? o.webContents.getZoomFactor() : '?'} · ảnh nền ${g.img} · vùng ${g.sel} → cắt ${g.crop} · ra ${r.w}x${r.h}`]);
      } catch {}
      // nhớ vùng chụp (nếu bật trong Cài đặt) để lần sau hiện sẵn
      const d = displays.find(x => x.id === r.displayId);
      if (settings.rememberShot && d && r.rect) {
        settings.lastShot = { dip: { x: d.bounds.x + r.rect.x, y: d.bounds.y + r.rect.y, width: r.rect.w, height: r.rect.h } };
        saveSettings();
      }
      done({ shot: r });
    });
    ipcMain.on('sel:arm', (e, r) => {
      const d = displays.find(x => x.id === r.displayId) || screen.getPrimaryDisplay();
      done({ arm: true, display: d, rect: r.rect, cursor: r.cursor, audio: r.audio });
    });
    ipcMain.on('sel:clear-others', e => overlays.forEach(o => { if (!o.isDestroyed() && o.webContents !== e.sender) o.webContents.send('sel:clear'); }));
    // Ảnh nền đã vẽ xong → đưa cửa sổ vào màn hình
    ipcMain.on('sel:ready', e => {
      const o = overlays.find(x => !x.isDestroyed() && x.webContents === e.sender);
      if (!o) return;
      o.setBounds(o._display.bounds);
      o.setIgnoreMouseEvents(false);
      o.setAlwaysOnTop(true, 'screen-saver');
      o.setOpacity(1);
      o.moveTop();
      if (o._display.id === cursorId) { o.show(); o.focus(); }
    });
    overlays = displays.map((d, i) => {
      const o = overlayFor(d);
      o._display = d;
      o._ready.then(() => {
        if (o.isDestroyed() || !selecting) return;
        if (!o.isVisible()) o.showInactive();
        o.webContents.send('sel:init', {
          displayId: d.id, scale: d.scaleFactor, w: d.bounds.width, h: d.bounds.height,
          img: grabs[i] || null, shot: !!opts.shot,
          cursor: settings.cursor, audio: settings.audio, gif: settings.format === 'gif',
          primary: d.id === screen.getPrimaryDisplay().id,
          cursorHere: d.id === cursorId,
          last: opts.shot ? (settings.rememberShot ? lastRectOn(d, settings.lastShot) : null) : (settings.rememberRegion && !opts.noLast ? lastRectOn(d) : null),
        });
      });
      return o;
    });
  });
}

// ---------- Cửa sổ phụ khi quay ----------
let frameWin = null, barWin = null, fxWin = null, kcWin = null;
function makeFloat(bounds, file, opts = {}) {
  const w = new BrowserWindow({
    ...bounds, frame: false, transparent: true, resizable: false, skipTaskbar: true, alwaysOnTop: true,
    focusable: !!opts.focusable, hasShadow: false, show: false, fullscreenable: false, minimizable: false, maximizable: false,
    webPreferences: { preload, backgroundThrottling: false },
  });
  w.setAlwaysOnTop(true, 'screen-saver');
  if (opts.protect !== false) w.setContentProtection(true); // không lọt vào video
  if (opts.clickThrough) w.setIgnoreMouseEvents(true);
  w.loadFile(page(file), opts.query ? { query: opts.query } : undefined);
  w.once('ready-to-show', () => w.showInactive());
  return w;
}
function closeFloats() {
  [frameWin, barWin, fxWin, kcWin].forEach(w => { if (w && !w.isDestroyed()) w.destroy(); });
  frameWin = barWin = fxWin = kcWin = null;
}

function placeBar(dip) {
  const W = 430, H = 46;
  const d = dip ? screen.getDisplayMatching(dip) : screen.getPrimaryDisplay();
  const wa = d.workArea;
  let x, y;
  if (!dip) { x = wa.x + (wa.width - W) / 2; y = wa.y + 8; }
  else {
    x = Math.min(Math.max(dip.x, wa.x + 4), wa.x + wa.width - W - 4);
    y = dip.y - H - 8;
    if (y < wa.y) y = dip.y + dip.height + 8;
    if (y + H > wa.y + wa.height) y = Math.max(wa.y + 8, dip.y + 8); // vùng chiếm cả màn: đặt bên trong (đã chặn ghi hình)
  }
  return { x: Math.round(x), y: Math.round(y), width: W, height: H };
}

// ---------- Quay ----------
let rec = null;        // { r: Recorder, dip, fmt, audio, aSegs:[{t,file}], id, timer }

// Lệnh thu tiếng gửi sang cửa sổ chính (open → start/stop từng đoạn → close)
function audioCall(cmd) {
  return new Promise(resolve => {
    const id = Math.random().toString(36).slice(2);
    const t = setTimeout(() => { ipcMain.removeAllListeners('audio:reply:' + id); resolve({ ok: false }); }, 6000);
    ipcMain.once('audio:reply:' + id, (e, res) => { clearTimeout(t); resolve(res); });
    send('audio:cmd', { cmd, id });
  });
}
async function audioSegStart() {
  const a = await audioCall('start');
  rec.aSegs.push({ t: a.ok ? a.t : 0, file: null });
}
async function audioSegStop(cur) {
  const a = await audioCall('stop');
  const last = cur.aSegs[cur.aSegs.length - 1];
  if (last && a.ok && a.file) last.file = a.file;
}

async function upscale2x(src, out) {
  const info = (await probe(src)) || {};
  const dur = info.duration || 1, text = 'Đang chuyển sang x2 độ phân giải…';
  send('busy', { text, p: 0 });
  await run(['-i', src, '-map', '0:v:0', '-map', '0:a?', '-vf', 'scale=iw*2:ih*2:flags=neighbor,setsar=1,format=yuv420p',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '16', '-pix_fmt', 'yuv420p', ...BT709, '-c:a', 'copy', '-movflags', '+faststart', out],
    { onTime: t => send('busy', { text, p: Math.min(1, t / dur) }) });
}

async function beginRecording(sel) {
  if (rec) return;
  const fmt = settings.format;
  const target = sel.title ? { title: sel.title } : sel.phys;
  const id = new Date().toISOString().replace(/[:.]/g, '-');
  const r = new Recorder({ target, fps: Math.min(60, settings.fps), cursor: settings.cursor, quality: settings.quality, gif: fmt === 'gif', tmpDir: path.join(dirs.tmp, id) });
  rec = { r, dip: sel.dip, fmt, quality: settings.quality, audio: fmt === 'mp4' && settings.audio, aSegs: [], id };

  // Không bao giờ để cửa sổ app lọt vào video: đang hiện thì ẩn đi (ẩn ngay, không có hiệu ứng thu nhỏ), quay xong mới hiện lại
  if (win && win.isVisible()) { win.hide(); await new Promise(r => setTimeout(r, 250)); }

  // Khung đỏ ngoài vùng quay
  if (sel.dip && !sel.full) {
    const m = 4;
    frameWin = makeFloat({ x: sel.dip.x - m, y: sel.dip.y - m, width: sel.dip.width + m * 2, height: sel.dip.height + m * 2 }, 'frame.html', { clickThrough: true });
  }
  if (settings.clickFx && sel.dip) startClickFx(sel.dip);
  if (settings.showKeys && sel.dip) startKeyCast(sel.dip);

  if (settings.countdown) {
    const d = sel.dip || screen.getPrimaryDisplay().bounds;
    const cw = makeFloat({ x: Math.round(d.x + d.width / 2 - 90), y: Math.round(d.y + d.height / 2 - 90), width: 180, height: 180 }, 'countdown.html', { clickThrough: true });
    await new Promise(res => setTimeout(res, 3200));
    if (!cw.isDestroyed()) cw.destroy();
    if (!rec) return;
  }

  barWin = makeFloat(placeBar(sel.full ? null : sel.dip), 'recbar.html', { focusable: true });

  try {
    if (rec.audio) {
      const o = await audioCall('open');
      if (o.ok) await audioSegStart();
      else { rec.audio = false; notify('Không thu được âm thanh máy, video sẽ không có tiếng'); }
    }
    await r.start();
  } catch (e) {
    await abortRec();
    showMain();
    notify('Không bắt đầu quay được: ' + shortErr(e), 'error');
    return;
  }
  r.on('crash', () => { notify('Bản quay bị ngắt giữa chừng, đã lưu phần trước đó', 'error'); stopRecording(); });
  rec.timer = setInterval(pushRecState, 250);
  pushRecState();

}

function recState() {
  if (!rec) return { state: 'idle' };
  return {
    state: rec.r.state, ms: rec.r.elapsed(), bytes: rec.r.bytes(),
    fmt: rec.fmt.toUpperCase(), fps: settings.fps, audio: rec.audio,
  };
}
function pushRecState() {
  const s = recState();
  if (barWin && !barWin.isDestroyed()) barWin.webContents.send('rec:state', s);
  if (frameWin && !frameWin.isDestroyed()) frameWin.webContents.send('rec:state', s);
  send('rec:state', s);
}

async function togglePause() {
  if (!rec || rec.busy) return;
  const cur = rec;
  cur.busy = true;
  try {
    if (cur.r.state === 'recording') {
      await Promise.all([cur.audio ? audioSegStop(cur) : null, cur.r.pause()]);
    } else if (cur.r.state === 'paused') {
      if (cur.audio) await audioSegStart();
      await cur.r.resume();
    }
  } catch (e) { notify('Lỗi khi tiếp tục quay: ' + shortErr(e), 'error'); }
  cur.busy = false;
  pushRecState();
}

async function abortRec() {
  if (!rec) return;
  const cur = rec; rec = null;
  clearInterval(cur.timer);
  stopClickFx(); stopKeyCast(); closeFloats();
  if (cur.audio) audioCall('cancel');
  await cur.r.cancel();
  cur.aSegs.forEach(a => { if (a.file) try { fs.rmSync(a.file, { force: true }); } catch {} });
  send('rec:state', { state: 'idle' });
}

function stamp() {
  const d = new Date(), p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
}
function uniquePath(dir, base, ext) {
  try { fs.mkdirSync(dir, { recursive: true }); } catch {}
  let f = path.join(dir, base + ext), i = 2;
  while (fs.existsSync(f)) f = path.join(dir, `${base}_${i++}${ext}`);
  return f;
}

async function stopRecording() {
  if (!rec || rec.r.state === 'stopping') return;
  const cur = rec;
  clearInterval(cur.timer);
  stopClickFx(); stopKeyCast(); closeFloats();
  const tmpDir = path.join(dirs.tmp, cur.id);
  try {
    const wasRec = cur.r.state === 'recording';
    // Dừng ghi hình HẲN rồi mới hiện cửa sổ app — nếu hiện trước, vài khung cuối sẽ dính giao diện app
    const vStop = cur.r.stop();
    if (cur.audio && wasRec) await audioSegStop(cur);
    if (cur.audio) audioCall('close');
    const segs = await vStop;
    showMain();
    send('busy', { text: 'Đang lưu bản quay…' });
    rec = null;
    send('rec:state', { state: 'idle' });
    fs.mkdirSync(settings.outDir, { recursive: true });
    const base = 'MonCam_' + stamp();
    let out, source;
    if (cur.fmt === 'gif') {
      source = uniquePath(dirs.sources, base, '.mp4');
      await joinFiles(segs.map(s => s.file), source, tmpDir);
      out = uniquePath(settings.outDir, base, '.gif');
      const info = await probe(source);
      send('busy', { text: 'Đang tạo GIF…', p: 0 });
      await makeGif(source, out, [{ s: 0, e: info.duration, t: 0 }], settings.gifFps, settings.gifScale, p => send('busy', { text: 'Đang tạo GIF…', p }));
    } else {
      out = uniquePath(settings.outDir, base, '.mp4');
      let parts = segs.map(s => s.file);
      if (cur.audio && cur.aSegs.some(a => a.file)) {
        parts = [];
        for (let i = 0; i < segs.length; i++) {
          const o = path.join(tmpDir, `av_${String(i).padStart(3, '0')}.mp4`);
          await muxSegment(segs[i], cur.aSegs[i], o);
          parts.push(o);
        }
      }
      if (cur.quality === 'x2') {
        // Rất cao: bản quay 4:4:4 → phóng x2 (mỗi điểm ảnh thành 4 điểm, không làm mờ) rồi lưu 4:2:0.
        // Màu 4:2:0 ở cỡ x2 = đúng 1 màu / 1 điểm ảnh gốc → nét như Siêu nét mà trình phát nào cũng mở được
        const raw = path.join(tmpDir, 'raw444.mp4');
        await joinFiles(parts, raw, tmpDir);
        try { await upscale2x(raw, out); }
        catch (e) { try { fs.rmSync(out, { force: true }); } catch {} fs.copyFileSync(raw, out); await addCover(out); notify('Không phóng x2 được, đã lưu bản Siêu nét: ' + shortErr(e), 'error'); }
      } else {
        await joinFiles(parts, out, tmpDir);
        await addCover(out);
      }
    }
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
    cur.aSegs.forEach(a => { if (a.file) try { fs.rmSync(a.file, { force: true }); } catch {} });
    send('busy', null);
    send('rec:done', { file: out, source: source || out, open: settings.openEditorAfter });
  } catch (e) {
    rec = null;
    send('busy', null);
    send('rec:state', { state: 'idle' });
    notify('Lưu bản quay bị lỗi: ' + shortErr(e), 'error');
  }
}

function notify(text, kind) { send('toast', { text, kind }); }
function shortErr(e) { return String(e && e.message || e).split('\n').filter(Boolean).slice(-1)[0].slice(0, 160); }

// ---------- Hiệu ứng click + hiện phím bấm (tuỳ chọn) ----------
// Bắt chuột / phím toàn hệ thống bằng uiohook, chỉ bật trong lúc quay có bật tính năng
let hook = null, fxDip = null, kcDip = null, hookOn = false, keepHook = false, listening = false;
function useHook() {
  if (!hook) hook = require('uiohook-napi');
  if (!listening) {
    listening = true;
    const { label } = require('./lib/keycast');
    hook.uIOhook.on('mousedown', ev => {
      if (fxDip && fxWin && !fxWin.isDestroyed()) {
        const p = isWin ? screen.screenToDipPoint({ x: ev.x, y: ev.y }) : { x: ev.x, y: ev.y };
        fxWin.webContents.send('fx:click', { x: p.x - fxDip.x, y: p.y - fxDip.y, right: ev.button === 2 });
      }
      if (kcDip && kcWin && !kcWin.isDestroyed() && rec && rec.r.state === 'recording') {
        const b = ev.button === 2 ? 'Chuột phải' : ev.button === 3 ? 'Chuột giữa' : 'Chuột trái';
        const mods = [ev.ctrlKey && 'Ctrl', ev.altKey && 'Alt', ev.shiftKey && 'Shift'].filter(Boolean);
        kcWin.webContents.send('kc:key', { type: 'mouse', text: [...mods, b].join(' + ') });
      }
    });
    hook.uIOhook.on('keydown', ev => {
      if (!kcDip || !kcWin || kcWin.isDestroyed() || !rec || rec.r.state !== 'recording') return;
      const k = label(ev, hook.UiohookKey);
      if (k) kcWin.webContents.send('kc:key', k);
    });
  }
  if (!hookOn) { hook.uIOhook.start(); hookOn = true; }
}
function releaseHook() {
  if (hook && hookOn && !keepHook && !fxDip && !kcDip) { try { hook.uIOhook.stop(); } catch {} hookOn = false; }
}
function startClickFx(dip) {
  try { useHook(); } catch { notify('Máy này chưa hỗ trợ hiệu ứng click'); return; }
  fxDip = dip;
  fxWin = makeFloat({ x: dip.x, y: dip.y, width: dip.width, height: dip.height }, 'clickfx.html', { clickThrough: true, protect: false });
}
function stopClickFx() { fxDip = null; releaseHook(); }

// Ô hiện phím nằm ở 1 góc BÊN TRONG vùng quay (để lọt vào video), xuyên chuột
function startKeyCast(dip) {
  try { useHook(); } catch { notify('Máy này chưa hỗ trợ hiện phím bấm'); return; }
  const m = 16, W = Math.min(460, dip.width - m * 2), H = Math.min(150, dip.height - m * 2);
  if (W < 120 || H < 40) return;   // vùng quá nhỏ
  const c = settings.keysCorner || 'bl';
  const x = c[1] === 'l' ? dip.x + m : dip.x + dip.width - m - W;
  const y = c[0] === 't' ? dip.y + m : dip.y + dip.height - m - H;
  kcDip = dip;
  kcWin = makeFloat({ x, y, width: W, height: H }, 'keycast.html', { clickThrough: true, protect: false, query: { c } });
}
function stopKeyCast() { kcDip = null; releaseHook(); }

// ---------- Khung chờ quay ----------
// Cửa sổ trong suốt phủ màn hình: tối 50% quanh vùng chọn + khung đỏ + thanh nút.
// Chuột bấm xuyên qua (setIgnoreMouseEvents + forward), chỉ thanh nút / nút kéo mép mới nhận chuột.
let armWin = null;
// Nhấn đúp Ctrl khi khung chờ quay đang mở → bật/tắt chế độ vẽ vùng mới (khung bấm xuyên qua nên không tự nhận phím).
// Chỉ tính 2 lần nhấn Ctrl "trơn" (không kèm phím / click khác, nhả nhanh) cách nhau < 0.4 s → giữ Ctrl bình thường không bị chiếm
let armCtrlListening = false, armHookStarted = false, armDraw = false, shotActive = false;
function armCtrlWatch(on) {
  try {
    if (!hook) hook = require('uiohook-napi');
    if (!armCtrlListening) {
      armCtrlListening = true;
      const K = hook.UiohookKey, isCtrl = k => k === K.Ctrl || k === K.CtrlRight;
      // cool: sau 1 lần nhận nhấn đúp thì bỏ qua Ctrl trong 0.7 s (app từ điển / dịch nhanh hay tự gửi thêm Ctrl+C
      // ngay sau nhấn đúp → nếu không chặn sẽ bị tính thành nhấn đúp lần nữa và tắt ngay chế độ vừa bật)
      let down = false, start = 0, clean = true, lastTap = 0, cool = 0, skipUp = false;
      hook.uIOhook.on('keydown', ev => {
        const armOn = armWin && !armWin.isDestroyed();
        if (!armOn && !shotActive) return;
        const now = Date.now();
        if (!isCtrl(ev.keycode)) { clean = false; lastTap = 0; return; }
        if (down) return;                       // giữ phím: bỏ qua lặp phím
        down = true; start = now; clean = true;
        if (now < cool) { clean = false; return; }
        if (lastTap && now - lastTap < 400) {
          lastTap = 0; cool = now + 700; skipUp = true;
          if (armOn) armWin.webContents.send('arm:draw', !armDraw);
          else overlays.forEach(o => { if (!o.isDestroyed()) o.webContents.send('sel:dbl'); });   // chụp ảnh
        }
      });
      hook.uIOhook.on('keyup', ev => {
        if (!isCtrl(ev.keycode)) return;
        down = false;
        if (skipUp) { skipUp = false; lastTap = 0; return; }   // nhả phím của lần nhấn thứ 2 không tính là 1 lần nhấn mới
        lastTap = clean && Date.now() - start < 350 && Date.now() >= cool ? Date.now() : 0;
      });
      hook.uIOhook.on('mousedown', () => { clean = false; lastTap = 0; });
    }
    if (on && !hookOn) { hook.uIOhook.start(); hookOn = true; armHookStarted = true; }
    if (!on && armHookStarted) { armHookStarted = false; releaseHook(); }
  } catch {}
}
function armRegion(d, rect, cursor, audio) {
  return new Promise(resolve => {
    if (armWin && !armWin.isDestroyed()) armWin.destroy();
    const w = new BrowserWindow({
      ...d.bounds, frame: false, transparent: true, resizable: false, movable: false, skipTaskbar: true,
      alwaysOnTop: true, hasShadow: false, fullscreenable: false, minimizable: false, maximizable: false, show: false,
      enableLargerThanScreen: true, type: isWin ? 'toolbar' : undefined,
      webPreferences: { preload },
    });
    armWin = w;
    w.setAlwaysOnTop(true, 'screen-saver');
    w.setBounds(d.bounds);
    w.setIgnoreMouseEvents(true, { forward: true });
    armDraw = false;
    armCtrlWatch(true);
    w.loadFile(page('armed.html'));
    w.webContents.once('did-finish-load', () => {
      w.webContents.send('arm:init', { rect: { x: rect.x, y: rect.y, w: rect.w, h: rect.h }, scale: d.scaleFactor, cursor, audio, gif: settings.format === 'gif' });
      w.showInactive();
    });
    let settled = false;
    const finish = res => {
      if (settled) return;          // đóng cửa sổ cũng bắn 'closed' → chỉ nhận kết quả đầu tiên
      settled = true;
      ['arm:hit', 'arm:go', 'arm:cancel', 'arm:redo', 'arm:mode'].forEach(c => ipcMain.removeAllListeners(c));
      try { globalShortcut.unregister('Escape'); } catch {}
      if (armWin === w) armWin = null;
      armCtrlWatch(false); armDraw = false;
      resolve(res);
      if (!w.isDestroyed()) w.destroy();
    };
    ipcMain.on('arm:hit', (e, on) => { if (!w.isDestroyed()) w.setIgnoreMouseEvents(!on, { forward: true }); });
    ipcMain.on('arm:go', (e, r) => finish(r));
    ipcMain.on('arm:cancel', () => finish(null));
    ipcMain.on('arm:redo', () => finish({ redo: true }));
    ipcMain.on('arm:mode', (e, on) => { armDraw = !!on; });
    // khung bấm xuyên qua nên không nhận phím → giữ phím Esc chỉ trong lúc khung đang mở. Đang vẽ vùng mới: Esc chỉ thoát chế độ vẽ
    try { globalShortcut.register('Escape', () => { if (armDraw && !w.isDestroyed()) w.webContents.send('arm:draw', false); else finish(null); }); } catch {}
    w.on('closed', () => finish(null));
  });
}

// ---------- Bắt đầu theo chế độ ----------
// Vùng hiện sẵn khi bấm Ctrl+PrtSc: vùng quay lần trước (nếu bật nhớ), không thì 1 vùng 16:9 giữa màn đang có chuột
function initialArm() {
  const all = screen.getAllDisplays();
  const l = settings.rememberRegion && settings.lastRegion && settings.lastRegion.dip;
  if (l) {
    const cx = l.x + l.width / 2, cy = l.y + l.height / 2;
    const d = all.find(d => cx >= d.bounds.x && cy >= d.bounds.y && cx < d.bounds.x + d.bounds.width && cy < d.bounds.y + d.bounds.height);
    const r = d && lastRectOn(d);
    if (r) return { arm: true, display: d, rect: r };
  }
  const d = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()), b = d.bounds;
  let w = Math.round(b.width * .5), h = Math.round(w * 9 / 16);
  if (h > b.height * .6) { h = Math.round(b.height * .6); w = Math.round(h * 16 / 9); }
  return { arm: true, display: d, rect: { x: Math.round((b.width - w) / 2), y: Math.round((b.height - h) / 2), w, h } };
}

async function startMode(mode, extra) {
  if (rec || selecting) return;
  if (mode === 'region') {
    // Mở thẳng khung chờ quay (màn thật, thao tác được bên dưới) với vùng lần trước, chưa có thì 1 vùng giữa màn.
    // "Chọn lại" mới mở màn kéo vùng mới.
    selecting = true;
    const wasVisible = !!(win && win.isVisible() && !win.isMinimized());
    if (wasVisible) { win.hide(); await new Promise(r => setTimeout(r, 200)); }
    selecting = null;
    let sel = initialArm();
    while (sel.arm) {   // khung chờ quay: người dùng vẫn thao tác được bên dưới, bấm Quay để bắt đầu
      const a = await armRegion(sel.display, sel.rect, settings.cursor, settings.audio);
      if (!a) { if (wasVisible) showMain(); return; }
      if (a.redo) {      // Chọn lại: mở màn kéo vùng mới
        sel = await startSelection({ noLast: true });
        if (!sel) { if (wasVisible) showMain(); return; }
        continue;
      }
      const d = sel.display;
      const dip = { x: d.bounds.x + a.rect.x, y: d.bounds.y + a.rect.y, width: a.rect.width, height: a.rect.height };
      sel = { dip, phys: toPhysical(dip) };
      break;
    }
    if (!sel.full) { settings.lastRegion = sel; saveSettings(); }
    return beginRecording(sel);
  }
  if (mode === 'last' && settings.lastRegion) {
    const s = settings.lastRegion;
    return beginRecording({ dip: s.dip, phys: toPhysical(s.dip) });
  }
  if (mode === 'last') return startMode('region');
  if (mode === 'fullscreen') {
    const d = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    return beginRecording({ dip: d.bounds, phys: toPhysical(d.bounds), full: true });
  }
}

// ---------- Chụp ảnh ----------
// Chọn vùng + vẽ ghi chú ngay trên màn chọn vùng, xong thì copy vào bộ nhớ tạm (không lưu file)
async function startShot() {
  if (rec || selecting) return;
  const res = await startSelection({ shot: true });
  if (!res || !res.shot) return;
  const img = nativeImage.createFromDataURL(res.shot.url);
  if (img.isEmpty()) { notify('Chụp ảnh bị lỗi', 'error'); return; }
  clipboard.writeImage(img);
  let file = null;
  if (res.shot.save) {
    try {
      fs.mkdirSync(settings.shotDir, { recursive: true });
      file = uniquePath(settings.shotDir, 'MonCam_' + stamp(), '.png');
      fs.writeFileSync(file, img.toPNG());
    } catch (e) { file = null; notify('Không lưu được ảnh: ' + shortErr(e), 'error'); }
  }
  showShotToast(res.shot, file);
}
let shotToast = null;
function showShotToast(shot, file) {
  if (shotToast && !shotToast.isDestroyed()) shotToast.destroy();
  const wa = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  const W = 320, H = 86;
  const t = makeFloat({ x: wa.x + wa.width - W - 16, y: wa.y + wa.height - H - 16, width: W, height: H }, 'shottoast.html', { clickThrough: !file });
  shotToast = t;
  t.webContents.once('did-finish-load', () => t.webContents.send('toast:data', { url: shot.url, w: shot.w, h: shot.h, file }));
  setTimeout(() => { if (!t.isDestroyed()) t.destroy(); }, file ? 4600 : 2600);
}

// ---------- Khay hệ thống ----------
// Bấm X chỉ ẩn xuống khay: phím PrtSc vẫn dùng được khi không mở app
let tray = null, quitting = false;
function createTray() {
  const icon = nativeImage.createFromPath(path.join(__dirname, 'src', 'tray.png'));
  tray = new Tray(icon.isEmpty() ? nativeImage.createFromPath(path.join(__dirname, 'src', 'icon.png')).resize({ width: 16, height: 16 }) : icon);
  tray.setToolTip('M Cam · PrtSc chụp ảnh · Ctrl+PrtSc quay');
  const menu = Menu.buildFromTemplate([
    { label: 'Mở M Cam', click: showMain },
    { type: 'separator' },
    { label: 'Chụp ảnh', accelerator: 'PrintScreen', registerAccelerator: false, click: () => startShot() },
    { label: 'Chọn vùng & quay', accelerator: 'CmdOrCtrl+PrintScreen', registerAccelerator: false, click: () => startMode('region') },
    { label: 'Dừng quay', click: () => { if (rec) stopRecording(); } },
    { type: 'separator' },
    { label: 'Mở thư mục video', click: () => { fs.mkdirSync(settings.outDir, { recursive: true }); shell.openPath(settings.outDir); } },
    { label: 'Mở thư mục ảnh chụp', click: () => { fs.mkdirSync(settings.shotDir, { recursive: true }); shell.openPath(settings.shotDir); } },
    { type: 'separator' },
    { label: 'Thoát M Cam', click: () => { quitting = true; app.quit(); } },
  ]);
  tray.setContextMenu(menu);
  tray.on('click', showMain);
}
function applyLoginItem() {
  if (!isWin || !app.isPackaged) return;
  app.setAppUserModelId('electron.app.Mon Cam'); // KEEP-OLD: cùng mã với bản trước khi đổi tên, để mục "chạy cùng Windows" cũ không bị nhân đôi
  try { app.setLoginItemSettings({ openAtLogin: !!settings.launchAtLogin, args: ['--hidden'] }); } catch {}
}

// ---------- Phím tắt ----------
let shotKeyOk = true, recKeyOk = true;
function recKey() { if (rec) stopRecording(); else if (!selecting && !armWin) startMode('region'); }
function listenRecKeyHook() {
  try {
    if (!hook) hook = require('uiohook-napi');
    const { uIOhook, UiohookKey } = hook;
    let held = false;
    uIOhook.on('keydown', ev => { if (ev.keycode === UiohookKey.PrintScreen && ev.ctrlKey && !held) { held = true; recKey(); } });
    uIOhook.on('keyup', ev => { if (ev.keycode === UiohookKey.PrintScreen) held = false; });
    if (!hookOn) { uIOhook.start(); hookOn = true; }
    keepHook = true;
  } catch {}
}
function registerKeys() {
  globalShortcut.unregisterAll();
  shotKeyOk = globalShortcut.register('PrintScreen', startShot);
  // Ctrl+PrtSc: chọn vùng & quay; đang quay thì dừng & lưu. Không đăng ký được (bị Windows giữ) thì nghe qua hook
  recKeyOk = globalShortcut.register('CommandOrControl+PrintScreen', recKey);
  if (!recKeyOk) listenRecKeyHook();
  globalShortcut.register('CommandOrControl+Shift+S', startShot);   // phím dự phòng khi PrtSc bị Windows giữ
}

// ---------- Danh sách file ----------
function thumbFor(file) {
  const st = fs.statSync(file);
  const key = Buffer.from(file).toString('base64url').slice(-60) + '_' + Math.round(st.mtimeMs) + '.jpg';
  return path.join(dirs.thumbs, key);
}
async function ensureThumb(file) {
  const t = thumbFor(file);
  if (!fs.existsSync(t)) {
    const info = await probe(file);
    const at = Math.min(1, (info && info.duration || 0) / 2);
    await run(['-ss', String(at), '-i', file, '-map', '0:v:0', '-frames:v', '1', '-vf', 'scale=320:-2', t]).catch(() => {});
  }
  return fs.existsSync(t) ? pathToFileURL(t).href : null;
}
function gifSourceOf(file) {
  const s = path.join(dirs.sources, path.basename(file, '.gif') + '.mp4');
  return fs.existsSync(s) ? s : null;
}

// ---------- IPC ----------
function setupIpc() {
  ipcMain.on('shot:dbg', (e, t) => shotLog([String(t).slice(0, 200)]));
  ipcMain.handle('settings:get', () => settings);
  ipcMain.handle('settings:set', (e, patch) => { settings = { ...settings, ...patch }; saveSettings(); if ('launchAtLogin' in patch) applyLoginItem(); return settings; });
  ipcMain.handle('app:info', () => ({ version: app.getVersion(), packaged: app.isPackaged }));

  ipcMain.handle('rec:start', (e, mode, extra) => { startMode(mode, extra); });
  ipcMain.handle('win:layout', (e, mode) => setLayout(mode));
  ipcMain.handle('shot:start', () => { startShot(); });
  ipcMain.handle('shot:keyOk', () => shotKeyOk);
  ipcMain.on('toast:open', (e, f) => { if (f) shell.showItemInFolder(f); });
  ipcMain.handle('files:pickShotDir', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'], defaultPath: settings.shotDir });
    if (r.canceled || !r.filePaths[0]) return null;
    settings.shotDir = r.filePaths[0]; saveSettings(); return settings.shotDir;
  });
  ipcMain.handle('rec:pause', togglePause);
  ipcMain.handle('rec:stop', stopRecording);
  ipcMain.handle('rec:cancel', async () => { await abortRec(); showMain(); notify('Đã huỷ bản quay'); });
  ipcMain.handle('rec:state', recState);



  ipcMain.handle('files:list', async () => {
    let names = [];
    try { names = fs.readdirSync(settings.outDir).filter(n => /\.(mp4|gif)$/i.test(n)); } catch {}
    const items = names.map(n => { const f = path.join(settings.outDir, n); const st = fs.statSync(f); return { file: f, name: n, mtime: st.mtimeMs, size: st.size }; })
      .sort((a, b) => b.mtime - a.mtime).slice(0, 12);
    return items;
  });
  ipcMain.handle('files:thumb', (e, f) => ensureThumb(f).catch(() => null));
  ipcMain.handle('files:free', async () => {
    try { const s = await fs.promises.statfs(settings.outDir); return s.bavail * s.bsize; } catch { return null; }
  });
  ipcMain.handle('files:openDir', (e, f) => { if (f) shell.showItemInFolder(f); else { fs.mkdirSync(settings.outDir, { recursive: true }); shell.openPath(settings.outDir); } });
  ipcMain.handle('files:pickDir', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'], defaultPath: settings.outDir });
    if (r.canceled || !r.filePaths[0]) return null;
    settings.outDir = r.filePaths[0]; saveSettings(); return settings.outDir;
  });
  ipcMain.handle('files:delete', async (e, f) => {
    try { await shell.trashItem(f); } catch { try { fs.rmSync(f); } catch {} }
    const s = /\.gif$/i.test(f) && gifSourceOf(f); if (s) { try { fs.rmSync(s); } catch {} }
    return true;
  });

  // Mở 1 clip để xem lại: GIF thì mở file mp4 gốc của nó (nếu còn)
  ipcMain.handle('media:open', async (e, f) => {
    const src = /\.gif$/i.test(f) ? (gifSourceOf(f) || f) : f;
    const info = await probe(src);
    let size = 0; try { size = fs.statSync(f).size; } catch {}
    return { file: f, src, url: pathToFileURL(src).href + '?t=' + Date.now(), isGif: /\.gif$/i.test(src), name: path.basename(f), size, ...info };
  });
  ipcMain.handle('media:strip', async (e, src, n) => {
    const info = await probe(src);
    const out = path.join(dirs.thumbs, 'strip_' + Date.now() + '.jpg');
    const fps = Math.max(0.01, n / Math.max(0.1, info.duration));
    await run(['-i', src, '-map', '0:v:0', '-an', '-vf', `fps=${fps.toFixed(4)},scale=-2:72,tile=${n}x1`, '-frames:v', '1', out]).catch(() => {});
    return fs.existsSync(out) ? pathToFileURL(out).href : null;
  });
  // Ghi chú từ màn chỉnh (data URL PNG) → file tạm cho ffmpeg
  const notesFile = url => {
    if (!url || !/^data:image\/png;base64,/.test(url)) return null;
    const f = path.join(dirs.tmp, 'notes_' + Date.now() + '.png');
    fs.writeFileSync(f, Buffer.from(url.split(',')[1], 'base64'));
    return f;
  };
  ipcMain.handle('media:trim', async (e, { src, start, end, segs, notes, crop, overwrite, original }) => {
    const list = cleanSegs(segs, start, end);
    if (!list.length) return { ok: false, error: 'Không có đoạn nào để lưu' };
    const keep = original && /\.mp4$/i.test(original) ? original : src;
    const out = overwrite && /\.mp4$/i.test(keep) ? keep + '.part.mp4'
      : uniquePath(settings.outDir, path.basename(keep).replace(/\.(mp4|gif)$/i, '') + '_cut', '.mp4');
    send('busy', { text: 'Đang ghép & lưu…', p: 0 });
    const ov = notesFile(notes);
    try {
      await renderSegments(src, list, out, { overlay: ov, crop, onP: p => send('busy', { text: 'Đang ghép & lưu…', p }) });
      await addCover(out);
      let final = out;
      if (overwrite && out.endsWith('.part.mp4')) { fs.renameSync(out, keep); final = keep; }
      return { ok: true, file: final };
    } catch (err) { try { fs.rmSync(out, { force: true }); } catch {} return { ok: false, error: shortErr(err) }; }
    finally { send('busy', null); if (ov) fs.rm(ov, () => {}); }
  });
  // Siêu nét (4:4:4) → bản thường 4:2:0: Movies & TV, điện thoại, Zalo… đều mở được. Giữ luôn phần đã cắt / ghi chú / crop
  ipcMain.handle('media:compat', async (e, { src, start, end, segs, notes, crop, original }) => {
    const list = cleanSegs(segs, start, end);
    if (!list.length) return { ok: false, error: 'Không có đoạn nào để lưu' };
    const base = path.basename(original && /\.mp4$/i.test(original) ? original : src).replace(/\.(mp4|gif)$/i, '');
    const out = uniquePath(settings.outDir, base + '_thuong', '.mp4');
    send('busy', { text: 'Đang chuyển sang bản thường…', p: 0 });
    const ov = notesFile(notes);
    try {
      await renderSegments(src, list, out, { crf: 16, pf: 'yuv420p', overlay: ov, crop, onP: p => send('busy', { text: 'Đang chuyển sang bản thường…', p }) });
      return { ok: true, file: out };
    } catch (err) { try { fs.rmSync(out, { force: true }); } catch {} return { ok: false, error: shortErr(err) }; }
    finally { send('busy', null); if (ov) fs.rm(ov, () => {}); }
  });
  ipcMain.handle('media:gif', async (e, { src, start, end, segs, notes, crop, fps, scale, original }) => {
    settings.gifFps = fps; settings.gifScale = scale; saveSettings();
    const list = cleanSegs(segs, start, end);
    if (!list.length) return { ok: false, error: 'Không có đoạn nào để xuất' };
    const base = path.basename(original || src).replace(/\.(mp4|gif)$/i, '');
    const out = uniquePath(settings.outDir, base + (original && /\.gif$/i.test(original) ? '_cut' : ''), '.gif');
    send('busy', { text: 'Đang xuất GIF…', p: 0 });
    const ov = notesFile(notes);
    try {
      await makeGif(src, out, list, fps, scale, p => send('busy', { text: 'Đang xuất GIF…', p }), ov, crop);
      // Giữ lại mp4 gốc của GIF để mở xem lại / cắt tiếp được
      if (/\.mp4$/i.test(src)) {
        const s = path.join(dirs.sources, path.basename(out, '.gif') + '.mp4');
        if (!fs.existsSync(s)) await renderSegments(src, list, s, { preset: 'ultrafast', crf: 16, overlay: ov, crop }).catch(() => {});
      }
      return { ok: true, file: out };
    } catch (err) { return { ok: false, error: shortErr(err) }; }
    finally { send('busy', null); if (ov) fs.rm(ov, () => {}); }
  });

  // Ghi file tiếng từ cửa sổ chính
  ipcMain.handle('audio:write', (e, buf) => {
    const f = path.join(dirs.tmp, 'audio_' + Date.now() + '.webm');
    fs.writeFileSync(f, Buffer.from(buf));
    return f;
  });
}

// Clip Siêu nét quay từ bản cũ (chưa có ảnh bìa) → gắn ảnh bìa để Explorer hiện lại thumbnail. Chạy ngầm, từng file một
async function coverOldClips() {
  let files = [];
  try { files = fs.readdirSync(settings.outDir).filter(f => /\.mp4$/i.test(f)).map(f => path.join(settings.outDir, f)); } catch { return; }
  for (const f of files) {
    if (rec) return;
    const info = await probe(f).catch(() => null);
    if (info && info.pix === 'yuv444p' && !info.cover) await addCover(f);
  }
}

// ---------- Tự cập nhật ----------
let updater = null;
function setupUpdater() {
  try { updater = require('electron-updater').autoUpdater; } catch { return; }
  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = true;
  updater.on('checking-for-update', () => send('upd', { state: 'checking' }));
  updater.on('update-available', i => send('upd', { state: 'available', version: i.version }));
  updater.on('update-not-available', () => send('upd', { state: 'latest' }));
  updater.on('download-progress', p => send('upd', { state: 'downloading', p: p.percent / 100 }));
  updater.on('update-downloaded', i => send('upd', { state: 'ready', version: i.version }));
  updater.on('error', err => send('upd', { state: 'error', error: shortErr(err) }));
  ipcMain.handle('upd:check', () => {
    if (!app.isPackaged) { send('upd', { state: 'latest', dev: true }); return; }
    return updater.checkForUpdates().catch(err => send('upd', { state: 'error', error: shortErr(err) }));
  });
  ipcMain.handle('upd:download', () => updater.downloadUpdate().catch(err => send('upd', { state: 'error', error: shortErr(err) })));
  ipcMain.handle('upd:install', () => { quitting = true; setImmediate(() => updater.quitAndInstall(true, true)); });
}

app.whenReady().then(() => {
  setupIpc();
  setupUpdater();
  setupAudioCapture();
  createMain();
  createTray();
  setTimeout(warmOverlays, 1500);
  screen.on('display-added', renewOverlays); screen.on('display-removed', renewOverlays); screen.on('display-metrics-changed', onMetrics);
  ['resume', 'unlock-screen'].forEach(ev => { try { powerMonitor.on(ev, renewOverlays); } catch {} });
  applyLoginItem();
  registerKeys();
  setTimeout(coverOldClips, 15000);
});
app.on('will-quit', () => { globalShortcut.unregisterAll(); keepHook = false; stopClickFx(); stopKeyCast(); });
app.on('window-all-closed', () => { if (quitting || !settings.closeToTray) app.quit(); });

// Mất shortcut trong Start Menu thì tạo lại khi mở app, để gõ tên trong Start là tìm ra.
// (Bộ cài không tạo lại shortcut khi cập nhật.) Chỉ chạy với bản đã cài, bỏ qua bản DEV / portable.
require('electron').app.whenReady().then(() => {
  const { app, shell } = require('electron'), fs = require('fs'), path = require('path');
  if (process.platform !== 'win32' || !app.isPackaged) return;
  try {
    const dir = path.dirname(process.execPath), name = 'M Cam.lnk';
    if (!fs.readdirSync(dir).some(f => /^uninstall .*\.exe$/i.test(f))) return;
    const menus = [app.getPath('appData'), process.env.ProgramData || 'C:\\ProgramData']
      .map(d => path.join(d, 'Microsoft', 'Windows', 'Start Menu', 'Programs'));
    const has = (d, deep) => {
      try { return fs.readdirSync(d, { withFileTypes: true }).some(e => e.isDirectory() ? deep && has(path.join(d, e.name), false) : e.name.toLowerCase() === name.toLowerCase()); } catch { return false; }
    };
    if (menus.some(d => has(d, true))) return;
    fs.mkdirSync(menus[0], { recursive: true });
    shell.writeShortcutLink(path.join(menus[0], name), 'create', { target: process.execPath, cwd: dir, appUserModelId: 'com.mondiro.moncam' });
  } catch (e) { console.error('start menu shortcut:', e); }
});
