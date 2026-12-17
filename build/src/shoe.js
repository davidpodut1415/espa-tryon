import * as THREE from 'three';

// Model units are "photo pixels" of the top-down product shot. 1 cm of real sole = PXCM units.
export const SOLE_CM = 29.7;            // outsole length of the EU43 sample
export const PXCM = 957 / SOLE_CM;
const cm = v => v * PXCM;

/* ---------- polygon helpers (closed polygons, CCW, y up) ---------- */
function resample(pts, n) {
  const m = pts.length, L = [0];
  for (let i = 0; i < m; i++) { const a = pts[i], b = pts[(i + 1) % m]; L.push(L[i] + Math.hypot(b[0] - a[0], b[1] - a[1])); }
  const tot = L[m], out = []; let j = 0;
  for (let k = 0; k < n; k++) {
    const s = tot * k / n; while (L[j + 1] < s) j++;
    const a = pts[j], b = pts[(j + 1) % m], t = (s - L[j]) / (L[j + 1] - L[j] || 1);
    out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
  }
  return out;
}
function smooth(pts, it) {
  for (let k = 0; k < it; k++) {
    const n = pts.length;
    pts = pts.map((p, i) => { const a = pts[(i + n - 1) % n], b = pts[(i + 1) % n]; return [(a[0] + 2 * p[0] + b[0]) / 4, (a[1] + 2 * p[1] + b[1]) / 4]; });
  }
  return pts;
}
function inset(pts, d) {
  const n = pts.length;
  return pts.map((p, i) => {
    const a = pts[(i + n - 1) % n], b = pts[(i + 1) % n];
    const e1 = [p[0] - a[0], p[1] - a[1]], e2 = [b[0] - p[0], b[1] - p[1]];
    const l1 = Math.hypot(...e1) || 1, l2 = Math.hypot(...e2) || 1;
    const n1 = [-e1[1] / l1, e1[0] / l1], n2 = [-e2[1] / l2, e2[0] / l2];
    let nx = n1[0] + n2[0], ny = n1[1] + n2[1]; const nl = Math.hypot(nx, ny) || 1; nx /= nl; ny /= nl;
    const k = 1 / Math.max(0.5, nx * n1[0] + ny * n1[1]);
    return [p[0] + nx * d * k, p[1] + ny * d * k];
  });
}
function distToPoly(x, y, poly) {
  let best = 1e9; const n = poly.length;
  for (let i = 0; i < n; i++) {
    const a = poly[i], b = poly[(i + 1) % n];
    const dx = b[0] - a[0], dy = b[1] - a[1];
    let t = ((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy || 1); t = Math.max(0, Math.min(1, t));
    const d = Math.hypot(x - (a[0] + dx * t), y - (a[1] + dy * t)); if (d < best) best = d;
  }
  return best;
}
function colExtent(x, poly) {
  const ys = []; const n = poly.length;
  for (let i = 0; i < n; i++) {
    const a = poly[i], b = poly[(i + 1) % n];
    if ((a[0] <= x && b[0] > x) || (b[0] <= x && a[0] > x)) ys.push(a[1] + (b[1] - a[1]) * (x - a[0]) / (b[0] - a[0]));
  }
  if (ys.length < 2) return null;
  return [Math.min(...ys), Math.max(...ys)];
}
const sstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/* ---------- procedural textures ---------- */
function ropeTexture() {
  const c = document.createElement('canvas'); c.width = 128; c.height = 64;
  const g = c.getContext('2d'); g.fillStyle = '#cdb88c'; g.fillRect(0, 0, 128, 64);
  for (let i = -64; i < 160; i += 16) {
    g.strokeStyle = 'rgba(110,88,50,.55)'; g.lineWidth = 3; g.beginPath(); g.moveTo(i, 64); g.lineTo(i + 40, 0); g.stroke();
    g.strokeStyle = 'rgba(245,232,200,.7)'; g.lineWidth = 3; g.beginPath(); g.moveTo(i + 8, 64); g.lineTo(i + 48, 0); g.stroke();
  }
  g.strokeStyle = 'rgba(80,60,30,.35)'; g.lineWidth = 1; g.beginPath(); g.moveTo(0, 32); g.lineTo(128, 32); g.stroke();
  const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace;
  t.repeat.set(1 / cm(2.7), 1 / cm(1.0)); return t;
}
function shadowTexture(poly) {
  const xs = poly.map(p => p[0]), ys = poly.map(p => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const m = 90, w = x1 - x0 + 2 * m, h = y1 - y0 + 2 * m, k = 0.5;
  const c = document.createElement('canvas'); c.width = Math.round(w * k); c.height = Math.round(h * k);
  const g = c.getContext('2d'); g.shadowColor = 'rgba(0,0,0,.6)'; g.shadowBlur = 22; g.shadowOffsetX = 4000;
  g.fillStyle = '#000'; g.beginPath();
  poly.forEach((p, i) => { const X = (p[0] - x0 + m) * k - 4000, Y = (y1 - p[1] + m) * k; i ? g.lineTo(X, Y) : g.moveTo(X, Y); });
  g.closePath(); g.fill();
  const t = new THREE.CanvasTexture(c);
  return { t, x0: x0 - m, y0: y0 - m, w, h };
}

/* ---------- the shoe ---------- */
// side: 'R' | 'L'. data: json from prep.py
export function buildShoe(side, data) {
  const sd = data[side];
  const tx = sd.tex;
  const photo = new THREE.TextureLoader().load(sd.jpg);
  photo.colorSpace = THREE.SRGBColorSpace; photo.anisotropy = 4;
  const rope = ropeTexture();

  let C = smooth(resample(sd.contour, 200), 3);
  // product-photo uv: pixel -> (x-x0)/w, (y-y0)/h  (texture is stored rotated, toe up)
  const photoUV = (x, y) => [(x - tx.x0) / tx.w, (y - tx.y0) / tx.h];

  const mPhoto = new THREE.MeshStandardMaterial({ map: photo, roughness: 1, metalness: 0 });
  const mSuede = new THREE.MeshStandardMaterial({ color: 0x9a845c, roughness: 1 });
  const mRope = new THREE.MeshStandardMaterial({ map: rope, roughness: 1 });
  const mGum = new THREE.MeshStandardMaterial({ color: 0xc4cbbd, roughness: .55 });

  const group = new THREE.Group();
  const shape = pts => new THREE.Shape(pts.map(p => new THREE.Vector2(p[0], p[1])));
  const remapCaps = geo => {
    const uv = geo.attributes.uv, pos = geo.attributes.position;
    const g0 = geo.groups.find(g => g.materialIndex === 0);
    const idx = geo.index; // extrude geometry is non-indexed
    const a = g0.start, b = g0.start + g0.count;
    for (let i = a; i < b; i++) { const [u, v] = photoUV(pos.getX(i), pos.getY(i)); uv.setXY(i, u, v); }
    uv.needsUpdate = true;
  };

  // 1. gum outsole
  const sole = new THREE.ExtrudeGeometry(shape(inset(C, 5)), { depth: cm(0.5), bevelEnabled: false, curveSegments: 1 });
  group.add(new THREE.Mesh(sole, mGum));

  // 2. rope band, top cap = photographed insole
  const band = new THREE.ExtrudeGeometry(shape(inset(C, 1)), { depth: cm(1.0), bevelEnabled: false, curveSegments: 1 });
  band.translate(0, 0, cm(0.5)); remapCaps(band);
  group.add(new THREE.Mesh(band, [mPhoto, mRope]));
  const base = cm(1.5);

  // 3. suede upper (vamp) as a height-field on a grid that follows the vamp line
  const vampR = data.vampR.map(p => [p[0], p[1]]).sort((a, b) => a[0] - b[0]);
  const vamp = side === 'R' ? vampR : vampR.map(p => [-p[0], p[1]]).sort((a, b) => a[0] - b[0]);
  const yv = x => {
    if (x <= vamp[0][0]) return vamp[0][1]; if (x >= vamp[vamp.length - 1][0]) return vamp[vamp.length - 1][1];
    for (let i = 0; i < vamp.length - 1; i++) if (x <= vamp[i + 1][0]) { const t = (x - vamp[i][0]) / (vamp[i + 1][0] - vamp[i][0]); return vamp[i][1] + t * (vamp[i + 1][1] - vamp[i][1]); }
  };
  const U = inset(C, 17);
  const xs = U.map(p => p[0]), xmin = Math.min(...xs) + .5, xmax = Math.max(...xs) - .5;
  const ytoe = Math.max(...U.map(p => p[1]));
  const NC = 110, NR = 46, pos = [], uvs = [], ind = [], wallTop = [];
  for (let i = 0; i <= NC; i++) {
    const x = (xmin + xmax) / 2 - (xmax - xmin) / 2 * Math.cos(Math.PI * i / NC);
    const ext = colExtent(x, U); const v0 = yv(x);
    let valid = !!ext && ext[1] > v0 + 4;
    const s0 = valid ? Math.max(ext[0], v0) : 0, s1 = valid ? ext[1] : 0;
    wallTop.push(valid && v0 >= ext[0] ? { x, y: v0, z: 0, i } : null);
    for (let j = 0; j <= NR; j++) {
      const v = .5 - .5 * Math.cos(Math.PI * j / NR);
      const y = s0 + (s1 - s0) * v;
      const d = valid ? distToPoly(x, y, U) : 0;
      const e = Math.min(1, d / cm(2.1)), r = Math.sqrt(Math.max(0, 1 - (1 - e) * (1 - e)));
      const t = Math.min(1, Math.max(0, (y - v0) / Math.max(1, ytoe - v0)));
      const H = cm(3.3 - 1.45 * Math.pow(t, .8));
      const strap = cm(0.3) * (1 - sstep(cm(2.0), cm(2.7), y - v0)) * Math.min(1, r * 3);
      const z = base + H * r + strap;
      pos.push(x, y, z); const [u, vv] = photoUV(x, y); uvs.push(u, vv);
      if (j === 0 && wallTop[i]) wallTop[i].z = z;
    }
  }
  for (let i = 0; i < NC; i++) for (let j = 0; j < NR; j++) {
    const a = i * (NR + 1) + j, b = (i + 1) * (NR + 1) + j, c = b + 1, d = a + 1;
    ind.push(a, b, c, a, c, d);
  }
  const up = new THREE.BufferGeometry();
  up.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  up.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  up.setIndex(ind); up.computeVertexNormals();
  group.add(new THREE.Mesh(up, mPhoto));
  // vertical wall along the vamp edge
  const wp = [], wi = [];
  for (let i = 0; i < NC; i++) {
    const A = wallTop[i], B = wallTop[i + 1]; if (!A || !B) continue;
    const k = wp.length / 3;
    wp.push(A.x, A.y, A.z, B.x, B.y, B.z, B.x, B.y, base, A.x, A.y, base);
    wi.push(k, k + 2, k + 1, k, k + 3, k + 2);
  }
  const wall = new THREE.BufferGeometry();
  wall.setAttribute('position', new THREE.Float32BufferAttribute(wp, 3)); wall.setIndex(wi); wall.computeVertexNormals();
  group.add(new THREE.Mesh(wall, new THREE.MeshStandardMaterial({ color: 0xa28b62, roughness: 1, side: THREE.DoubleSide })));

  // 4. soft contact shadow on the floor
  const sh = shadowTexture(C);
  const sm = new THREE.Mesh(new THREE.PlaneGeometry(sh.w, sh.h),
    new THREE.MeshBasicMaterial({ map: sh.t, transparent: true, depthWrite: false, opacity: .85 }));
  sm.position.set(sh.x0 + sh.w / 2 + 6, sh.y0 + sh.h / 2 - 8, -1); sm.renderOrder = -1;
  group.add(sm);
  group.userData.shadow = sm;

  group.userData.vamp = vamp;
  group.userData.length = Math.max(...C.map(p => p[1])) - Math.min(...C.map(p => p[1]));
  return group;
}

export function addLights(scene) {
  scene.add(new THREE.AmbientLight(0xffffff, 1.55));
  const d = new THREE.DirectionalLight(0xffffff, 1.1); d.position.set(-300, 500, 900); scene.add(d);
}
