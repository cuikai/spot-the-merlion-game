// Zero-token cartoon filter: runs entirely in the browser on a <canvas>.
// Smooth -> boost saturation -> posterize -> ink outlines from Sobel edges.

export function cartoonize(ctx, w, h, opts = {}) {
  const { levels = 6, edge = 110, sat = 1.35, radius = 2 } = opts;
  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  const n = w * h;
  const r = new Float32Array(n), g = new Float32Array(n), b = new Float32Array(n);
  for (let i = 0, j = 0; i < n; i++, j += 4) { r[i] = d[j]; g[i] = d[j + 1]; b[i] = d[j + 2]; }

  // Two box-blur passes ≈ gaussian: flattens texture into cartoon-like patches.
  for (const ch of [r, g, b]) { boxBlur(ch, w, h, radius); boxBlur(ch, w, h, radius); }

  const L = new Float32Array(n);
  for (let i = 0; i < n; i++) L[i] = 0.299 * r[i] + 0.587 * g[i] + 0.114 * b[i];

  const step = 255 / (levels - 1);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x, j = i * 4;
      let R = r[i], G = g[i], B = b[i];
      const avg = (R + G + B) / 3;
      R = clamp(avg + (R - avg) * sat);
      G = clamp(avg + (G - avg) * sat);
      B = clamp(avg + (B - avg) * sat);
      R = Math.round(R / step) * step;
      G = Math.round(G / step) * step;
      B = Math.round(B / step) * step;

      if (x > 0 && y > 0 && x < w - 1 && y < h - 1) {
        const a = L[i - w - 1], t = L[i - w], c = L[i - w + 1];
        const l = L[i - 1], rr = L[i + 1];
        const e = L[i + w - 1], bt = L[i + w], f = L[i + w + 1];
        const gx = -a - 2 * l - e + c + 2 * rr + f;
        const gy = -a - 2 * t - c + e + 2 * bt + f;
        const mag = Math.sqrt(gx * gx + gy * gy);
        if (mag > edge) {
          const k = 1 - 0.85 * Math.min(1, (mag - edge) / edge);
          R *= k; G *= k; B *= k;
        }
      }
      d[j] = R; d[j + 1] = G; d[j + 2] = B;
    }
  }
  ctx.putImageData(img, 0, 0);
}

function clamp(v) { return v < 0 ? 0 : v > 255 ? 255 : v; }

function boxBlur(a, w, h, r) {
  const t = new Float32Array(a.length);
  const div = 2 * r + 1;
  for (let y = 0; y < h; y++) {
    const o = y * w;
    let s = 0;
    for (let x = -r; x <= r; x++) s += a[o + Math.min(w - 1, Math.max(0, x))];
    for (let x = 0; x < w; x++) {
      t[o + x] = s / div;
      s += a[o + Math.min(w - 1, x + r + 1)] - a[o + Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < w; x++) {
    let s = 0;
    for (let y = -r; y <= r; y++) s += t[Math.min(h - 1, Math.max(0, y)) * w + x];
    for (let y = 0; y < h; y++) {
      a[y * w + x] = s / div;
      s += t[Math.min(h - 1, y + r + 1) * w + x] - t[Math.max(0, y - r) * w + x];
    }
  }
}
