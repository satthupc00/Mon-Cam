// Chụp màn hình khi Windows bật HDR.
// Màn HDR: Windows ghép mọi cửa sổ ở màu scRGB 16-bit (1.0 = 80 nit, trắng của app thường = "SDR white level", vd 2.5 = 200 nit).
// Các cách chụp 8-bit cũ (Chromium / gdigrab) với vài app (Zalo, app Chromium/Electron vẽ kiểu HDR, video HDR…)
// lấy nhầm giá trị chưa đổi về → cả app bị trắng chói. Ở đây chụp thẳng khung 16-bit bằng ffmpeg ddagrab,
// đo mức trắng SDR, chia về, kéo vùng sáng hơn trắng (video HDR) về trắng giữ màu rồi đổi ra ảnh 8-bit như mắt thấy.
const { spawn } = require('child_process');
const { ffmpegPath, ffEnv } = require('./ff');

// half float → float (bảng tra 65536 giá trị)
let HALF = null;
function halfTable() {
  if (HALF) return HALF;
  HALF = new Float32Array(65536);
  for (let h = 0; h < 65536; h++) {
    const s = h & 0x8000 ? -1 : 1, e = (h >> 10) & 0x1f, f = h & 0x3ff;
    HALF[h] = e === 0 ? s * Math.pow(2, -14) * (f / 1024) : e === 31 ? (f ? 0 : s * 65504) : s * Math.pow(2, e - 15) * (1 + f / 1024);
  }
  return HALF;
}
// tuyến tính 0..1 → sRGB 0..255 (bảng 4096 mức)
let OETF = null;
function oetf() {
  if (OETF) return OETF;
  OETF = new Uint8Array(4097);
  for (let i = 0; i <= 4096; i++) {
    const v = i / 4096;
    OETF[i] = Math.round(255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055));
  }
  return OETF;
}

// Chụp 1 khung rgbaf16 của màn thứ idx (thứ tự DXGI). Trả { w, h, data: Uint16Array }
function grabF16(idx, timeout = 6000) {
  return new Promise((resolve, reject) => {
    const args = ['-hide_banner', '-loglevel', 'verbose', '-f', 'lavfi',
      '-i', `ddagrab=output_idx=${idx}:output_fmt=rgbaf16:draw_mouse=0:framerate=10`,
      '-vf', 'hwdownload,format=rgbaf16le', '-frames:v', '2', '-f', 'rawvideo', '-pix_fmt', 'rgbaf16le', '-'];
    const p = spawn(ffmpegPath(), args, { windowsHide: true, env: ffEnv });
    const chunks = []; let err = '';
    const t = setTimeout(() => { try { p.kill(); } catch {} }, timeout);
    p.stdout.on('data', c => chunks.push(c));
    p.stderr.on('data', c => { err += c; if (err.length > 20000) err = err.slice(-10000); });
    p.on('error', e => { clearTimeout(t); reject(e); });
    p.on('close', code => {
      clearTimeout(t);
      const m = /Opened dxgi output \d+ with dimensions (\d+)x(\d+)/.exec(err);
      if (!m) return reject(new Error('ddagrab ' + code + ': ' + (err.trim().split('\n').pop() || '').slice(0, 160)));
      const w = +m[1], h = +m[2], fb = w * h * 8;
      const buf = Buffer.concat(chunks);
      if (buf.length < fb) return reject(new Error(`ddagrab thiếu dữ liệu ${buf.length}/${fb}`));
      const last = buf.subarray(buf.length - fb);   // lấy khung cuối (khung đầu đôi khi chưa đủ)
      const copy = new Uint8Array(fb); copy.set(last);
      resolve({ w, h, data: new Uint16Array(copy.buffer) });
    });
  });
}

// Đo mức trắng SDR: điểm ảnh trung tính (trắng/xám của chữ, icon, nền app) dồn thành 1 đỉnh rõ ở đúng mức đó
function sdrWhite(f, H) {
  const { data } = f, n = data.length / 4, step = Math.max(1, Math.floor(n / 400000));
  const bins = new Uint32Array(800);   // 0.01 mỗi bin, 0..8
  let cnt = 0, over = 0;
  for (let i = 0; i < n; i += step) {
    const r = H[data[i * 4]], g = H[data[i * 4 + 1]], b = H[data[i * 4 + 2]];
    const m = Math.max(r, g, b); cnt++;
    if (m > 1.02) over++;
    if (m < 0.95 || m >= 8) continue;
    if (Math.abs(r - g) > 0.01 * m || Math.abs(g - b) > 0.01 * m) continue;
    bins[Math.round(m * 100)]++;
  }
  if (over < cnt * 0.0005) return { W: 1, how: 'không có giá trị > 1 (màn SDR)' };
  // lấy đỉnh SÁNG NHẤT đủ lớn (≥ 0.1% điểm ảnh) trong 80–480 nit: trắng luôn sáng hơn các mảng xám nhạt
  let best = -1;
  for (let i = 600; i >= 100; i--) {
    const v = bins[i];
    if (v >= cnt * 0.001 && v >= (bins[i - 1] || 0) && v >= (bins[i + 1] || 0)) { best = i; break; }
  }
  if (best < 0) return { W: 2.5, how: 'không thấy đỉnh trắng, dùng 200 nit' };
  const a = bins[best - 1] || 0, b = bins[best], c = bins[best + 1] || 0;
  const W = ((best - 1) * a + best * b + (best + 1) * c) / (a + b + c) / 100;
  return { W, how: `đỉnh trắng ${Math.round(W * 80)} nit (${(bins[best] / cnt * 100).toFixed(1)}% điểm ảnh)` };
}

// scRGB 16-bit → BGRA 8-bit (đúng kiểu nativeImage.createFromBitmap cần)
function toneMap(f, W) {
  const H = halfTable(), O = oetf(), { data, w, h } = f, n = w * h;
  const out = Buffer.allocUnsafe(n * 4), inv = 1 / W;
  let peak = 0;
  for (let i = 0; i < n; i++) {
    const j = i * 4;
    let r = H[data[j]] * inv, g = H[data[j + 1]] * inv, b = H[data[j + 2]] * inv;
    if (r < 0) r = 0; if (g < 0) g = 0; if (b < 0) b = 0;
    const m = r > g ? (r > b ? r : b) : (g > b ? g : b);
    if (m > peak) peak = m;
    if (m > 1) { const s = 1 / m; r *= s; g *= s; b *= s; }   // sáng hơn trắng SDR (video / ảnh HDR): kéo về trắng mà giữ màu, phần màu thường giữ nguyên
    out[j] = O[Math.min(4096, (b * 4096 + 0.5) | 0)];
    out[j + 1] = O[Math.min(4096, (g * 4096 + 0.5) | 0)];
    out[j + 2] = O[Math.min(4096, (r * 4096 + 0.5) | 0)];
    out[j + 3] = 255;
  }
  return { bgra: out, peak };
}

// Chụp 1 màn kiểu HDR → { w, h, bgra, info }
async function grabHdr(idx) {
  const f = await grabF16(idx);
  const H = halfTable();
  const s = sdrWhite(f, H);
  const t = toneMap(f, s.W);
  return { w: f.w, h: f.h, bgra: t.bgra, info: `${s.how}, sáng nhất ${(t.peak * s.W * 80).toFixed(0)} nit` };
}

module.exports = { grabHdr, grabF16, sdrWhite, toneMap, halfTable };
