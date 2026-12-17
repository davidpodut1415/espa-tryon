// Static-camera foot finder: floor background model -> foreground blobs -> foot pose.
// Works for a phone lying on the floor / on a stand looking straight down.

export const footLenCm = eu => eu * 2 / 3 - 1.0;   // EU 43 -> 27.7 cm
const BALL_RATIO = 0.345;                             // ball width / foot length

export class FootTracker {
  constructor() { this.ready = false; }
  resize(w, h) { this.w = w; this.h = h; this.ready = false; this.mask = new Uint8Array(w * h); this.tmp = new Uint8Array(w * h); }
  beginCalib() {
    const n = this.w * this.h * 3;
    this.s1 = new Float32Array(n); this.s2 = new Float32Array(n); this.cnt = 0; this.ready = false;
  }
  addCalib(d) {
    const n = this.w * this.h; let k = 0;
    for (let i = 0; i < n; i++) {
      const p = i * 4;
      for (let c = 0; c < 3; c++, k++) { const v = d[p + c]; this.s1[k] += v; this.s2[k] += v * v; }
    }
    this.cnt++;
  }
  endCalib() {
    const n = this.w * this.h * 3, N = this.cnt;
    this.mean = new Float32Array(n); this.dev = new Float32Array(n);
    for (let k = 0; k < n; k++) {
      const m = this.s1[k] / N; this.mean[k] = m;
      this.dev[k] = Math.sqrt(Math.max(0, this.s2[k] / N - m * m));
    }
    this.s1 = this.s2 = null; this.ready = true;
  }

  // returns {mask, feet:[{tip:[x,y], dir:[x,y], ppc, wBall, c:[x,y]}]}
  process(d, eu) {
    const { w, h, mean, dev, mask } = this, n = w * h;
    // global exposure gain (median of luma ratios on a sparse grid)
    const rs = [];
    for (let y = 4; y < h; y += 12) for (let x = 4; x < w; x += 12) {
      const i = y * w + x, p = i * 4, k = i * 3;
      const lb = mean[k] * .3 + mean[k + 1] * .59 + mean[k + 2] * .11, li = d[p] * .3 + d[p + 1] * .59 + d[p + 2] * .11;
      if (lb > 20) rs.push(li / lb);
    }
    rs.sort((a, b) => a - b);
    const g = Math.min(1.5, Math.max(.65, rs.length ? rs[rs.length >> 1] : 1));
    for (let i = 0; i < n; i++) {
      const p = i * 4, k = i * 3; let md = 0, thr = 0, rmin = 9, rmax = 0;
      for (let c = 0; c < 3; c++) {
        const b = mean[k + c] * g, df = Math.abs(d[p + c] - b); if (df > md) md = df;
        const t = 3 * dev[k + c] + 20; if (t > thr) thr = t;
        const r = d[p + c] / (b + 1); if (r < rmin) rmin = r; if (r > rmax) rmax = r;
      }
      let f = md > thr;
      if (f && rmax < .97 && rmin > .5 && rmax - rmin < .1) f = false;   // cast shadow: same hue, just darker
      mask[i] = f ? 1 : 0;
    }
    this.open(); this.close();
    return { mask, feet: this.findFeet(eu) };
  }

  erode(src, dst) {
    const { w, h } = this; dst.fill(0);
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      if (src[i] && src[i - 1] && src[i + 1] && src[i - w] && src[i + w] && src[i - w - 1] && src[i - w + 1] && src[i + w - 1] && src[i + w + 1]) dst[i] = 1;
    }
  }
  dilate(src, dst) {
    const { w, h } = this; dst.fill(0);
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      if (src[i] || src[i - 1] || src[i + 1] || src[i - w] || src[i + w] || src[i - w - 1] || src[i - w + 1] || src[i + w - 1] || src[i + w + 1]) dst[i] = 1;
    }
  }
  open() { this.erode(this.mask, this.tmp); this.dilate(this.tmp, this.mask); }
  close() { for (let k = 0; k < 2; k++) { this.dilate(this.mask, this.tmp); this.mask.set(this.tmp); } for (let k = 0; k < 2; k++) { this.erode(this.mask, this.tmp); this.mask.set(this.tmp); } }

  findFeet(eu) {
    const { w, h, mask } = this, n = w * h, lab = new Int32Array(n), blobs = [];
    const minArea = n * 0.006; const stack = [];
    for (let s = 0; s < n; s++) {
      if (!mask[s] || lab[s]) continue;
      const id = blobs.length + 1, px = []; stack.push(s); lab[s] = id;
      while (stack.length) {
        const i = stack.pop(); px.push(i); const x = i % w, y = (i / w) | 0;
        if (x > 0 && mask[i - 1] && !lab[i - 1]) { lab[i - 1] = id; stack.push(i - 1); }
        if (x < w - 1 && mask[i + 1] && !lab[i + 1]) { lab[i + 1] = id; stack.push(i + 1); }
        if (y > 0 && mask[i - w] && !lab[i - w]) { lab[i - w] = id; stack.push(i - w); }
        if (y < h - 1 && mask[i + w] && !lab[i + w]) { lab[i + w] = id; stack.push(i + w); }
      }
      if (px.length >= minArea) blobs.push(px);
    }
    const feet = [];
    for (const px of blobs) for (const sub of this.split(px)) { const f = this.analyse(sub, eu); if (f) feet.push(f); }
    // keep the two biggest
    feet.sort((a, b) => b.area - a.area);
    return feet.slice(0, 2);
  }

  entryDir(px) {
    const { w, h } = this; let cx = 0, cy = 0, tx = 0, ty = 0, tn = 0;
    for (const i of px) {
      const x = i % w, y = (i / w) | 0; cx += x; cy += y;
      if (x <= 1 || y <= 1 || x >= w - 2 || y >= h - 2) { tx += x; ty += y; tn++; }
    }
    cx /= px.length; cy /= px.length;
    if (tn > 3) { tx /= tn; ty /= tn; const dx = cx - tx, dy = cy - ty, l = Math.hypot(dx, dy) || 1; return [dx / l, dy / l]; }
    return null;
  }
  pca(px, f) {
    const { w } = this; let mx = 0, my = 0, n = 0;
    for (const i of px) { if (f && !f(i)) continue; mx += i % w; my += (i / w) | 0; n++; }
    if (n < 5) return null; mx /= n; my /= n;
    let sxx = 0, syy = 0, sxy = 0;
    for (const i of px) { if (f && !f(i)) continue; const x = i % w - mx, y = ((i / w) | 0) - my; sxx += x * x; syy += y * y; sxy += x * y; }
    const th = .5 * Math.atan2(2 * sxy, sxx - syy);
    return { c: [mx, my], axis: [Math.cos(th), Math.sin(th)] };
  }

  // two feet touching one blob: look for two humps in "how far forward does the blob reach" per lateral bin
  split(px) {
    const { w } = this; const e = this.entryDir(px);
    let d = e; if (!d) { const p = this.pca(px); if (!p) return [px]; d = p.axis; if (d[1] > 0) d = [-d[0], -d[1]]; }
    const lat = [-d[1], d[0]];
    let lmin = 1e9, lmax = -1e9, fmin = 1e9, fmax = -1e9; const L = new Float32Array(px.length), F = new Float32Array(px.length);
    px.forEach((i, k) => { const x = i % w, y = (i / w) | 0; L[k] = x * lat[0] + y * lat[1]; F[k] = x * d[0] + y * d[1]; if (L[k] < lmin) lmin = L[k]; if (L[k] > lmax) lmax = L[k]; if (F[k] < fmin) fmin = F[k]; if (F[k] > fmax) fmax = F[k]; });
    const nb = Math.ceil(lmax - lmin) + 1; if (nb < 12) return [px];
    let prof = new Float32Array(nb).fill(fmin);
    for (let k = 0; k < px.length; k++) { const b = (L[k] - lmin) | 0; if (F[k] > prof[b]) prof[b] = F[k]; }
    const sm = new Float32Array(nb);
    for (let b = 0; b < nb; b++) { let s = 0, c = 0; for (let o = -3; o <= 3; o++) { const q = b + o; if (q >= 0 && q < nb) { s += prof[q]; c++; } } sm[b] = s / c; }
    // global max, then best second hump separated by a valley
    let p1 = 0; for (let b = 0; b < nb; b++) if (sm[b] > sm[p1]) p1 = b;
    const need = Math.max(4, .09 * (fmax - fmin)), minSep = Math.max(8, .18 * nb);
    let best = null;
    for (let p2 = 0; p2 < nb; p2++) {
      if (Math.abs(p2 - p1) < minSep) continue;
      const a = Math.min(p1, p2), b = Math.max(p1, p2); let v = a;
      for (let q = a; q <= b; q++) if (sm[q] < sm[v]) v = q;
      const prom = Math.min(sm[p1], sm[p2]) - sm[v];
      if (prom > need && (!best || sm[p2] > best.h)) best = { v, h: sm[p2] };
    }
    if (!best) return [px];
    const cut = lmin + best.v, A = [], B = [];
    px.forEach((i, k) => (L[k] < cut ? A : B).push(i));
    return A.length > 30 && B.length > 30 ? [A, B] : [px];
  }

  analyse(px, eu) {
    const { w } = this; const flen = footLenCm(eu);
    let d = this.entryDir(px);
    const p0 = this.pca(px); if (!p0) return null;
    if (!d) { d = p0.axis; if (d[1] > 0) d = [-d[0], -d[1]]; }
    let tip = [0, 0], ppc = 8, wBall = 0, Lpx = 0;
    for (let it = 0; it < 3; it++) {
      let fmax = -1e9, fmin = 1e9; const F = new Float32Array(px.length);
      px.forEach((i, k) => { const f = (i % w) * d[0] + ((i / w) | 0) * d[1]; F[k] = f; if (f > fmax) fmax = f; if (f < fmin) fmin = f; });
      const nb = Math.max(4, Math.ceil((fmax - fmin) / 2)), cnt = new Float32Array(nb);
      for (let k = 0; k < px.length; k++) cnt[Math.min(nb - 1, ((fmax - F[k]) / 2) | 0)]++;
      const ws = []; for (let b = 0; b < nb; b++) ws.push(((cnt[b - 1] || cnt[b]) + cnt[b] * 2 + (cnt[b + 1] || cnt[b])) / 4 / 2);
      // ball width = first plateau of the width profile (before the arch narrows or the leg takes over)
      let M = 0, kM = 0, low = 0; const kcap = Math.ceil(.55 * nb);
      for (let b = 0; b < Math.min(nb, kcap); b++) {
        if (ws[b] > M) { M = ws[b]; kM = b; low = 0; }
        else if (b > 4 && ws[b] < .9 * M) { if (++low >= 3) break; } else low = 0;
      }
      wBall = M; ppc = wBall / (BALL_RATIO * flen); Lpx = ppc * flen;
      // tip = mean of the front-most pixels
      let sx = 0, sy = 0, sn = 0;
      px.forEach((i, k) => { if (F[k] > fmax - 2.5) { sx += i % w; sy += (i / w) | 0; sn++; } });
      tip = [sx / sn, sy / sn];
      // refine axis from the forefoot window
      const win = this.pca(px, i => { const f = (i % w) * d[0] + ((i / w) | 0) * d[1]; return f > fmax - .7 * Lpx; });
      if (win) { let a = win.axis; if (a[0] * d[0] + a[1] * d[1] < 0) a = [-a[0], -a[1]]; d = a; }
    }
    return { tip, dir: d, ppc, wBall, area: px.length, c: p0.c };
  }
}
