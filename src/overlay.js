hydrateIcons();
const $ = id => document.getElementById(id);
const shot = $('shot'), selEl = $('sel'), tag = $('tag'), loupe = $('loupe'), lc = $('lc').getContext('2d');
let bar = $('bar');
let cfg = { scale: 1, w: innerWidth, h: innerHeight, cursor: true, audio: true, gif: false };
let sel = null;            // {x,y,w,h} theo DIP trong màn này
let drag = null;           // {mode,sx,sy,orig}
let img = null;
let wins = [], hover = null, downHover = null;   // khung các cửa sổ (trên cùng trước) để bắt dính khi chọn vùng quay
const hovEl = $('hov');
api.on('sel:windows', r => { wins = r || []; });

const HINT_REC = $('hint').innerHTML;
api.on('sel:init', async c => {
  cfg = c;
  resetState();
  $('hint').innerHTML = HINT_REC;
  $('hint').style.opacity = 1;
  if (c.img) {
    img = new Image(); img.src = c.img;
    shot.src = c.img;
    try { await img.decode(); await shot.decode(); } catch {}
    // Ảnh nền vẽ theo đúng kích thước màn (không co giãn theo cửa sổ): cửa sổ lệch 1-2 điểm cũng không làm nhoè ảnh
    shot.style.width = c.w + 'px'; shot.style.height = c.h + 'px';
  }
  if (c.last) {
    sel = norm({ x: c.last.x, y: c.last.y, w: c.last.w, h: c.last.h });
    $('hint').innerHTML = 'Đang hiện <b>vùng lần trước</b> · <kbd>Enter</kbd> quay luôn · kéo mép để chỉnh hoặc kéo chỗ khác để chọn vùng mới · <kbd>Esc</kbd> huỷ';
  }
  if (c.shot) {
    setupShot();
    if (c.last) $('hint').innerHTML = '<span class="cam">Chụp ảnh</span> · Đang hiện <b>vùng chụp lần trước</b> · <kbd>Enter</kbd> copy · kéo mép để chỉnh · kéo chỗ khác hoặc <kbd>Ctrl</kbd>+kéo để chọn vùng mới · <kbd>Esc</kbd> huỷ';
  } else { $('shotbar').style.display = 'none'; bar = $('bar'); }
  $('hint').style.display = c.shot ? 'none' : '';   // chụp ảnh: không hiện dòng hướng dẫn trên cùng
  sizeCanvas(); draw();
  if (!c.cursorHere) $('hint').style.opacity = 0;
  requestAnimationFrame(() => api.send('sel:ready'));
});
// Cửa sổ được giấu đi để dùng lại lần sau: xoá sạch trạng thái
function resetState() {
  sel = null; drag = null; wins = []; hover = null; downHover = null; hovEl.style.display = 'none';
  Ann.cancelText(); Ann.items = []; Ann.cur = null; Ann.tool = null;
  if (Ann.ctx) Ann.redraw();   // xoá nét vẽ của lần chụp trước
  document.body.classList.remove('tool-on', 'tool-text', 'ctrl-new'); if (typeof setDraw === 'function') setDraw(false);
  document.querySelectorAll('[data-tool]').forEach(b => b.classList.remove('on'));
  loupe.style.display = 'none';
  bar.style.display = 'none';
}
api.on('sel:reset', () => {
  resetState(); cfg = { ...cfg, shot: false }; img = null; shade(null);
  shot.removeAttribute('src');
  draw();
});
api.on('sel:clear', () => { sel = null; draw(); });

// ---------- chế độ chụp ảnh ----------
const TOOL_KEYS = { a: 'arrow', l: 'line', r: 'rect', t: 'text', p: 'pen', b: 'blur', e: 'erase' };
const SIZE_NAMES = ['Nét mảnh', 'Nét dày', 'Nét rất dày'];
let shotReady = false, SHOT_HINT = '';
function setupShot() {
  $('bar').style.display = 'none';
  bar = $('shotbar');
  Ann.img = img;
  if (shotReady) { $('hint').innerHTML = SHOT_HINT; return; }
  shotReady = true;
  $('hint').innerHTML = SHOT_HINT = '<span class="cam">Chụp ảnh</span> · Kéo để chọn vùng · <kbd>Ctrl</kbd>+kéo = vùng mới (kể cả trong vùng cũ) · <kbd>Enter</kbd> copy · <kbd>Ctrl+S</kbd> lưu · <kbd>Ctrl+Z</kbd> hoàn tác · <kbd>Esc</kbd> huỷ';
  // 1 ô màu tự do, nhớ màu lần trước
  let saved = '#FF0000';
  try { saved = localStorage.getItem('shotColor') || saved; } catch {}
  $('colorInp').value = saved; setColor(saved);
  $('colorInp').oninput = () => setColor($('colorInp').value);
  // độ dày nét: 1 nút, bấm xổ ngang 3 nấc
  const sz = $('sizes');
  SIZE_NAMES.forEach((n, i) => {
    const b = document.createElement('button');
    b.className = 'sizebtn'; b.title = `${n} (${i + 1})`; b.dataset.s = i;
    b.innerHTML = `<i style="width:${[4, 8, 13][i]}px;height:${[4, 8, 13][i]}px"></i>`;
    b.onclick = () => { setSize(i); sz.hidden = true; };
    sz.appendChild(b);
  });
  $('sizeBtn').onclick = e => {
    e.stopPropagation();
    sz.hidden = !sz.hidden;
    // thanh nằm bên trái khung thì xổ sang trái cho khỏi đè lên vùng chọn
    sz.classList.toggle('left', bar.getBoundingClientRect().left < (sel ? sel.x : 0));
  };
  addEventListener('pointerdown', e => { if (!e.target.closest('.szwrap')) sz.hidden = true; }, true);
  let k0 = 1; try { k0 = +localStorage.getItem('shotK') || 1; } catch {}
  setK(k0);
  bar.querySelectorAll('[data-tool]').forEach(b => b.onclick = () => setTool(Ann.tool === b.dataset.tool ? null : b.dataset.tool));
  $('saveBtn').onclick = () => doShot(true, 'nút lưu');
  Ann.init(img, () => sel, () => {});
  Ann.base = () => [cfg.w, cfg.h];
}
function setColor(c) {
  Ann.color = c;
  $('colorBtn').style.setProperty('--c', c);
  if (Ann.textEl) Ann.textEl.style.color = c;
  try { localStorage.setItem('shotColor', c); } catch {}
}
function setSize(i) { setK(Ann.K[i]); }
// độ dày nét liên tục (lăn chuột): 0.5× … 8×
function setK(k) {
  k = Math.min(8, Math.max(0.5, Math.round(k * 100) / 100));
  Ann.k = k;
  const i = Ann.K.findIndex(v => Math.abs(v - k) < 0.01); Ann.size = i < 0 ? Ann.size : i;
  const d = Math.round(Math.min(18, Math.max(3, 2 + k * 3.3))), dot = document.querySelector('#sizeBtn .dot');
  if (dot) { dot.style.width = d + 'px'; dot.style.height = d + 'px'; }
  $('sizes').querySelectorAll('.sizebtn').forEach(b => b.classList.toggle('on', +b.dataset.s === i));
  if (Ann.textEl) { const fs = Ann.fs(); Ann.textEl.style.fontSize = fs + 'px'; Ann.textEl.dataset.fs = fs; }
  try { localStorage.setItem('shotK', k); } catch {}
}
// vòng tròn báo cỡ cọ theo con trỏ: bút / tô sáng / tẩy luôn hiện; công cụ khác hiện thoáng khi lăn chuột
const brush = $('brush'); let brushT = 0, bx = -99, by = -99;
function showBrush(x, y, flash) {
  if (x !== undefined) { bx = x; by = y; }
  const t = Ann.tool, w = Ann.width();
  const always = t === 'pen' || t === 'hl' || t === 'erase';
  const on = cfg.shot && t && w && sel && !drag && Ann.inside(bx, by) && (always || flash || Date.now() < brushT);
  if (flash) brushT = Date.now() + 700;
  if (!on) { brush.style.display = 'none'; return; }
  const d = Math.max(4, w);
  Object.assign(brush.style, { display: 'block', left: bx + 'px', top: by + 'px', width: d + 'px', height: d + 'px' });
  if (flash) setTimeout(() => showBrush(), 720);
}
addEventListener('pointermove', e => showBrush(e.clientX, e.clientY));
addEventListener('wheel', e => {
  if (!cfg.shot || !sel || (!Ann.tool && !Ann.textEl)) return;
  e.preventDefault();
  setK(Ann.k * (e.deltaY < 0 ? 1.15 : 1 / 1.15));
  showBrush(e.clientX, e.clientY, true);
}, { passive: false });
function setTool(t) {
  Ann.commitText();
  Ann.tool = t;
  bar.querySelectorAll('[data-tool]').forEach(b => b.classList.toggle('on', b.dataset.tool === t));
  document.body.classList.toggle('tool-on', !!t);
  document.body.classList.toggle('tool-text', t === 'text');
  showBrush();
  draw();
}
function doShot(save, why = '?') {
  if (!sel || sel.w < 2 || sel.h < 2 || !img) return;
  api.send('shot:dbg', `xong ảnh do: ${why}${save === true ? ' (lưu)' : ''}`);
  const r = Ann.export();
  api.send('shot:done', { url: r.url, w: r.w, h: r.h, displayId: cfg.displayId, save: save === true, diag: Ann.diag,
    rect: { x: Math.round(sel.x), y: Math.round(sel.y), w: Math.round(sel.w), h: Math.round(sel.h) } });
}

function sizeCanvas() {}
addEventListener('resize', () => { sizeCanvas(); draw(); });


function phys(v) { return Math.round(v * cfg.scale); }
function norm(r) {
  let { x, y, w, h } = r;
  if (w < 0) { x += w; w = -w; } if (h < 0) { y += h; h = -h; }
  x = Math.max(0, x); y = Math.max(0, y);
  w = Math.min(w, innerWidth - x); h = Math.min(h, innerHeight - y);
  return { x, y, w, h };
}

// Phủ tối 50% ngoài vùng chọn bằng 4 khối màu (rẻ hơn nhiều so với tô lại cả canvas mỗi lần rê chuột)
const shades = ['t', 'b', 'l', 'r'].map(k => $('sh' + k));
function shade(r) {
  const [t, b, l, rt] = shades;
  if (!r) { Object.assign(t.style, { left: 0, top: 0, width: '100%', height: '100%' }); [b, l, rt].forEach(e => e.style.height = '0'); return; }
  const W = innerWidth, H = innerHeight, x = Math.round(r.x), y = Math.round(r.y), w = Math.round(r.w), h = Math.round(r.h);
  Object.assign(t.style, { left: 0, top: 0, width: W + 'px', height: y + 'px' });
  Object.assign(b.style, { left: 0, top: y + h + 'px', width: W + 'px', height: Math.max(0, H - y - h) + 'px' });
  Object.assign(l.style, { left: 0, top: y + 'px', width: x + 'px', height: h + 'px' });
  Object.assign(rt.style, { left: x + w + 'px', top: y + 'px', width: Math.max(0, W - x - w) + 'px', height: h + 'px' });
}

function drawHover() {
  const h = !cfg.shot && !drag && hover;
  if (!h) { hovEl.style.display = 'none'; if (!sel) tag.style.display = 'none'; return; }
  Object.assign(hovEl.style, { display: 'block', left: h.x + 'px', top: h.y + 'px', width: h.w + 'px', height: h.h + 'px' });
  if (!sel) {   // chưa có vùng chọn: nhãn kích thước theo cửa sổ đang rê
    tag.textContent = `${phys(h.w)} × ${phys(h.h)}`;
    tag.style.display = 'block'; tag.style.left = h.x + 'px'; tag.style.top = (h.y > 30 ? h.y - 28 : h.y + 6) + 'px';
  }
}
const inRect = (r, x, y) => r && x >= r.x && y >= r.y && x <= r.x + r.w && y <= r.y + r.h;
function updateHover(x, y) {
  if (cfg.shot || drag) return;
  const h = inRect(sel, x, y) ? null : (wins.find(r => inRect(r, x, y)) || null);
  if (h !== hover) { hover = h; draw(); }
}

function draw() {
  shade(sel || (!cfg.shot && hover) || null);
  if (sel) drawHover();
  if (cfg.shot && (Ann.items.length || Ann.cur)) Ann.redraw();
  selEl.classList.toggle('drawing', !!(cfg.shot && Ann.tool));
  if (!sel) { selEl.style.display = tag.style.display = bar.style.display = 'none'; drawHover(); return; }
  Object.assign(selEl.style, { display: 'block', left: sel.x - 1 + 'px', top: sel.y - 1 + 'px', width: sel.w + 2 + 'px', height: sel.h + 2 + 'px' });
  tag.textContent = `${phys(sel.w)} × ${phys(sel.h)}`;
  tag.style.display = 'block';
  // nhãn kích thước nằm NGOÀI khung: chụp ảnh → phía trên (thanh nút ở bên phải); quay → phía dưới (thanh nút ở trên).
  // Không đủ chỗ thì sang phía còn lại, cuối cùng mới vào trong góc khung
  const th = tag.offsetHeight || 22, tw = tag.offsetWidth || 90, gap = 6;
  const above = sel.y - th - gap, below = sel.y + sel.h + gap;
  const fitA = above >= 2, fitB = below + th <= innerHeight - 2;
  let ty = cfg.shot ? (fitA ? above : fitB ? below : sel.y + gap) : (fitB ? below : fitA ? above : sel.y + gap);
  tag.style.left = Math.min(Math.max(2, sel.x), innerWidth - tw - 2) + 'px';
  tag.style.top = ty + 'px';
  if (!drag && cfg.shot) placeBar(); else bar.style.display = 'none';   // quay: không còn thanh nút ở màn này (kéo xong là sang khung chờ quay)
}

function placeBar() {
  bar.style.display = 'flex';
  const bw = bar.offsetWidth, bh = bar.offsetHeight;
  if (cfg.shot) {   // chụp ảnh: thanh dọc bên phải khung; hết chỗ thì sang trái, rồi vào trong
    let x = sel.x + sel.w + 10;
    if (x + bw > innerWidth - 4) x = sel.x - bw - 10;
    if (x < 4) x = sel.x + sel.w - bw - 8;
    const y = Math.min(Math.max(4, sel.y), innerHeight - bh - 4);
    bar.style.left = x + 'px'; bar.style.top = y + 'px';
    return;
  }
  let x = Math.min(Math.max(4, sel.x), innerWidth - bw - 4);
  let y = sel.y - bh - 10;                                   // thanh nút nằm phía trên khung
  if (y < 4) y = sel.y + sel.h + 10;                         // sát mép trên: xuống dưới khung
  if (y + bh > innerHeight - 4) y = sel.y + 8;               // khung gần kín màn: vào trong, sát mép trên
  bar.style.left = x + 'px'; bar.style.top = y + 'px';
}


function confirm(full) {
  if (cfg.shot) { if (full === true) { sel = { x: 0, y: 0, w: innerWidth, h: innerHeight }; draw(); } else doShot(false, confirmWhy); return; }
  if (full === true) sel = { x: 0, y: 0, w: innerWidth, h: innerHeight };
  if (!sel || sel.w < 8 || sel.h < 8) return;
  api.send('sel:done', {
    displayId: cfg.displayId, full: full === true,
    rect: { x: Math.round(sel.x), y: Math.round(sel.y), width: Math.round(sel.w), height: Math.round(sel.h) },
    cursor: cfg.cursor, audio: cfg.audio,
  });
}

// --- chuột ---
addEventListener('pointerdown', e => {
  if (e.button !== 0 || bar.contains(e.target) || e.target.closest('.ann-text')) return;
  // Chụp ảnh: nhấn đúp Ctrl rồi kéo = vẽ vùng chọn mới ở bất cứ đâu, kể cả bên trong vùng cũ / đang cầm bút
  if (cfg.shot && drawMode) {
    $('hint').style.opacity = 0;
    drag = { mode: 'new', ctrl: true, sx: e.clientX, sy: e.clientY, orig: sel ? { ...sel } : null };
    sel = null; api.send('sel:clear-others');
    document.body.setPointerCapture(e.pointerId);
    draw(); return;
  }
  if (cfg.shot && Ann.tool && sel && !(e.target.dataset && e.target.dataset.h)) {
    // đang cầm công cụ: chỉ vẽ trong vùng chọn, bấm ra ngoài không làm mất vùng
    if (Ann.down(e)) document.body.setPointerCapture(e.pointerId);
    return;
  }
  $('hint').style.opacity = 0;
  const h = e.target.dataset && e.target.dataset.h;
  if (h) drag = { mode: h, sx: e.clientX, sy: e.clientY, orig: { ...sel } };
  else if (sel && e.target === selEl) drag = { mode: 'move', sx: e.clientX, sy: e.clientY, orig: { ...sel } };
  else { downHover = hover; drag = { mode: 'new', sx: e.clientX, sy: e.clientY }; sel = null; api.send('sel:clear-others'); }
  document.body.setPointerCapture(e.pointerId);
  draw();
});
addEventListener('pointermove', e => {
  if (Ann.cur) { Ann.move(e); return; }
  updateHover(e.clientX, e.clientY);
  showLoupe(e.clientX, e.clientY, !bar.contains(e.target) && !(cfg.shot && Ann.tool));
  if (!drag) return;
  const dx = e.clientX - drag.sx, dy = e.clientY - drag.sy, o = drag.orig;
  if (drag.mode === 'new') sel = norm({ x: drag.sx, y: drag.sy, w: dx, h: dy });
  else if (drag.mode === 'move') sel = { ...o, x: Math.min(Math.max(0, o.x + dx), innerWidth - o.w), y: Math.min(Math.max(0, o.y + dy), innerHeight - o.h) };
  else {
    let { x, y, w, h } = o;
    if (drag.mode.includes('w')) { x += dx; w -= dx; }
    if (drag.mode.includes('e')) w += dx;
    if (drag.mode.includes('n')) { y += dy; h -= dy; }
    if (drag.mode.includes('s')) h += dy;
    sel = norm({ x, y, w, h });
  }
  draw();
});
addEventListener('pointerup', e => {
  if (Ann.up()) return;
  if (!drag) return;
  const wasNew = drag.mode === 'new', moved = Math.abs(e.clientX - drag.sx) + Math.abs(e.clientY - drag.sy);
  const orig = drag.orig, ctrl = drag.ctrl;
  drag = null;
  if (ctrl) setDraw(false);   // vẽ xong 1 vùng mới → thoát chế độ vẽ
  if (ctrl && (moved < 5 || !sel || sel.w < 8 || sel.h < 8)) { sel = orig; draw(); return; }   // bấm nhầm 1 cái: giữ vùng cũ
  if (wasNew && moved < 5) {
    // bấm 1 cái lên cửa sổ đang được viền đỏ = chọn đúng cửa sổ đó; bấm chỗ trống = cả màn hình
    if (!cfg.shot && downHover) { sel = { ...downHover }; hover = null; downHover = null; }
    else { confirm(true); return; }
  }
  if (!wasNew && orig && (!sel || sel.w < 8 || sel.h < 8)) sel = orig;   // kéo teo về 0 thì trả lại vùng cũ
  // Quay video: kéo xong là chuyển sang khung chờ quay (màn thật, bấm xuyên qua được)
  if (!cfg.shot && sel && sel.w >= 8 && sel.h >= 8) {
    api.send('sel:arm', { displayId: cfg.displayId, rect: { x: Math.round(sel.x), y: Math.round(sel.y), w: Math.round(sel.w), h: Math.round(sel.h) }, cursor: cfg.cursor, audio: cfg.audio });
    return;
  }
  draw();
});
let confirmWhy = 'Enter';
addEventListener('dblclick', e => { if (sel && e.target === selEl) { confirmWhy = 'nhấp đúp chuột'; confirm(); confirmWhy = 'Enter'; } });

function showLoupe(x, y, on) {
  if (!img || !on) { loupe.style.display = 'none'; return; }
  loupe.style.display = 'block';
  const lx = x + 140 > innerWidth ? x - 140 : x + 20, ly = y + 150 > innerHeight ? y - 150 : y + 20;
  loupe.style.left = lx + 'px'; loupe.style.top = ly + 'px';
  const sx = img.naturalWidth / cfg.w, sy = img.naturalHeight / cfg.h, z = 8, n = 120 / z;
  lc.imageSmoothingEnabled = false;
  lc.fillStyle = '#000'; lc.fillRect(0, 0, 120, 120);
  lc.drawImage(img, x * sx - n / 2, y * sy - n / 2, n, n, 0, 0, 120, 120);
  lc.fillStyle = 'rgba(229,56,59,.9)';
  lc.fillRect(59, 0, 2, 120); lc.fillRect(0, 59, 120, 2);
  $('lpos').textContent = `${phys(x)}, ${phys(y)}`;
}

addEventListener('keydown', e => {
  if (e.target.closest && e.target.closest('.ann-text')) return;
  if (cfg.shot) {
    const k = e.key.toLowerCase();
    if (e.ctrlKey && k === 'c') {
      // vài app từ điển / dịch nhanh có tính năng "nhấn đúp Ctrl" và tự gửi Ctrl+C để copy chữ → Ctrl+C đến sát lúc
      // nhấn đúp Ctrl thì bỏ qua (chờ 1 chút để biết có phải nhấn đúp không)
      e.preventDefault();
      if (Date.now() - lastDbl < 800) { api.send('shot:dbg', 'bỏ qua Ctrl+C (đến ngay sau nhấn đúp Ctrl — có thể do app khác gửi)'); return; }
      setTimeout(() => {
        if (Date.now() - lastDbl < 800) { api.send('shot:dbg', 'bỏ qua Ctrl+C (đến ngay sau nhấn đúp Ctrl — có thể do app khác gửi)'); return; }
        doShot(false, 'Ctrl+C');
      }, 200);
      return;
    }
    if (e.ctrlKey && k === 's') { doShot(true, 'Ctrl+S'); e.preventDefault(); return; }
    if (e.ctrlKey && k === 'z') { Ann.undo(); e.preventDefault(); return; }
    if (sel && !e.ctrlKey && !e.altKey && ['1', '2', '3'].includes(k)) { setSize(+k - 1); return; }
    if (sel && !e.ctrlKey && !e.altKey && TOOL_KEYS[k]) { setTool(Ann.tool === TOOL_KEYS[k] ? null : TOOL_KEYS[k]); return; }
  }
  if (e.key === 'Escape') api.send('sel:cancel');
  else if (e.key === 'Enter') confirm();
  else if (sel && e.key.startsWith('Arrow')) {
    const s = e.shiftKey ? 10 : 1;
    const d = { ArrowLeft: [-s, 0], ArrowRight: [s, 0], ArrowUp: [0, -s], ArrowDown: [0, s] }[e.key];
    if (e.ctrlKey) sel = norm({ ...sel, w: sel.w + d[0], h: sel.h + d[1] });
    else sel = { ...sel, x: Math.min(Math.max(0, sel.x + d[0]), innerWidth - sel.w), y: Math.min(Math.max(0, sel.y + d[1]), innerHeight - sel.h) };
    draw(); e.preventDefault();
  }
});

// Nhấn đúp Ctrl = chế độ vẽ vùng mới (kéo 1 lần là xong; Esc hoặc nhấn đúp lần nữa để thôi)
let drawMode = false, ctrlHeld = false;
const curCls = () => document.body.classList.toggle('ctrl-new', !!(cfg && cfg.shot && drawMode));
function setDraw(on) { drawMode = !!on && !!(cfg && cfg.shot); curCls(); }
// nhấn đúp Ctrl: báo từ 2 nguồn (phím của cửa sổ này + bắt phím toàn hệ thống ở main) → gộp lại, chỉ đổi 1 lần
let lastDbl = 0;
function dblCtrl(src) {
  if (!cfg || !cfg.shot || Date.now() - lastDbl < 350) return;
  lastDbl = Date.now(); setDraw(!drawMode);
  api.send('shot:dbg', `Ctrl x2 (${src}) → vẽ vùng mới: ${drawMode ? 'bật' : 'tắt'}`);
}
api.on('sel:dbl', () => dblCtrl('hệ thống'));
{
  let down = false, start = 0, clean = true, lastTap = 0, cool = 0, skipUp = false;
  addEventListener('keydown', e => {
    ctrlHeld = e.ctrlKey; curCls();
    if (!cfg || !cfg.shot) return;
    if (e.key === 'Escape' && drawMode) { setDraw(false); e.stopImmediatePropagation(); e.preventDefault(); return; }
    if (e.key !== 'Control') { clean = false; lastTap = 0; return; }
    if (down) return;
    down = true; start = Date.now(); clean = true;
    if (start < cool) { clean = false; return; }
    if (lastTap && start - lastTap < 400) { lastTap = 0; cool = start + 700; skipUp = true; dblCtrl('phím'); }
  }, true);
  addEventListener('keyup', e => {
    ctrlHeld = e.ctrlKey; curCls();
    if (e.key !== 'Control') return;
    down = false;
    if (skipUp) { skipUp = false; lastTap = 0; return; }
    lastTap = clean && Date.now() - start < 350 && Date.now() >= cool ? Date.now() : 0;
  }, true);
  addEventListener('pointerdown', () => { clean = false; lastTap = 0; }, true);
  addEventListener('blur', () => { ctrlHeld = false; down = false; lastTap = 0; curCls(); });
}
