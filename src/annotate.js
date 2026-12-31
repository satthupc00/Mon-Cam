// Vẽ ghi chú lên ảnh chụp: mũi tên, khung, chữ, bút vẽ, bút tô sáng, làm mờ, tẩy (xoá nét đã vẽ, không đụng ảnh chụp).
// Toạ độ lưu theo DIP của cửa sổ chọn vùng; khi xuất ảnh thì nhân theo độ phân giải thật.
const Ann = {
  tool: null, color: '#FF0000', size: 0, k: 1, items: [], cur: null, img: null, textEl: null,
  K: [1, 2, 3.3],          // độ dày nét theo 3 nấc: mảnh / dày / rất dày (lăn chuột chỉnh liên tục: this.k)
  fs(k = this.k) { return Math.round(22 * Math.pow(k, 0.62)); },   // cỡ chữ theo độ dày (1 → 22, 2 → 34, 3.3 → 46)
  // đường kính cọ (điểm) của từng công cụ theo độ dày k — dùng cho vòng tròn báo cỡ
  width(t = this.tool, k = this.k) { return ({ pen: 3, hl: 18, erase: 16, line: 4, arrow: 4, rect: 3 })[t] * k || 0; },
  canvas: null, ctx: null, sel: () => null, onChange: () => {},
  base: () => [innerWidth, innerHeight],   // kích thước màn (điểm) mà ảnh nền phủ kín

  init(img, getSel, onChange, canvas) {
    this.img = img; this.sel = getSel; this.onChange = onChange || (() => {});
    this.canvas = canvas || document.getElementById('ann');
    this.ctx = this.canvas.getContext('2d');
    this.resize();
    addEventListener('resize', () => this.resize());
  },
  resize() {
    const r = devicePixelRatio || 1;
    this.canvas.width = Math.round(innerWidth * r); this.canvas.height = Math.round(innerHeight * r);
    this.redraw();
  },

  inside(x, y) { const s = this.sel(); return s && x >= s.x && y >= s.y && x <= s.x + s.w && y <= s.y + s.h; },

  down(e) {
    if (!this.tool || !this.inside(e.clientX, e.clientY)) return false;
    const x = e.clientX, y = e.clientY, c = this.color, k = this.k;
    if (this.tool === 'text') { this.startText(x, y); return true; }
    if (this.tool === 'pen' || this.tool === 'hl' || this.tool === 'erase') this.cur = { t: this.tool, pts: [[x, y]], c, k };
    else this.cur = { t: this.tool, x1: x, y1: y, x2: x, y2: y, c, k };
    this.redraw();
    return true;
  },
  move(e) {
    if (!this.cur) return false;
    const x = e.clientX, y = e.clientY;
    if (this.cur.pts) this.cur.pts.push([x, y]);
    else if (e.shiftKey && (this.cur.t === 'line' || this.cur.t === 'arrow')) {   // Shift = thẳng ngang/dọc/chéo 45°
      const dx = x - this.cur.x1, dy = y - this.cur.y1, len = Math.hypot(dx, dy);
      const a = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
      this.cur.x2 = this.cur.x1 + Math.cos(a) * len; this.cur.y2 = this.cur.y1 + Math.sin(a) * len;
    }
    else if (e.shiftKey && (this.cur.t === 'rect' || this.cur.t === 'blur')) {   // Shift = hình vuông
      const d = Math.max(Math.abs(x - this.cur.x1), Math.abs(y - this.cur.y1));
      this.cur.x2 = this.cur.x1 + d * Math.sign(x - this.cur.x1 || 1);
      this.cur.y2 = this.cur.y1 + d * Math.sign(y - this.cur.y1 || 1);
    } else { this.cur.x2 = x; this.cur.y2 = y; }
    this.redraw();
    return true;
  },
  up() {
    if (!this.cur) return false;
    const c = this.cur; this.cur = null;
    const big = c.t === 'erase' ? this.items.length > 0 : c.pts ? c.pts.length > 1 : Math.abs(c.x2 - c.x1) + Math.abs(c.y2 - c.y1) > 4;
    if (big) { this.items.push(c); this.onChange(); }
    this.redraw();
    return true;
  },
  undo() { if (this.textEl) return this.cancelText(); this.items.pop(); this.redraw(); this.onChange(); },

  // --- chữ ---
  startText(x, y) {
    this.commitText();
    const t = document.createElement('div');
    t.className = 'ann-text'; t.contentEditable = 'plaintext-only';
    const fs = this.fs();
    t.style.left = x + 'px'; t.style.top = (y - fs * .65) + 'px'; t.style.color = this.color; t.style.fontSize = fs + 'px'; t.dataset.fs = fs;
    document.body.appendChild(t);
    this.textEl = t;
    setTimeout(() => t.focus(), 0);
    t.addEventListener('keydown', e => {
      e.stopPropagation();
      if (e.key === 'Escape') { e.preventDefault(); this.cancelText(); }
      else if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); this.commitText(); }
    });
    t.addEventListener('blur', () => setTimeout(() => this.commitText(), 0));
  },
  commitText() {
    const t = this.textEl; if (!t) return;
    this.textEl = null;
    const s = t.innerText.replace(/\s+$/, '');
    if (s) {
      const r = t.getBoundingClientRect();
      this.items.push({ t: 'text', x: r.left + 6, y: r.top + 4, s, c: t.style.color, size: +t.dataset.fs || 22 });
      this.onChange();
    }
    t.remove(); this.redraw();
  },
  cancelText() { const t = this.textEl; this.textEl = null; if (t) t.remove(); },

  // --- vẽ ---
  redraw() {
    const g = this.ctx, r = devicePixelRatio || 1, s = this.sel();
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, this.canvas.width, this.canvas.height);
    if (!s) return;
    g.setTransform(r, 0, 0, r, 0, 0);
    g.save();
    g.beginPath(); g.rect(s.x, s.y, s.w, s.h); g.clip();
    this.render(g, [...this.items, ...(this.cur ? [this.cur] : [])]);
    g.restore();
  },
  render(g, list) {
    const [bw, bh] = this.base(), kx = this.img ? this.img.naturalWidth / bw : 1, ky = this.img ? this.img.naturalHeight / bh : 1;
    for (const it of list) {
      g.save();
      g.strokeStyle = g.fillStyle = it.c; g.lineCap = 'round'; g.lineJoin = 'round';
      if (it.t === 'line') {
        g.lineWidth = 4 * (it.k || 1); g.beginPath(); g.moveTo(it.x1, it.y1); g.lineTo(it.x2, it.y2); g.stroke();
      } else if (it.t === 'rect') {
        g.lineWidth = 3 * (it.k || 1); g.strokeRect(Math.min(it.x1, it.x2), Math.min(it.y1, it.y2), Math.abs(it.x2 - it.x1), Math.abs(it.y2 - it.y1));
      } else if (it.t === 'arrow') {
        const k = it.k || 1, w = 4 * k, ang = Math.atan2(it.y2 - it.y1, it.x2 - it.x1), hl = 18 * (1 + (k - 1) * .6), len = Math.hypot(it.x2 - it.x1, it.y2 - it.y1);
        const bx = it.x2 - Math.cos(ang) * Math.min(hl * .8, len), by = it.y2 - Math.sin(ang) * Math.min(hl * .8, len);
        g.lineWidth = w; g.beginPath(); g.moveTo(it.x1, it.y1); g.lineTo(bx, by); g.stroke();
        g.beginPath(); g.moveTo(it.x2, it.y2);
        g.lineTo(it.x2 - hl * Math.cos(ang - .45), it.y2 - hl * Math.sin(ang - .45));
        g.lineTo(it.x2 - hl * Math.cos(ang + .45), it.y2 - hl * Math.sin(ang + .45));
        g.closePath(); g.fill(); g.lineWidth = 2; g.stroke();
      } else if (it.t === 'erase') {   // tẩy: đục thủng các nét đã vẽ ở lớp ghi chú (ảnh chụp nằm ở lớp dưới, không bị ảnh hưởng)
        g.globalCompositeOperation = 'destination-out'; g.strokeStyle = '#000';
        g.lineWidth = 16 * (it.k || 1);
        const [x0, y0] = it.pts[0];
        g.beginPath(); g.moveTo(x0, y0); it.pts.forEach(([x, y], i) => i && g.lineTo(x, y)); if (it.pts.length === 1) g.lineTo(x0 + 0.01, y0); g.stroke();
      } else if (it.t === 'pen' || it.t === 'hl') {
        g.lineWidth = (it.t === 'hl' ? 18 : 3) * (it.k || 1);
        if (it.t === 'hl') { g.globalAlpha = .38; g.lineCap = 'butt'; }
        g.beginPath(); it.pts.forEach(([x, y], i) => i ? g.lineTo(x, y) : g.moveTo(x, y)); g.stroke();
      } else if (it.t === 'blur') {
        const x = Math.min(it.x1, it.x2), y = Math.min(it.y1, it.y2), w = Math.abs(it.x2 - it.x1), h = Math.abs(it.y2 - it.y1);
        if (w < 2 || h < 2 || !this.img) { g.restore(); continue; }
        const cell = 12, tw = Math.max(1, Math.round(w / cell)), th = Math.max(1, Math.round(h / cell));
        const off = document.createElement('canvas'); off.width = tw; off.height = th;
        off.getContext('2d').drawImage(this.img, x * kx, y * ky, w * kx, h * ky, 0, 0, tw, th);
        g.imageSmoothingEnabled = false; g.drawImage(off, 0, 0, tw, th, x, y, w, h);
      } else if (it.t === 'text') {
        g.font = `700 ${it.size}px "Segoe UI", system-ui, sans-serif`; g.textBaseline = 'top';
        const dark = /#111|17, 17, 17/i.test(it.c);   // chữ đen thì viền sáng, còn lại viền tối mỏng
        g.lineWidth = Math.max(2.5, it.size / 12); g.strokeStyle = dark ? 'rgba(255,255,255,.75)' : 'rgba(0,0,0,.5)';
        it.s.split('\n').forEach((line, i) => { g.strokeText(line, it.x, it.y + i * it.size * 1.25); g.fillText(line, it.x, it.y + i * it.size * 1.25); });
      }
      g.restore();
    }
  },

  // Xuất ảnh vùng chọn (độ phân giải thật) kèm ghi chú
  export() {
    this.commitText();
    const s = this.sel(), img = this.img;
    const [bw, bh] = this.base(), kx = img.naturalWidth / bw, ky = img.naturalHeight / bh;
    // Căn vùng cắt vào đúng lưới pixel thật (màn Scale 125%/150%: 1 điểm = 1,25/1,5 pixel) và chép nguyên pixel,
    // không nội suy — nếu không chữ sẽ bị nhoè
    const sx = Math.max(0, Math.round(s.x * kx)), sy = Math.max(0, Math.round(s.y * ky));
    const W = Math.max(1, Math.min(img.naturalWidth - sx, Math.round(s.w * kx)));
    const H = Math.max(1, Math.min(img.naturalHeight - sy, Math.round(s.h * ky)));
    const c = document.createElement('canvas'); c.width = W; c.height = H;
    const g = c.getContext('2d');
    g.imageSmoothingEnabled = false;
    g.drawImage(img, sx, sy, W, H, 0, 0, W, H);
    g.imageSmoothingEnabled = true;
    // ghi chú vẽ ở lớp riêng rồi mới chồng lên ảnh (để tẩy chỉ xoá nét vẽ, không xoá ảnh)
    const layer = document.createElement('canvas'); layer.width = W; layer.height = H;
    const lg = layer.getContext('2d');
    lg.setTransform(kx, 0, 0, ky, -sx, -sy);
    this.render(lg, this.items);
    g.drawImage(layer, 0, 0);
    this.diag = { win: [innerWidth, innerHeight], dpr: devicePixelRatio, img: [img.naturalWidth, img.naturalHeight], crop: [sx, sy, W, H], sel: [s.x, s.y, s.w, s.h].map(v => +v.toFixed(2)) };
    return { url: c.toDataURL('image/png'), w: W, h: H };
  },
};
