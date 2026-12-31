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

// Chụp 1 khung 16-bit của màn thứ idx (thứ tự DXGI). Trả { w, h, data: Uint16Array (RGBA half) } hoặc { w, h, f32: [R,G,B] }.
// Thử 2 cách: A = tải thẳng rgbaf16; B = đổi sang float 32-bit dạng mặt phẳng (phòng khi bản ffmpeg không xuất thẳng được A)
function runGrab(idx, mode, timeout) {
  return new Promise((resolve, reject) => {
    const vf = mode === 'A' ? 'hwdownload,format=rgbaf16le' : 'hwdownload,format=rgbaf16le,format=gbrpf32le';
    const args = ['-hide_banner', '-loglevel', 'verbose', '-f', 'lavfi',
      '-i', `ddagrab=output_idx=${idx}:output_fmt=rgbaf16:draw_mouse=0:framerate=10`,
      '-vf', vf, '-frames:v', '2', '-f', 'rawvideo', '-pix_fmt', mode === 'A' ? 'rgbaf16le' : 'gbrpf32le', '-'];
    const p = spawn(ffmpegPath(), args, { windowsHide: true, env: ffEnv });
    const chunks = []; let err = '';
    const t = setTimeout(() => { try { p.kill(); } catch {} }, timeout);
    p.stdout.on('data', c => chunks.push(c));
    p.stderr.on('data', c => { err += c; if (err.length > 40000) err = err.slice(-20000); });
    p.on('error', e => { clearTimeout(t); reject(e); });
    p.on('close', code => {
      clearTimeout(t);
      const tail = err.split(/\r?\n/).filter(l => /error|invalid|fail|impossible|not supported|unsupported|cannot|could not/i.test(l)).slice(-3).join(' | ').slice(0, 300)
        || err.trim().split(/\r?\n/).slice(-2).join(' | ').slice(0, 300);
      const m = /Opened dxgi output \d+ with dimensions (\d+)x(\d+)/.exec(err);
      if (!m) return reject(new Error(`${mode}: ddagrab ${code}: ${tail}`));
      const w = +m[1], h = +m[2], fb = w * h * (mode === 'A' ? 8 : 12);
      const buf = Buffer.concat(chunks);
      if (buf.length < fb) return reject(new Error(`${mode}: thiếu dữ liệu ${buf.length}/${fb} (mã ${code}): ${tail}`));
      const copy = new Uint8Array(fb); copy.set(buf.subarray(buf.length - fb));   // khung cuối
      if (mode === 'A') return resolve({ w, h, data: new Uint16Array(copy.buffer) });
      const n = w * h, f = new Float32Array(copy.buffer);   // gbrp: mặt G, B, R
      resolve({ w, h, f32: [f.subarray(2 * n, 3 * n), f.subarray(0, n), f.subarray(n, 2 * n)] });
    });
  });
}
async function grabF16(idx, timeout = 6000) {
  try { return await runGrab(idx, 'A', timeout); }
  catch (ea) {
    try { return await runGrab(idx, 'B', timeout); }
    catch (eb) { throw new Error(ea.message + ' ‖ ' + eb.message); }
  }
}
// đổi khung float 32 (cách B) về dạng RGBA half dùng chung → đơn giản hơn: chuyển sang mảng đọc giá trị
function reader(f) {
  if (f.data) { const H = halfTable(), d = f.data; return i => [H[d[i * 4]], H[d[i * 4 + 1]], H[d[i * 4 + 2]]]; }
  const [R, G, B] = f.f32; return i => [R[i], G[i], B[i]];
}

// Đo mức trắng SDR: điểm ảnh trung tính (trắng/xám của chữ, icon, nền app) dồn thành 1 đỉnh rõ ở đúng mức đó
function sdrWhite(f) {
  const px = reader(f), n = f.w * f.h, step = Math.max(1, Math.floor(n / 400000));
  const bins = new Uint32Array(800);   // 0.01 mỗi bin, 0..8
  let cnt = 0, over = 0;
  for (let i = 0; i < n; i += step) {
    const [r, g, b] = px(i);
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
  const O = oetf(), { w, h } = f, n = w * h, H = halfTable();
  const out = Buffer.allocUnsafe(n * 4), inv = 1 / W;
  const d = f.data, P = f.f32;
  let peak = 0;
  for (let i = 0; i < n; i++) {
    const j = i * 4;
    let r, g, b;
    if (d) { r = H[d[j]] * inv; g = H[d[j + 1]] * inv; b = H[d[j + 2]] * inv; }
    else { r = P[0][i] * inv; g = P[1][i] * inv; b = P[2][i] * inv; }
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
  const s = sdrWhite(f);
  const t = toneMap(f, s.W);
  return { w: f.w, h: f.h, bgra: t.bgra, info: `${f.data ? 'A' : 'B'} · ${s.how}, sáng nhất ${(t.peak * s.W * 80).toFixed(0)} nit` };
}

module.exports = { grabHdr, grabF16, sdrWhite, toneMap, halfTable };
