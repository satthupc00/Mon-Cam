hydrateIcons();
const $ = id => document.getElementById(id);
const selEl = $('sel'), tag = $('tag'), bar = $('bar');
let cfg = { scale: 1, cursor: true, audio: true, gif: false };
let sel = null, drag = null, hit = false, ctrl = false;

api.on('arm:init', c => { cfg = c; sel = { ...c.rect }; draw(); });

const phys = v => Math.round(v * cfg.scale);
function norm(r) {
  let { x, y, w, h } = r;
  if (w < 0) { x += w; w = -w; } if (h < 0) { y += h; h = -h; }
  x = Math.max(0, x); y = Math.max(0, y);
  w = Math.min(w, innerWidth - x); h = Math.min(h, innerHeight - y);
  return { x, y, w, h };
}
const shades = ['t', 'b', 'l', 'r'].map(k => $('sh' + k));
function draw() {
  if (!sel) return;
  const [t, b, l, rt] = shades, W = innerWidth, H = innerHeight;
  const x = Math.round(sel.x), y = Math.round(sel.y), w = Math.round(sel.w), h = Math.round(sel.h);
  Object.assign(t.style, { width: W + 'px', height: y + 'px' });
  Object.assign(b.style, { top: y + h + 'px', width: W + 'px', height: Math.max(0, H - y - h) + 'px' });
  Object.assign(l.style, { top: y + 'px', width: x + 'px', height: h + 'px' });
  Object.assign(rt.style, { left: x + w + 'px', top: y + 'px', width: Math.max(0, W - x - w) + 'px', height: h + 'px' });
  Object.assign(selEl.style, { left: x - 1 + 'px', top: y - 1 + 'px', width: w + 2 + 'px', height: h + 2 + 'px' });
  tag.innerHTML = icon('region') + `${phys(w)} × ${phys(h)}`;
  const bw = bar.offsetWidth, bh = bar.offsetHeight;
  let bx = Math.min(Math.max(4, x), W - bw - 4), by = y - bh - 10;   // thanh nút phía trên khung
  if (by < 4) by = y + h + 10;
  if (by + bh > H - 4) by = y + 40;
  bar.style.left = bx + 'px'; bar.style.top = by + 'px';
  // nhãn kích thước nằm NGOÀI khung, phía dưới (thanh nút ở trên); chỗ đó bị thanh nút chiếm hoặc hết màn → lên trên / vào trong
  const th = tag.offsetHeight || 22, tw = tag.offsetWidth || 110, gap = 6;
  const below = y + h + gap, above = y - th - gap;
  const barBelow = by > y + h - 1;
  const barOut = by + bh <= y || by >= y + h;          // thanh nút nằm ngoài khung
  let ty, tx = Math.min(Math.max(2, x), W - tw - 2);
  if (below + th <= H - 2 && !barBelow) ty = below;
  else if (barOut && bx + bw + 8 + tw <= W - 2) { ty = by + (bh - th) / 2; tx = bx + bw + 8; }   // cùng hàng, cạnh thanh nút
  else if (above >= 2 && by > y - 1) ty = above;
  else ty = y + gap;
  tag.style.left = tx + 'px';
  tag.style.top = ty + 'px';
}
addEventListener('resize', draw);

$('cancel').onclick = () => api.send('arm:cancel');
$('go').onclick = () => {
  if (!sel || sel.w < 8 || sel.h < 8) return;
  api.send('arm:go', { rect: { x: Math.round(sel.x), y: Math.round(sel.y), width: Math.round(sel.w), height: Math.round(sel.h) }, cursor: cfg.cursor, audio: cfg.audio });
};

// Chuột chỉ bị giữ lại khi đang ở trên thanh nút / nút kéo mép / nhãn; còn lại bấm xuyên qua
// Giữ Ctrl: giữ chuột ở mọi chỗ để kéo vẽ vùng mới (kể cả trong vùng cũ). Trạng thái Ctrl do main báo (bắt phím toàn hệ thống),
// thêm dự phòng từ e.ctrlKey của sự kiện chuột
const interactive = el => !!(el && el.closest && el.closest('.bar, .h, .tag'));
let lastEl = null;
function setHit(on) { if (on !== hit) { hit = on; api.send('arm:hit', on); } }
function refresh() { if (!drag) setHit(ctrl || interactive(lastEl)); document.body.classList.toggle('ctrl-new', ctrl && !(lastEl && lastEl.closest && lastEl.closest('.bar'))); }
let hookCtrl = false, evCtrl = false;   // 2 nguồn: phím toàn hệ thống (main) + e.ctrlKey của chuột
function syncCtrl() { const on = hookCtrl || evCtrl; if (on !== ctrl) ctrl = on; refresh(); }
api.on('arm:ctrl', on => { hookCtrl = !!on; syncCtrl(); });
addEventListener('mousemove', e => { lastEl = e.target; evCtrl = e.ctrlKey; syncCtrl(); });
addEventListener('mouseleave', () => { lastEl = null; if (!drag) setHit(ctrl); });

addEventListener('pointerdown', e => {
  if (e.button !== 0) return;
  if ((ctrl || e.ctrlKey) && !(e.target.closest && e.target.closest('.bar'))) {
    drag = { mode: 'new', sx: e.clientX, sy: e.clientY, orig: { ...sel } };
    document.body.setPointerCapture(e.pointerId); return;
  }
  const h = e.target.dataset && e.target.dataset.h;
  if (!h) return;
  drag = { mode: h, sx: e.clientX, sy: e.clientY, orig: { ...sel } };
  document.body.setPointerCapture(e.pointerId);
});
addEventListener('pointermove', e => {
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
  if (!drag) return;
  if (!sel || sel.w < 8 || sel.h < 8) sel = drag.orig;
  drag = null; draw();
  lastEl = document.elementFromPoint(e.clientX, e.clientY); refresh();
});
