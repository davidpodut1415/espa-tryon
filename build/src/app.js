import * as THREE from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import data from '../shoe_data.json';
import { buildShoe, addLights, PXCM, SOLE_CM } from './shoe.js';
import { FootTracker, footLenCm } from './tracker.js';

const $ = id => document.getElementById(id);
const stage = $('stage'), cvVid = $('cv-vid'), cvGl = $('cv-gl'), cvCut = $('cv-cut'), cvDbg = $('cv-dbg');
const ctxVid = cvVid.getContext('2d'), ctxCut = cvCut.getContext('2d'), ctxDbg = cvDbg.getContext('2d');
const proc = document.createElement('canvas'), pctx = proc.getContext('2d', { willReadFrequently: true });
const maskC = document.createElement('canvas'), mctx = maskC.getContext('2d');
const cutTmp = document.createElement('canvas'), ttx = cutTmp.getContext('2d');
const PROC_W = 160;

let W = 0, H = 0, DPR = 1, state = 'idle', source = null, calibLeft = 0, lastProc = 0;
const tracker = new FootTracker();
let eu = 43, fine = 1, debug = false, swap = false, last = null;

/* ---------- three ---------- */
const renderer = new THREE.WebGLRenderer({ canvas: cvGl, alpha: true, antialias: true, preserveDrawingBuffer: true });
renderer.outputColorSpace = THREE.SRGBColorSpace;
const scene = new THREE.Scene(); addLights(scene);
const camera = new THREE.PerspectiveCamera(45, 1, 1, 5000);
const shoes = { L: buildShoe('L', data), R: buildShoe('R', data) };
for (const k of 'LR') { shoes[k].visible = false; scene.add(shoes[k]); }

function layout() {
  const r = stage.getBoundingClientRect(); W = Math.round(r.width); H = Math.round(r.height); DPR = Math.min(2, window.devicePixelRatio || 1);
  for (const c of [cvVid, cvGl, cvCut, cvDbg]) { c.width = W * DPR; c.height = H * DPR; c.style.width = W + 'px'; c.style.height = H + 'px'; }
  renderer.setPixelRatio(DPR); renderer.setSize(W, H, false);
  camera.aspect = W / H; camera.position.set(0, 0, (H / 2) / Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)));
  camera.lookAt(0, 0, 0); camera.updateProjectionMatrix();
  proc.width = PROC_W; proc.height = Math.max(40, Math.round(PROC_W * H / W)); tracker.resize(proc.width, proc.height);
  maskC.width = proc.width; maskC.height = proc.height;
  if (state === 'live' || state === 'calib') startCalib();   // geometry changed: floor model is stale
}
function drawCover(ctx, el, w, h) {
  const sw = el.videoWidth || el.naturalWidth || el.width, sh = el.videoHeight || el.naturalHeight || el.height;
  if (!sw) return; const s = Math.max(w / sw, h / sh), dw = sw * s, dh = sh * s;
  ctx.drawImage(el, (w - dw) / 2, (h - dh) / 2, dw, dh);
}

/* ---------- sources ---------- */
function setStatus(t, cls = '') { const s = $('status'); s.textContent = t; s.className = cls; s.style.display = t ? '' : 'none'; }
async function startCamera() {
  stopSource();
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
    const v = document.createElement('video'); v.playsInline = true; v.muted = true; v.srcObject = stream; await v.play();
    source = { kind: 'camera', el: v, stop: () => stream.getTracks().forEach(t => t.stop()) };
    $('intro').style.display = 'none'; startCalib(true);
  } catch (e) {
    setStatus('Camera unavailable here (' + (e.name || e.message) + '). Use HTTPS/localhost on your phone, or try photos / sample below.', 'warn');
    $('intro').style.display = '';
  }
}
function stopSource() { if (source && source.stop) source.stop(); source = null; state = 'idle'; }
function loadImg(file) { return new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = URL.createObjectURL(file); }); }
function useStatic(floor, feet, label) {
  stopSource(); source = { kind: 'static', floor, feet, label }; $('intro').style.display = 'none'; startCalib(true);
}

/* ---------- calibration ---------- */
let countdown = 0, countT = 0;
function startCalib(withCountdown) {
  state = 'calib'; tracker.beginCalib(); calibLeft = 14; last = null; hideShoes();
  countdown = (withCountdown && source && source.kind === 'camera') ? 4 : 0; countT = performance.now();
  if (source && source.kind === 'camera') setStatus(countdown ? `Put the phone down pointing at the floor and step out of frame… ${countdown}` : 'Learning the floor — stay out of frame');
  else setStatus('Learning the floor…');
}
function frameFor(kind) { // element to analyse
  if (!source) return null; if (source.kind === 'camera') return source.el;
  return kind === 'floor' ? source.floor : source.feet;
}

/* ---------- tracks ---------- */
const trk = { L: null, R: null };
function ema(t, v, a) { return t + (v - t) * a; }
function updateTrack(side, f) {
  const t = trk[side];
  if (!t) { trk[side] = { ...f, dir: f.dir.slice(), tip: f.tip.slice(), miss: 0 }; return; }
  const sp = Math.hypot(f.tip[0] - t.tip[0], f.tip[1] - t.tip[1]); const a = Math.min(.85, .28 + sp * .06);
  t.tip = [ema(t.tip[0], f.tip[0], a), ema(t.tip[1], f.tip[1], a)];
  let dx = ema(t.dir[0], f.dir[0], a), dy = ema(t.dir[1], f.dir[1], a); const l = Math.hypot(dx, dy) || 1; t.dir = [dx / l, dy / l];
  t.ppc = ema(t.ppc, f.ppc, .12); t.miss = 0;
}
function assign(feet) {
  const seen = { L: null, R: null };
  if (feet.length === 2) {
    const d = feet[0].dir, left = [d[1], -d[0]];   // user's left on screen (back camera, not mirrored)
    const dot = (feet[0].c[0] - feet[1].c[0]) * left[0] + (feet[0].c[1] - feet[1].c[1]) * left[1];
    const [a, b] = dot > 0 ? [feet[0], feet[1]] : [feet[1], feet[0]];
    seen.L = swap ? b : a; seen.R = swap ? a : b;
  } else if (feet.length === 1) {
    const f = feet[0], left = [f.dir[1], -f.dir[0]];
    const side = ((f.c[0] - proc.width / 2) * left[0] + (f.c[1] - proc.height / 2) * left[1]) > 0 ? 'L' : 'R';
    seen[swap ? (side === 'L' ? 'R' : 'L') : side] = f;
  }
  for (const s of 'LR') { if (seen[s]) updateTrack(s, seen[s]); else if (trk[s] && ++trk[s].miss > 10) trk[s] = null; }
}

/* ---------- placing the shoes ---------- */
const place = [];
function placeShoes() {
  const k = W / proc.width;
  for (const s of 'LR') {
    const t = trk[s], g = shoes[s];
    if (!t || t.miss > 0 && t.miss > 6) { g.visible = false; place[s] = null; continue; }
    const ppc = t.ppc * k * fine, soleCm = footLenCm(eu) + 2.2;
    const sc = soleCm * ppc / g.userData.length;
    const f = [t.dir[0], -t.dir[1]];
    const tw = [t.tip[0] * k - W / 2, -(t.tip[1] * k - H / 2)];
    const over = 1.0 * ppc, half = soleCm * ppc / 2;
    const cx = tw[0] + f[0] * (over - half), cy = tw[1] + f[1] * (over - half);
    const th = Math.atan2(f[1], f[0]) - Math.PI / 2;
    g.position.set(cx, cy, 0); g.rotation.set(0, 0, th); g.scale.setScalar(sc); g.visible = true;
    place[s] = { cx, cy, th, sc };
  }
}
function hideShoes() { for (const s of 'LR') { shoes[s].visible = false; trk[s] = null; place[s] = null; } }

/* ---------- foot-in-shoe cutout: the real heel/ankle stays on top of the open back of the mule ---------- */
function drawCut() {
  ctxCut.setTransform(1, 0, 0, 1, 0, 0); ctxCut.clearRect(0, 0, cvCut.width, cvCut.height);
  if (state !== 'live' || !last) return;
  if (cutTmp.width !== cvCut.width) { cutTmp.width = cvCut.width; cutTmp.height = cvCut.height; }
  const id = mctx.createImageData(maskC.width, maskC.height), m = last.mask;
  for (let i = 0; i < m.length; i++) id.data[i * 4 + 3] = m[i] ? 255 : 0;
  mctx.putImageData(id, 0, 0);
  ttx.setTransform(1, 0, 0, 1, 0, 0); ttx.globalCompositeOperation = 'source-over'; ttx.clearRect(0, 0, cutTmp.width, cutTmp.height);
  ttx.setTransform(DPR, 0, 0, DPR, 0, 0);
  const el = source.kind === 'camera' ? source.el : source.feet; drawCover(ttx, el, W, H);
  ttx.globalCompositeOperation = 'destination-in'; ttx.imageSmoothingEnabled = true; ttx.drawImage(maskC, 0, 0, W, H);
  ttx.globalCompositeOperation = 'source-over';
  // clip per shoe: draw masked video through the rear half-plane of each shoe
  for (const s of 'LR') {
    const p = place[s]; if (!p) continue; const v = shoes[s].userData.vamp;
    ctxCut.save();
    ctxCut.setTransform(DPR * p.sc * Math.cos(p.th), -DPR * p.sc * Math.sin(p.th), -DPR * p.sc * Math.sin(p.th), -DPR * p.sc * Math.cos(p.th), DPR * (W / 2 + p.cx), DPR * (H / 2 - p.cy));
    ctxCut.beginPath(); ctxCut.moveTo(-420, -900); ctxCut.lineTo(-420, v[0][1]);
    for (const q of v) ctxCut.lineTo(q[0], q[1]);
    ctxCut.lineTo(420, v[v.length - 1][1]); ctxCut.lineTo(420, -900); ctxCut.closePath();
    ctxCut.setTransform(1, 0, 0, 1, 0, 0);
    // path was recorded in local units under the transform, so it is already in device space
    ctxCut.clip(); ctxCut.drawImage(cutTmp, 0, 0); ctxCut.restore();
  }
}

function drawDebug() {
  ctxDbg.setTransform(DPR, 0, 0, DPR, 0, 0); ctxDbg.clearRect(0, 0, W, H);
  if (!debug || !last) return;
  const k = W / proc.width; ctxDbg.fillStyle = 'rgba(0,220,255,.35)';
  const m = last.mask, pw = proc.width;
  for (let i = 0; i < m.length; i++) if (m[i]) ctxDbg.fillRect((i % pw) * k, ((i / pw) | 0) * k, k + .5, k + .5);
  for (const f of last.feet) {
    ctxDbg.strokeStyle = '#ff3b6b'; ctxDbg.lineWidth = 2; ctxDbg.beginPath();
    ctxDbg.moveTo(f.tip[0] * k, f.tip[1] * k); ctxDbg.lineTo((f.tip[0] - f.dir[0] * f.ppc * 12) * k, (f.tip[1] - f.dir[1] * f.ppc * 12) * k); ctxDbg.stroke();
    ctxDbg.fillStyle = '#ff3b6b'; ctxDbg.beginPath(); ctxDbg.arc(f.tip[0] * k, f.tip[1] * k, 4, 0, 7); ctxDbg.fill();
  }
}

/* ---------- main loop ---------- */
function tick(now) {
  requestAnimationFrame(tick);
  if (!source) { ctxVid.setTransform(1, 0, 0, 1, 0, 0); ctxVid.fillStyle = '#151311'; ctxVid.fillRect(0, 0, cvVid.width, cvVid.height); renderer.render(scene, camera); return; }
  ctxVid.setTransform(DPR, 0, 0, DPR, 0, 0);
  if (state === 'calib') {
    const el = frameFor('floor'); drawCover(ctxVid, el, W, H);
    if (source.kind === 'camera' && countdown > 0) {
      const left = Math.max(0, 4 - Math.floor((now - countT) / 1000));
      if (left !== countdown) { countdown = left; setStatus(left ? `Put the phone down pointing at the floor and step out of frame… ${left}` : 'Learning the floor — stay out of frame'); }
      if (left > 0) return;
    }
    pctx.drawImage(cvVid, 0, 0, cvVid.width, cvVid.height, 0, 0, proc.width, proc.height);
    tracker.addCalib(pctx.getImageData(0, 0, proc.width, proc.height).data);
    if (--calibLeft <= 0) { tracker.endCalib(); state = 'live'; setStatus(source.kind === 'camera' ? 'Step into frame' : '', 'ok'); }
    return;
  }
  if (state !== 'live') return;
  const el = frameFor('feet'); drawCover(ctxVid, el, W, H);
  if (now - lastProc > (source.kind === 'camera' ? 60 : 200)) {
    lastProc = now;
    pctx.drawImage(cvVid, 0, 0, cvVid.width, cvVid.height, 0, 0, proc.width, proc.height);
    last = tracker.process(pctx.getImageData(0, 0, proc.width, proc.height).data, eu);
    last.mask = last.mask.slice(); assign(last.feet);
    if (source.kind === 'camera') setStatus(last.feet.length ? '' : 'Step into frame', 'ok');
    else setStatus(last.feet.length ? '' : 'No feet found in this photo', last.feet.length ? 'ok' : 'warn');
  }
  if (!window.__freeze) placeShoes(); renderer.render(scene, camera); drawCut(); drawDebug();
}

/* ---------- ui ---------- */
$('btn-cam').onclick = startCamera;
$('btn-sample').onclick = async () => { const { floor, feet } = makeSample(); useStatic(floor, feet, 'sample'); };
let pf = null, pt = null;
const tryPhotos = () => { if (pf && pt) { useStatic(pf, pt, 'photos'); } };
$('in-floor').onchange = async e => { if (e.target.files[0]) { pf = await loadImg(e.target.files[0]); $('lab-floor').classList.add('done'); tryPhotos(); } };
$('in-feet').onchange = async e => { if (e.target.files[0]) { pt = await loadImg(e.target.files[0]); $('lab-feet').classList.add('done'); tryPhotos(); } };
$('sz').onchange = e => { eu = +e.target.value; };
$('fine').oninput = e => { fine = +e.target.value; };
$('dbg').onchange = e => { debug = e.target.checked; };
$('swap').onclick = () => { swap = !swap; trk.L = trk.R = null; };
$('recal').onclick = () => { if (source) startCalib(true); };
$('menu').onclick = () => { stopSource(); hideShoes(); $('intro').style.display = ''; setStatus(''); ctxDbg.clearRect(0, 0, cvDbg.width, cvDbg.height); ctxCut.clearRect(0, 0, cvCut.width, cvCut.height); };
$('glb').onclick = exportGLB;
window.addEventListener('resize', layout);

/* ---------- sample scene (no camera needed) ---------- */
function makeSample() {
  const w = 540, h = 960, mk = () => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };
  const floor = mk(), fg = floor.getContext('2d');
  fg.fillStyle = '#b79a76'; fg.fillRect(0, 0, w, h);
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let x = 0; x < w; x += 90) { fg.fillStyle = 'rgba(60,40,20,.35)'; fg.fillRect(x, 0, 2, h); }
  for (let i = 0; i < 1800; i++) { fg.fillStyle = `rgba(${rnd() < .5 ? '255,235,200' : '70,45,20'},${.05 + rnd() * .08})`; fg.fillRect(rnd() * w, rnd() * h, 1 + rnd() * 3, 14 + rnd() * 50); }
  const feet = mk(), g = feet.getContext('2d'); g.drawImage(floor, 0, 0);
  const prof = [[0, 0], [.02, .26], [.06, .42], [.12, .485], [.25, .5], [.45, .43], [.6, .38], [.8, .35], [1, .34]];
  const half = (t, Lp) => { for (let i = 0; i < prof.length - 1; i++) if (t <= prof[i + 1][0]) { const u = (t - prof[i][0]) / (prof[i + 1][0] - prof[i][0]); return (prof[i][1] + u * (prof[i + 1][1] - prof[i][1])) * .37 * Lp; } return prof[prof.length - 1][1] * .37 * Lp; };
  const foot = (tx, ty, ang, Lp) => {
    g.save(); g.translate(tx, ty); g.rotate(ang);            // local +y points back toward the leg; toe tip at origin
    const sk = g.createLinearGradient(-Lp * .2, 0, Lp * .2, 0); sk.addColorStop(0, '#c98f72'); sk.addColorStop(.5, '#e0a98a'); sk.addColorStop(1, '#c58a6c');
    g.shadowColor = 'rgba(0,0,0,.3)'; g.shadowBlur = 14; g.shadowOffsetY = 5; g.fillStyle = sk; g.beginPath();
    const N = 40; for (let i = 0; i <= N; i++) g.lineTo(half(i / N, Lp), i / N * Lp);
    g.lineTo(.16 * Lp, Lp); g.lineTo(.16 * Lp, Lp * 4); g.lineTo(-.16 * Lp, Lp * 4); g.lineTo(-.16 * Lp, Lp);
    for (let i = N; i >= 0; i--) g.lineTo(-half(i / N, Lp), i / N * Lp);
    g.closePath(); g.fill(); g.shadowColor = 'transparent';
    g.strokeStyle = 'rgba(120,70,50,.35)'; g.lineWidth = 1.5; for (let i = -2; i <= 2; i++) { g.beginPath(); g.moveTo(i * .035 * Lp, .02 * Lp); g.lineTo(i * .04 * Lp, .09 * Lp); g.stroke(); }
    g.restore();
  };
  const Lp = 250;
  foot(w * .35, h * .36, .06, Lp); foot(w * .66, h * .38, -.05, Lp);
  return { floor, feet };
}

/* ---------- GLB export ---------- */
async function exportGLB() {
  const s = new THREE.Scene(); addLights(s);
  const k = 1 / PXCM / 100;   // model px -> metres
  const grp = new THREE.Group();
  for (const side of 'LR') {
    const sh = buildShoe(side, data); sh.userData.shadow.visible = false; sh.remove(sh.userData.shadow);
    sh.scale.setScalar(k); sh.position.set(side === 'L' ? -0.08 : 0.08, 0, 0); sh.name = 'Shoe_' + side; grp.add(sh);
  }
  grp.name = 'Espadrilles_VostoBabySilkFaggio'; grp.rotation.x = -Math.PI / 2; s.add(grp);
  await new Promise(r => setTimeout(r, 300));
  const buf = await new GLTFExporter().parseAsync(s, { binary: true, onlyVisible: false });
  const url = URL.createObjectURL(new Blob([buf], { type: 'model/gltf-binary' }));
  const a = document.createElement('a'); a.href = url; a.download = 'vosto-baby-silk-faggio.glb'; a.click();
  return buf;
}
window.__exportGLB = async () => { const b = await exportGLB(); const u = new Uint8Array(b); let s = ''; for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode.apply(null, u.subarray(i, i + 8192)); return btoa(s); };
window.__dbg = { camera, renderer, get state() { return state; }, get last() { return last; }, trk, shoes, scene };

layout(); requestAnimationFrame(tick);
