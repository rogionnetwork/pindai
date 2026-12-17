'use strict';
{
const $ = s => document.querySelector(s);
const MAXSRC = 3000, MAXOUT = 2400;

/* ---------------- storage (IndexedDB) ---------------- */
let idb;
const openDB = () => new Promise((res, rej) => {
  const r = indexedDB.open('pindai', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('docs', { keyPath: 'id' });
  r.onsuccess = () => { idb = r.result; res(); };
  r.onerror = () => rej(r.error);
});
const req = (mode, fn) => new Promise((res, rej) => {
  const r = fn(idb.transaction('docs', mode).objectStore('docs'));
  r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
});
const dbAll = () => req('readonly', s => s.getAll());
const dbGet = id => req('readonly', s => s.get(id));
const dbPut = d => req('readwrite', s => s.put(d));
const dbDel = id => req('readwrite', s => s.delete(id));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

/* ---------------- small UI helpers ---------------- */
let toastT;
function toast(t) { const e = $('#toast'); e.textContent = t; e.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => e.classList.remove('on'), 2200); }
function busy(on, t) { $('#busy').classList.toggle('on', on); $('#busyTxt').textContent = t || 'Memproses…'; }
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ico = n => `<svg class="i"><use href="#i-${n}"/></svg>`;
/* dialogs live on their own history entry, so the phone's back button closes them */
let dlgOpen = false, dlgBack = null, popWait = null;
function openDlg(onBack) {
  $('#mask').classList.add('on');
  dlgBack = onBack || null;
  if (!dlgOpen) { dlgOpen = true; history.pushState({ ...(history.state || {}), dlg: 1 }, ''); }
}
// close from inside the app: drop the dialog's history entry, resolve once that is done
function closeDlg() {
  $('#mask').classList.remove('on');
  dlgBack = null;
  if (!dlgOpen) return Promise.resolve();
  dlgOpen = false;
  return new Promise(r => { popWait = r; history.back(); });
}
$('#mask').addEventListener('click', e => { if (e.target.id === 'mask') { const f = dlgBack; closeDlg().then(() => f && f()); } });
function sheet(title, items) {
  $('#dlg').className = 'dlg sheet';
  $('#dlg').innerHTML = `<h3>${esc(title)}</h3>` + items.map((it, i) => `<button data-i="${i}" class="${it.del ? 'del' : ''}">${ico(it.icon)}${esc(it.label)}</button>`).join('');
  $('#dlg').querySelectorAll('button').forEach(b => b.onclick = () => { closeDlg().then(() => items[+b.dataset.i].fn()); });
  openDlg();
}
function ask(title, msg, okLabel, danger) {
  return new Promise(res => {
    $('#dlg').className = 'dlg';
    $('#dlg').innerHTML = `<h3>${esc(title)}</h3><p>${esc(msg)}</p><div class="row"><button class="ghost" id="aN">Batal</button><button class="btn" id="aY" style="${danger ? 'background:var(--red)' : ''}">${esc(okLabel)}</button></div>`;
    $('#aN').onclick = () => { closeDlg().then(() => res(false)); };
    $('#aY').onclick = () => { closeDlg().then(() => res(true)); };
    openDlg(() => res(false));
  });
}
function promptName(title, val) {
  return new Promise(res => {
    $('#dlg').className = 'dlg';
    $('#dlg').innerHTML = `<h3>${esc(title)}</h3><form id="pf"><input id="pIn" maxlength="80"><div class="row"><button type="button" class="ghost" id="pN">Batal</button><button class="btn">Simpan</button></div></form>`;
    const inp = $('#pIn'); inp.value = val;
    $('#pN').onclick = () => { closeDlg().then(() => res(null)); };
    $('#pf').onsubmit = e => { e.preventDefault(); const v = inp.value.trim() || val; closeDlg().then(() => res(v)); };
    openDlg(() => res(null)); setTimeout(() => { inp.focus(); inp.select(); }, 50);
  });
}

/* ---------------- navigation (works with Android back button) ---------------- */
let cur = 'home', flow = 0, pendingOpen = null;
function show(s) {
  if (cur === 'cam' && s !== 'cam') stopCam();
  document.querySelectorAll('.scr').forEach(e => e.hidden = e.id !== s);
  cur = s;
}
function go(s) { history.pushState({ s }, ''); show(s); }
function endFlow() { const n = flow; flow = 0; if (n) history.go(-n); else onPop({ state: history.state }); }
function onPop(e) {
  if (popWait) { const r = popWait; popWait = null; r(); return; }          // we closed a dialog ourselves
  if (dlgOpen) { dlgOpen = false; $('#mask').classList.remove('on'); const f = dlgBack; dlgBack = null; if (f) f(); return; } // back closed it
  const s = (e.state && e.state.s) || 'home';
  if ((hSel || pSel) && !(e.state && e.state.sel) && s === cur) { hSel = pSel = null; if (cur === 'home') renderHome(); else renderDoc(); return; }
  hSel = pSel = null;
  if (s === 'home' && pendingOpen) { const id = pendingOpen; pendingOpen = null; show('home'); renderHome(); openDoc(id); return; }
  if (flow > 0 && ['cam', 'crop', 'edit'].includes(cur)) flow--;
  show(s);
  if (s === 'home') renderHome();
  if (s === 'doc') renderDoc();
  if (s === 'view') renderView();
  if (s === 'cam') startCam();
}
window.addEventListener('popstate', onPop);
document.addEventListener('click', e => { if (e.target.closest('.bk')) history.back(); });
history.replaceState({ s: 'home' }, '');

/* ---------------- image helpers ---------------- */
function canvas(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; }
const toBlob = (c, q = 0.88) => new Promise(r => c.toBlob(r, 'image/jpeg', q));
async function loadBitmap(blob) {
  try { return await createImageBitmap(blob, { imageOrientation: 'from-image' }); }
  catch (_) {
    const url = URL.createObjectURL(blob);
    const im = new Image(); im.src = url; await im.decode(); URL.revokeObjectURL(url); return im;
  }
}
// draw any source into a canvas no bigger than max on its long side
function fit(src, max) {
  const W = src.width || src.videoWidth, H = src.height || src.videoHeight;
  const s = Math.min(1, max / Math.max(W, H));
  const c = canvas(Math.round(W * s), Math.round(H * s));
  const x = c.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(src, 0, 0, c.width, c.height);
  return c;
}
function rotate(c, n) {
  n = ((n % 4) + 4) % 4; if (!n) return c;
  const o = n % 2 ? canvas(c.height, c.width) : canvas(c.width, c.height);
  const x = o.getContext('2d'); x.translate(o.width / 2, o.height / 2); x.rotate(n * Math.PI / 2); x.drawImage(c, -c.width / 2, -c.height / 2);
  return o;
}

/* ---------------- document edge detection ---------------- */
// Downscale, blur, try several brightness thresholds; for each, fill holes and keep the
// component that looks most like a sheet (big, rectangular, not touching the frame).
// Then each side is pulled onto the strongest straight edge nearby.
function detect(src, refine = true) {
  const W = src.width || src.videoWidth, H = src.height || src.videoHeight;
  if (!W || !H) return null;
  if (src.getContext) { const q = detectLines(src); if (q) return refine ? refineQuad(src, q) : q; }
  const s = Math.min(1, 360 / Math.max(W, H)), w = Math.max(8, Math.round(W * s)), h = Math.max(8, Math.round(H * s));
  const c = canvas(w, h), x = c.getContext('2d', { willReadFrequently: true });
  x.filter = 'blur(2px)'; x.drawImage(src, 0, 0, w, h);
  const d = x.getImageData(0, 0, w, h).data, n = w * h, g = new Uint8Array(n), hist = new Uint32Array(256);
  for (let i = 0; i < n; i++) { const v = (d[i * 4] * 77 + d[i * 4 + 1] * 150 + d[i * 4 + 2] * 29) >> 8; g[i] = v; hist[v]++; }
  let sum = 0; for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sB = 0, wB = 0, best = 0, t = 128;
  for (let i = 0; i < 256; i++) {
    wB += hist[i]; if (!wB) continue; const wF = n - wB; if (!wF) break;
    sB += i * hist[i]; const mB = sB / wB, mF = (sum - sB) / wF, v = wB * wF * (mB - mF) ** 2;
    if (v > best) { best = v; t = i; }
  }
  let acc = 0, p97 = 255; for (let i = 0; i < 256; i++) { acc += hist[i]; if (acc >= n * 0.97) { p97 = i; break; } }
  const ths = [t]; for (const f of [0.25, 0.5, 0.75]) { const v = Math.round(t + (p97 - t) * f); if (v > ths[ths.length - 1] + 3) ths.push(v); }
  const out = new Uint8Array(n), lab = new Int32Array(n), stack = new Int32Array(n);
  let bestQ = null, bestSc = 0;
  for (const th of ths) {
    // outside = dark pixels reachable from the frame; everything else is sheet (holes filled)
    out.fill(0); let sp = 0;
    const seed = i => { if (!out[i] && g[i] <= th) { out[i] = 1; stack[sp++] = i; } };
    for (let X = 0; X < w; X++) { seed(X); seed((h - 1) * w + X); }
    for (let y = 0; y < h; y++) { seed(y * w); seed(y * w + w - 1); }
    while (sp) {
      const p = stack[--sp], px = p % w;
      if (px > 0) seed(p - 1); if (px < w - 1) seed(p + 1); if (p >= w) seed(p - w); if (p < n - w) seed(p + w);
    }
    lab.fill(0); let cur = 0;
    for (let i = 0; i < n; i++) {
      if (out[i] || lab[i]) continue;
      cur++; sp = 0; stack[sp++] = i; lab[i] = cur;
      let area = 0, edge = 0, a = Infinity, b = -Infinity, cc = -Infinity, dd = Infinity, tl, tr, br, bl;
      while (sp) {
        const p = stack[--sp], px = p % w, py = (p / w) | 0; area++;
        if (px === 0 || py === 0 || px === w - 1 || py === h - 1) edge++;
        const s1 = px + py, s2 = px - py;
        if (s1 < a) { a = s1; tl = [px, py]; } if (s1 > b) { b = s1; br = [px, py]; }
        if (s2 > cc) { cc = s2; tr = [px, py]; } if (s2 < dd) { dd = s2; bl = [px, py]; }
        if (px > 0 && !out[p - 1] && !lab[p - 1]) { lab[p - 1] = cur; stack[sp++] = p - 1; }
        if (px < w - 1 && !out[p + 1] && !lab[p + 1]) { lab[p + 1] = cur; stack[sp++] = p + 1; }
        if (py > 0 && !out[p - w] && !lab[p - w]) { lab[p - w] = cur; stack[sp++] = p - w; }
        if (py < h - 1 && !out[p + w] && !lab[p + w]) { lab[p + w] = cur; stack[sp++] = p + w; }
      }
      if (area < n * 0.06 || area > n * 0.97) continue;
      const q = [tl, tr, br, bl].map(p => ({ x: p[0] + 0.5, y: p[1] + 0.5 }));
      const qa = polyArea(q); if (qa < n * 0.06) continue;
      const rect = Math.min(1, area / qa); if (rect < 0.8) continue;
      let sc = area * rect ** 4;
      if (edge > (w + h) * 0.15) sc *= 0.35; // spills over the frame: probably background
      if (sc > bestSc) { bestSc = sc; bestQ = q; }
    }
  }
  if (!bestQ) return null;
  let q = bestQ.map(p => ({ x: p.x / s, y: p.y / s }));
  if (refine && src.getContext) q = refineQuad(src, q);
  return polyArea(q) > W * H * 0.06 ? q : null;
}
// Line-based detection (works when the sheet is as bright as what it lies on, e.g. white tiles):
// Hough transform of the edge map keeps edge polarity, so a sheet's border (one step edge) is told
// apart from grout or table lines (dark line = two opposite edges). Every top/bottom/left/right
// combination of strong lines is scored by how fully each side lies on an edge and whether all
// four sides have the same inside-vs-outside contrast.
function detectLines(src) {
  const E = edgeMapOf(src), { w, h, gx, gy, g } = E, NT = 360, diag = Math.hypot(w, h), RS = 2, NR = Math.ceil(2 * diag / RS) + 2;
  const cs = new Float32Array(NT), sn = new Float32Array(NT);
  for (let i = 0; i < NT; i++) { cs[i] = Math.cos(i * 2 * Math.PI / NT); sn[i] = Math.sin(i * 2 * Math.PI / NT); }
  const acc = new Float32Array(NT * NR);
  for (let y = 2; y < h - 2; y++) for (let x = 2; x < w - 2; x++) {
    const i = y * w + x, ax = gx[i], ay = gy[i], m = Math.hypot(ax, ay); if (m < 4) continue;
    const b = Math.round((Math.atan2(ay, ax) + 2 * Math.PI) % (2 * Math.PI) / (2 * Math.PI) * NT), wv = Math.min(m, 60);
    for (let d = -2; d <= 2; d++) {
      const ti = (b + d + NT) % NT, r = Math.round((x * cs[ti] + y * sn[ti] + diag) / RS);
      acc[ti * NR + r] += wv;
    }
  }
  // peaks
  const peaks = [], minV = 12 * Math.min(w, h) * 0.12;
  for (let ti = 0; ti < NT; ti++) for (let r = 1; r < NR - 1; r++) {
    const v = acc[ti * NR + r]; if (v < minV) continue;
    let ok = true;
    for (let dt = -2; dt <= 2 && ok; dt++) for (let dr = -3; dr <= 3; dr++) {
      if (!dt && !dr) continue; const tj = (ti + dt + NT) % NT, rj = r + dr; if (rj < 0 || rj >= NR) continue;
      const u = acc[tj * NR + rj]; if (u > v || (u === v && (dt < 0 || (dt === 0 && dr < 0)))) { ok = false; break; }
    }
    if (ok) peaks.push({ ti, r: r * RS - diag, v });
  }
  peaks.sort((a, b) => b.v - a.v);
  const Hs = [], Vs = [];
  for (const p of peaks.slice(0, 120)) {
    const L = { c: cs[p.ti], s: sn[p.ti], r: p.r };
    if (Math.abs(L.s) >= Math.abs(L.c)) { L.m = (L.r - w / 2 * L.c) / L.s; if (Hs.length < 32) Hs.push(L); }
    else { L.m = (L.r - h / 2 * L.s) / L.c; if (Vs.length < 32) Vs.push(L); }
  }
  const X = (A, B) => { const d = A.c * B.s - A.s * B.c; if (Math.abs(d) < 1e-6) return null; return { x: (A.r * B.s - A.s * B.r) / d, y: (A.c * B.r - A.r * B.c) / d }; };
  const inside = p => p && p.x > -w * 0.03 && p.x < w * 1.03 && p.y > -h * 0.03 && p.y < h * 1.03;
  const gray = (x, y) => { x = Math.round(x); y = Math.round(y); return x < 0 || y < 0 || x >= w || y >= h ? NaN : g[y * w + x]; };
  const toSrc = p => ({ x: p.x / E.k, y: p.y / E.k });
  const sideCache = new Map();
  const side = (a, b, cx, cy, key) => {
    if (sideCache.has(key)) return sideCache.get(key);
    const ls = lineScore(E, toSrc(a), toSrc(b), 2.5, 2);
    const L = Math.hypot(b.x - a.x, b.y - a.y) || 1; let nx = -(b.y - a.y) / L, ny = (b.x - a.x) / L;
    const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2; if ((cx - mx) * nx + (cy - my) * ny < 0) { nx = -nx; ny = -ny; }
    let si = 0, so = 0, n = 0, thin = 0;
    for (let k = 1; k < 24; k++) {
      const t = k / 24, px = a.x + (b.x - a.x) * t, py = a.y + (b.y - a.y) * t;
      const vi = gray(px + nx * 5, py + ny * 5), vo = gray(px - nx * 5, py - ny * 5);
      if (vi !== vi || vo !== vo) continue;
      si += vi; so += vo; n++;
      // a printed/grout line: the middle is darker than both sides
      let vc = 255; for (let o = -2; o <= 2; o++) { const v = gray(px + nx * o, py + ny * o); if (v < vc) vc = v; }
      if (vc < Math.min(vi, vo) - 8) thin++;
    }
    const r = { ls, diff: n > 4 ? (si - so) / n : 0, thin: n ? thin / n : 1 };
    sideCache.set(key, r); return r;
  };
  let best = null, bs = 0;
  for (let i = 0; i < Hs.length; i++) for (let j = 0; j < Hs.length; j++) {
    const T = Hs[i], B = Hs[j]; if (B.m - T.m < h * 0.15) continue;
    for (let k = 0; k < Vs.length; k++) for (let l = 0; l < Vs.length; l++) {
      const Lf = Vs[k], Rt = Vs[l]; if (Rt.m - Lf.m < w * 0.15) continue;
      const q = [X(T, Lf), X(T, Rt), X(B, Rt), X(B, Lf)];
      if (!q.every(inside)) continue;
      const area = polyArea(q); if (area < w * h * 0.08) continue;
      let sg = 0; for (let m = 0; m < 4; m++) { const a = q[m], b = q[(m + 1) % 4], c = q[(m + 2) % 4]; const cr = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x); if (!sg) sg = Math.sign(cr); else if (Math.sign(cr) !== sg) { sg = 0; break; } }
      if (!sg) continue;
      const cx = (q[0].x + q[1].x + q[2].x + q[3].x) / 4, cy = (q[0].y + q[1].y + q[2].y + q[3].y) / 4;
      const S = [side(q[0], q[1], cx, cy, `t${i},${k},${l}`), side(q[1], q[2], cx, cy, `r${l},${i},${j}`), side(q[2], q[3], cx, cy, `b${j},${k},${l}`), side(q[3], q[0], cx, cy, `l${k},${i},${j}`)];
      const mn = Math.min(...S.map(s => s.ls)); if (mn < 2) continue;
      // each side must be a step (inside clearly brighter or darker than outside), not a thin printed/grout line
      const step = s => Math.abs(s.diff) >= Math.max(2, 0.35 * s.ls) && s.thin < 0.2;
      if (!S.every(step)) continue;
      const sc = (S.reduce((t, s) => t + s.ls, 0) + 2 * mn) * (0.25 + 0.75 * Math.min(1, area / (w * h * 0.3)));
      if (sc > bs) { bs = sc; best = q; }
    }
  }
  if (!best || bs < 15) return null;
  return best.map(p => ({ x: Math.min(src.width, Math.max(0, p.x / E.k)), y: Math.min(src.height, Math.max(0, p.y / E.k)) }));
}
// pull every side of q onto the strongest straight edge near it (each end may move on its own),
// then put the corners where the refined sides cross
function refineQuad(src, q) {
  const E = edgeMapOf(src), diag = Math.hypot(src.width, src.height), R = diag * 0.01, st = Math.max(0.6 / E.k, R / 10);
  const lines = [];
  for (let k = 0; k < 4; k++) {
    const a = q[k], b = q[(k + 1) % 4], L = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const nx = -(b.y - a.y) / L, ny = (b.x - a.x) / L;
    let bs = SNAP_MIN, ba = a, bb = b;
    for (let o1 = -R; o1 <= R + 1e-6; o1 += st) for (let o2 = -R; o2 <= R + 1e-6; o2 += st) {
      const A = { x: a.x + nx * o1, y: a.y + ny * o1 }, B = { x: b.x + nx * o2, y: b.y + ny * o2 };
      const sc = lineScore(E, A, B) - (Math.abs(o1) + Math.abs(o2)) / R * 4;
      if (sc > bs) { bs = sc; ba = A; bb = B; }
    }
    lines.push([ba, bb]);
  }
  const cross = ([p1, p2], [p3, p4]) => {
    const d = (p1.x - p2.x) * (p3.y - p4.y) - (p1.y - p2.y) * (p3.x - p4.x); if (Math.abs(d) < 1e-6) return null;
    const u = p1.x * p2.y - p1.y * p2.x, v = p3.x * p4.y - p3.y * p4.x;
    return { x: (u * (p3.x - p4.x) - (p1.x - p2.x) * v) / d, y: (u * (p3.y - p4.y) - (p1.y - p2.y) * v) / d };
  };
  const r = [];
  for (let k = 0; k < 4; k++) {
    const p = cross(lines[(k + 3) % 4], lines[k]);
    if (!p || Math.hypot(p.x - q[k].x, p.y - q[k].y) > R * 3) return q;
    r.push({ x: Math.min(src.width, Math.max(0, p.x)), y: Math.min(src.height, Math.max(0, p.y)) });
  }
  return r;
}
function polyArea(q) { let s = 0; for (let i = 0; i < 4; i++) { const a = q[i], b = q[(i + 1) % 4]; s += a.x * b.y - b.x * a.y; } return Math.abs(s / 2); }
const fullQuad = (W, H, m = 0) => [{ x: W * m, y: H * m }, { x: W * (1 - m), y: H * m }, { x: W * (1 - m), y: H * (1 - m) }, { x: W * m, y: H * (1 - m) }];

/* ---------------- perspective warp ---------------- */
function homography(from, to) { // maps from[i] -> to[i]
  const A = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = from[i], [u, v] = to[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u]);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y, v]);
  }
  for (let c = 0; c < 8; c++) {
    let p = c; for (let r = c + 1; r < 8; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    [A[c], A[p]] = [A[p], A[c]];
    for (let r = 0; r < 8; r++) if (r !== c) { const f = A[r][c] / A[c][c]; for (let k = c; k < 9; k++) A[r][k] -= f * A[c][k]; }
  }
  return A.map((r, i) => r[8] / r[i]);
}
function warp(src, q, max = MAXOUT) {
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  let w = Math.max(dist(q[0], q[1]), dist(q[3], q[2])), h = Math.max(dist(q[0], q[3]), dist(q[1], q[2]));
  const sc = Math.min(1, max / Math.max(w, h)); w = Math.max(1, Math.round(w * sc)); h = Math.max(1, Math.round(h * sc));
  const sw = src.width, sh = src.height;
  const sx = src.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, sw, sh).data;
  const out = canvas(w, h), ox = out.getContext('2d'), od = ox.createImageData(w, h), o = od.data;
  const M = homography([[0, 0], [w, 0], [w, h], [0, h]], q.map(p => [p.x, p.y]));
  let k = 0;
  for (let y = 0; y < h; y++) {
    const yy = y + 0.5;
    for (let x = 0; x < w; x++, k += 4) {
      const xx = x + 0.5, Z = M[6] * xx + M[7] * yy + 1;
      const X = (M[0] * xx + M[1] * yy + M[2]) / Z - 0.5, Y = (M[3] * xx + M[4] * yy + M[5]) / Z - 0.5;
      const x0 = Math.floor(X), y0 = Math.floor(Y);
      if (x0 < 0 || y0 < 0 || x0 >= sw - 1 || y0 >= sh - 1) { o[k] = o[k + 1] = o[k + 2] = o[k + 3] = 255; continue; }
      const fx = X - x0, fy = Y - y0, i = (y0 * sw + x0) * 4, j = i + sw * 4;
      const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
      o[k] = sx[i] * w00 + sx[i + 4] * w10 + sx[j] * w01 + sx[j + 4] * w11;
      o[k + 1] = sx[i + 1] * w00 + sx[i + 5] * w10 + sx[j + 1] * w01 + sx[j + 5] * w11;
      o[k + 2] = sx[i + 2] * w00 + sx[i + 6] * w10 + sx[j + 2] * w01 + sx[j + 6] * w11;
      o[k + 3] = 255;
    }
  }
  ox.putImageData(od, 0, 0);
  return out;
}

/* ---------------- filters ---------------- */
// paper-colour estimate: shrink, take local max (removes ink), blow back up
function background(c) {
  const w = c.width, h = c.height, sw = Math.max(4, Math.round(w / 20)), sh = Math.max(4, Math.round(h / 20));
  const s = canvas(sw, sh), x = s.getContext('2d', { willReadFrequently: true });
  x.imageSmoothingQuality = 'high'; x.drawImage(c, 0, 0, sw, sh);
  const id = x.getImageData(0, 0, sw, sh), d = id.data, cp = new Uint8ClampedArray(d);
  for (let y = 0; y < sh; y++) for (let X = 0; X < sw; X++) {
    const k = (y * sw + X) * 4;
    for (let ch = 0; ch < 3; ch++) {
      let m = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const yy = Math.min(sh - 1, Math.max(0, y + dy)), xx = Math.min(sw - 1, Math.max(0, X + dx));
        const v = cp[(yy * sw + xx) * 4 + ch]; if (v > m) m = v;
      }
      d[k + ch] = m;
    }
  }
  x.putImageData(id, 0, 0);
  const b = canvas(w, h), bx = b.getContext('2d', { willReadFrequently: true });
  bx.imageSmoothingQuality = 'high'; bx.filter = 'blur(6px)'; bx.drawImage(s, 0, 0, w, h);
  return bx.getImageData(0, 0, w, h).data;
}
const FILTERS = [
  { id: 'magic', name: 'Ajaib' },
  { id: 'orig', name: 'Asli' },
  { id: 'light', name: 'Terang' },
  { id: 'gray', name: 'Abu-abu' },
  { id: 'bw', name: 'Hitam putih' },
];
function applyFilter(src, f) {
  const c = canvas(src.width, src.height), x = c.getContext('2d', { willReadFrequently: true });
  x.drawImage(src, 0, 0);
  if (f === 'orig') return c;
  const id = x.getImageData(0, 0, c.width, c.height), d = id.data, n = d.length;
  if (f === 'light') {
    for (let i = 0; i < n; i += 4) for (let k = 0; k < 3; k++) d[i + k] = (d[i + k] - 128) * 1.12 + 128 + 22;
  } else if (f === 'bw') {
    // like a document scanner's B/W: paper -> white, ink -> black, but keep the grey
    // steps so small print, photos and dark cards stay readable.
    const bg = background(c), hist = new Uint32Array(256);
    // how bright each region is on average (smooth): tells paper from a dark card
    const rw = Math.max(4, Math.round(c.width / 24)), rh = Math.max(4, Math.round(c.height / 24));
    const rs = canvas(rw, rh), rx = rs.getContext('2d'); rx.imageSmoothingQuality = 'high'; rx.drawImage(c, 0, 0, rw, rh);
    const rb = canvas(c.width, c.height), rbx = rb.getContext('2d', { willReadFrequently: true });
    rbx.imageSmoothingQuality = 'high'; rbx.filter = `blur(${Math.round(Math.min(c.width, c.height) / 30)}px)`; rbx.drawImage(rs, 0, 0, c.width, c.height);
    const reg = rbx.getImageData(0, 0, c.width, c.height).data;
    for (let i = 0; i < n; i += 4) hist[Math.min(255, (0.3 * bg[i] + 0.59 * bg[i + 1] + 0.11 * bg[i + 2]) | 0)]++;
    let acc = 0, P = 255;
    for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= (n / 4) * 0.9) { P = Math.max(60, v); break; } }
    for (let i = 0; i < n; i += 4) {
      const l = 0.3 * d[i] + 0.59 * d[i + 1] + 0.11 * d[i + 2];
      const lb = 0.3 * bg[i] + 0.59 * bg[i + 1] + 0.11 * bg[i + 2];
      // bright background: flatten it to white; dark areas (a dark card) keep their own level
      const lr = 0.3 * reg[i] + 0.59 * reg[i + 1] + 0.11 * reg[i + 2];
      const t = Math.min(1, Math.max(0, (lr - 0.4 * P) / (0.25 * P)));
      const eff = P * (1 - t) + Math.max(lb, 1) * t;
      let v = l * 245 / eff;
      v = (v - 70) * 255 / (236 - 70);
      v = v < 0 ? 0 : v > 255 ? 255 : v;
      if (v < 140) v = v * v / 140; // deeper blacks; keep the light greys (photos, faint print)
      d[i] = d[i + 1] = d[i + 2] = v;
    }
  } else {
    const bg = background(c);
    for (let i = 0; i < n; i += 4) {
      let r = Math.min(255, d[i] * 245 / Math.max(bg[i], 40)), g = Math.min(255, d[i + 1] * 245 / Math.max(bg[i + 1], 40)), b = Math.min(255, d[i + 2] * 245 / Math.max(bg[i + 2], 40));
      if (f === 'magic') {
        r = (r - 128) * 1.25 + 135; g = (g - 128) * 1.25 + 135; b = (b - 128) * 1.25 + 135;
        const l = 0.3 * r + 0.59 * g + 0.11 * b;
        if (l > 215) { r = g = b = 255; }
        else { r = l + (r - l) * 1.25; g = l + (g - l) * 1.25; b = l + (b - l) * 1.25; }
        d[i] = r; d[i + 1] = g; d[i + 2] = b;
      } else {
        let l = 0.3 * r + 0.59 * g + 0.11 * b;
        l = (l - 128) * 1.3 + 140; if (l > 225) l = 255;
        d[i] = d[i + 1] = d[i + 2] = l;
      }
    }
  }
  x.putImageData(id, 0, 0);
  return c;
}

/* ---------------- home ---------------- */
let urls = [];
function freeUrls() { urls.forEach(u => URL.revokeObjectURL(u)); urls = []; }
const objUrl = b => { const u = URL.createObjectURL(b); urls.push(u); return u; };
const fmtDate = t => new Date(t).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' }) + ' ' + new Date(t).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
let hSel = null, pSel = null; // Sets while in select mode
// tap = onTap, hold ~0.45s = onLong (enters select mode)
function pressable(el, onTap, onLong) {
  let t = 0, fired = false, sx = 0, sy = 0;
  el.addEventListener('pointerdown', e => { fired = false; sx = e.clientX; sy = e.clientY; clearTimeout(t); t = setTimeout(() => { fired = true; if (navigator.vibrate) navigator.vibrate(15); onLong(); }, 450); });
  el.addEventListener('pointermove', e => { if (Math.hypot(e.clientX - sx, e.clientY - sy) > 10) clearTimeout(t); });
  ['pointerup', 'pointercancel', 'pointerleave'].forEach(n => el.addEventListener(n, () => clearTimeout(t)));
  el.addEventListener('click', e => { e.preventDefault(); if (fired) { fired = false; return; } onTap(); });
  el.addEventListener('contextmenu', e => e.preventDefault());
}
function enterSel(kind, first) {
  if (kind === 'home') hSel = new Set(first != null ? [first] : []); else pSel = new Set(first != null ? [first] : []);
  history.pushState({ s: cur, sel: 1 }, '');
  kind === 'home' ? renderHome() : renderDoc();
}
const exitSel = () => history.back();
const ckBox = `<span class="ck">${ico('check')}</span>`;
let homeDocs = [];
async function renderHome() {
  freeUrls();
  const q = $('#q').value.trim().toLowerCase();
  homeDocs = (await dbAll()).sort((a, b) => b.updated - a.updated).filter(d => !q || d.name.toLowerCase().includes(q));
  const sel = !!hSel, box = $('#docs');
  if (sel) for (const id of [...hSel]) if (!homeDocs.some(d => d.id === id)) hSel.delete(id);
  $('#home').classList.toggle('selmode', sel);
  $('#hHead').innerHTML = sel
    ? `<button id="hX" aria-label="Batal pilih">${ico('x')}</button><h2>${hSel.size ? hSel.size + ' terpilih' : 'Pilih folder'}</h2><button class="txtbtn" id="hAll">${hSel.size === homeDocs.length && homeDocs.length ? 'Batal semua' : 'Pilih semua'}</button>`
    : `<h1>Pindai</h1>${homeDocs.length ? '<button class="txtbtn" id="hPick">Pilih</button>' : ''}`;
  $('#hFabs').hidden = sel; $('#hBar').hidden = !sel;
  $('#hHint').hidden = sel || !homeDocs.length;
  if (sel) {
    $('#hX').onclick = exitSel;
    $('#hAll').onclick = () => { if (hSel.size === homeDocs.length) hSel.clear(); else homeDocs.forEach(d => hSel.add(d.id)); renderHome(); };
    $('#hSendTxt').textContent = hSel.size ? 'Kirim' : 'Pilih folder dulu';
  } else if ($('#hPick')) $('#hPick').onclick = () => enterSel('home');
  if (!homeDocs.length) {
    box.innerHTML = `<div class="empty"><svg viewBox="0 0 120 120"><rect x="28" y="14" width="64" height="88" rx="6" fill="var(--card)" stroke="var(--line)" stroke-width="2"/><path d="M40 36h40M40 48h40M40 60h28" stroke="var(--line)" stroke-width="4" stroke-linecap="round"/><rect x="18" y="70" width="84" height="5" rx="2.5" fill="var(--pri)"/></svg><div>${q ? 'Nggak ada dokumen yang cocok.' : 'Belum ada dokumen. Tekan <b>Pindai</b> untuk mulai.'}</div></div>`;
    return;
  }
  box.innerHTML = docs_html();
  box.querySelectorAll('.doc').forEach(b => {
    const id = b.dataset.id;
    pressable(b, () => { if (hSel) { hSel.has(id) ? hSel.delete(id) : hSel.add(id); renderHome(); } else openDoc(id); },
      () => { if (hSel) { hSel.add(id); renderHome(); } else enterSel('home', id); });
  });
}
function docs_html() {
  return homeDocs.map(d => `<button class="doc${hSel && hSel.has(d.id) ? ' on' : ''}" data-id="${esc(d.id)}"><img alt="" src="${d.pages[0] ? objUrl(d.pages[0].thumb) : ''}"><div><b>${esc(d.name)}</b><span>${d.pages.length} halaman · ${esc(fmtDate(d.updated))}</span></div>${ckBox}</button>`).join('');
}
$('#q').addEventListener('input', renderHome);
$('#hDel').onclick = async () => {
  if (!hSel || !hSel.size) { toast('Pilih folder dulu'); return; }
  const n = hSel.size;
  if (!await ask(`Hapus ${n} folder?`, 'Folder terpilih dan semua halamannya akan dihapus permanen.', 'Hapus', true)) return;
  for (const id of hSel) await dbDel(id);
  toast(`${n} folder dihapus`); exitSel();
};
$('#hSend').onclick = async () => {
  if (!hSel || !hSel.size) { toast('Pilih folder dulu'); return; }
  const list = homeDocs.filter(d => hSel.has(d.id)).map(d => ({ doc: d, idx: d.pages.map((_, i) => i) }));
  sendDialog(list, renderHome);
};

/* ---------------- document view ---------------- */
let doc = null;
async function openDoc(id) { doc = await dbGet(id); if (!doc) return renderHome(); go('doc'); renderDoc(); }
async function renderDoc() {
  if (!doc) return;
  doc = await dbGet(doc.id) || doc;
  freeUrls();
  const sel = !!pSel, n = doc.pages.length;
  if (sel) for (const i of [...pSel]) if (i >= n) pSel.delete(i);
  $('#doc').classList.toggle('selmode', sel);
  $('#dHead').innerHTML = sel
    ? `<button id="dX" aria-label="Batal pilih">${ico('x')}</button><h2>${pSel.size ? pSel.size + ' terpilih' : 'Pilih halaman'}</h2><button class="txtbtn" id="dAll">${pSel.size === n ? 'Batal semua' : 'Pilih semua'}</button>`
    : `<button class="bk" aria-label="Kembali">${ico('back')}</button><h2 id="dName"></h2><button id="dMore" aria-label="Menu dokumen">${ico('dots')}</button>`;
  $('#dBar').innerHTML = sel
    ? `<button id="dDel">${ico('del')}Hapus</button><button class="main" id="dSend">${ico('share')}${pSel.size ? `Kirim ${pSel.size} halaman` : 'Kirim semua'}</button>`
    : `<button id="dPick">${ico('all')}Pilih</button><button id="dImp">${ico('img')}Impor</button><button class="main" id="dScan">${ico('cam')}Pindai</button><button id="dSend">${ico('share')}Kirim</button>`;
  if (sel) {
    $('#dX').onclick = exitSel;
    $('#dAll').onclick = () => { if (pSel.size === n) pSel.clear(); else doc.pages.forEach((_, i) => pSel.add(i)); renderDoc(); };
    $('#dDel').onclick = delSelected;
  } else {
    $('#dName').textContent = doc.name;
    $('#dMore').onclick = docMenu;
    $('#dPick').onclick = () => enterSel('doc');
    $('#dImp').onclick = () => { scanTarget = doc.id; $('#fGal').click(); };
    $('#dScan').onclick = () => startScan(doc.id);
  }
  // nothing selected = send everything
  $('#dSend').onclick = () => {
    const idx = sel && pSel.size ? [...pSel].sort((a, b) => a - b) : doc.pages.map((_, i) => i);
    sendDialog([{ doc, idx }], renderDoc);
  };
  $('#pages').innerHTML = doc.pages.map((p, i) => `<button class="pg${sel && pSel.has(i) ? ' on' : ''}" data-i="${i}"><img alt="Halaman ${i + 1}" src="${objUrl(p.thumb)}"><i>${i + 1}</i>${ckBox}</button>`).join('')
    + (sel ? '' : `<button class="pg add" id="addPg">${ico('plus')}Tambah</button>`);
  $('#pages').querySelectorAll('.pg[data-i]').forEach(b => {
    const i = +b.dataset.i;
    pressable(b, () => { if (pSel) { pSel.has(i) ? pSel.delete(i) : pSel.add(i); renderDoc(); } else openPage(i); },
      () => { if (pSel) { pSel.add(i); renderDoc(); } else enterSel('doc', i); });
  });
  if (!sel) $('#addPg').onclick = () => startScan(doc.id);
}
async function delSelected() {
  if (!pSel.size) { toast('Pilih halaman dulu'); return; }
  const n = pSel.size, all = n === doc.pages.length;
  if (!await ask(`Hapus ${n} halaman?`, all ? 'Semua halaman terpilih, folder ini juga akan ikut terhapus.' : 'Halaman terpilih akan dihapus permanen.', 'Hapus', true)) return;
  doc.pages = doc.pages.filter((_, i) => !pSel.has(i));
  if (!doc.pages.length) { await dbDel(doc.id); doc = null; pSel = null; history.go(-2); toast('Folder dihapus'); return; }
  await saveDoc(); toast(`${n} halaman dihapus`); exitSel();
}
/* ---------------- page view: the scan big, its tools beneath ---------------- */
let vIdx = 0;
function openPage(i) { vIdx = i; go('view'); renderView(); }
async function renderView() {
  if (!doc) return;
  doc = await dbGet(doc.id) || doc;
  const n = doc.pages.length; if (!n) return;
  vIdx = Math.max(0, Math.min(vIdx, n - 1));
  freeUrls();
  $('#vTitle').textContent = `Halaman ${vIdx + 1} dari ${n}`;
  zReset(false);
  $('#vImg').src = objUrl(doc.pages[vIdx].out);
  $('#vPrev').hidden = vIdx === 0; $('#vNext').hidden = vIdx === n - 1;
  $('#vLeft').disabled = vIdx === 0; $('#vRight').disabled = vIdx === n - 1;
}
const step = d => { const n = doc ? doc.pages.length : 0; if (vIdx + d >= 0 && vIdx + d < n) { vIdx += d; renderView(); } };
$('#vPrev').onclick = () => step(-1);
$('#vNext').onclick = () => step(1);
/* pinch zoom, pan, double tap; swipe changes page when not zoomed */
const Z = { s: 1, x: 0, y: 0 };
function zApply(anim) {
  const im = $('#vImg');
  im.style.transition = anim ? 'transform .22s ease-out' : 'none';
  im.style.transform = `translate(${Z.x}px,${Z.y}px) scale(${Z.s})`;
  const zoomed = Z.s > 1.01;
  $('#vReset').hidden = !zoomed;
  $('#vPrev').style.visibility = $('#vNext').style.visibility = zoomed ? 'hidden' : '';
}
function zClamp() {
  const im = $('#vImg'), W = im.offsetWidth, H = im.offsetHeight;
  // the picture inside the box (object-fit: contain)
  const iw = im.naturalWidth || W, ih = im.naturalHeight || H, f = Math.min(W / iw, H / ih);
  const cw = iw * f * Z.s, ch = ih * f * Z.s, ox = (W - iw * f) / 2 * Z.s, oy = (H - ih * f) / 2 * Z.s;
  // keep the picture covering the box where it can, centred where it is smaller
  Z.x = cw <= W ? (W - cw) / 2 - ox : Math.min(-ox, Math.max(W - cw - ox, Z.x));
  Z.y = ch <= H ? (H - ch) / 2 - oy : Math.min(-oy, Math.max(H - ch - oy, Z.y));
}
function zReset(anim) { Z.s = 1; Z.x = 0; Z.y = 0; zApply(anim); }
function zTo(s, px, py, anim) { // zoom to scale s keeping box point (px,py) fixed
  const lx = (px - Z.x) / Z.s, ly = (py - Z.y) / Z.s;
  Z.s = s; Z.x = px - lx * s; Z.y = py - ly * s; zClamp(); zApply(anim);
}
$('#vReset').onclick = () => zReset(true);
{
  const st = $('#vStage'), pts = new Map();
  let pinch = null, pan = null, lastTap = 0, lastTapAt = null, wasPinch = false;
  const local = e => { const r = $('#vImg').parentElement.getBoundingClientRect(); return { x: e.clientX - r.left - 14, y: e.clientY - r.top - 14 }; };
  st.addEventListener('pointerdown', e => {
    if (e.target.closest('.vnav,.vreset')) return;
    try { st.setPointerCapture(e.pointerId); } catch (_) {}
    pts.set(e.pointerId, local(e));
    if (pts.size === 2) {
      const [a, b] = [...pts.values()];
      pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, s: Z.s, lx: ((a.x + b.x) / 2 - Z.x) / Z.s, ly: ((a.y + b.y) / 2 - Z.y) / Z.s };
      pan = null; wasPinch = true;
    } else if (pts.size === 1) {
      const p = pts.get(e.pointerId);
      pan = { x0: p.x, y0: p.y, zx: Z.x, zy: Z.y, t: performance.now() }; wasPinch = false;
    }
  });
  st.addEventListener('pointermove', e => {
    if (!pts.has(e.pointerId)) return;
    pts.set(e.pointerId, local(e));
    if (pinch && pts.size >= 2) {
      const [a, b] = [...pts.values()], d = Math.hypot(a.x - b.x, a.y - b.y);
      Z.s = Math.min(6, Math.max(0.6, pinch.s * d / pinch.d));
      Z.x = (a.x + b.x) / 2 - pinch.lx * Z.s; Z.y = (a.y + b.y) / 2 - pinch.ly * Z.s;
      zApply(false);
    } else if (pan && Z.s > 1.01) {
      const p = pts.get(e.pointerId);
      Z.x = pan.zx + p.x - pan.x0; Z.y = pan.zy + p.y - pan.y0; zClamp(); zApply(false);
    }
  });
  const end = e => {
    if (!pts.has(e.pointerId)) return;
    const p = pts.get(e.pointerId); pts.delete(e.pointerId);
    if (pinch) {
      if (pts.size < 2) {
        pinch = null;
        if (Z.s < 1.05) zReset(true); else { zClamp(); zApply(true); }
        // the finger left on screen continues as a pan
        if (pts.size === 1) { const q = [...pts.values()][0]; pan = { x0: q.x, y0: q.y, zx: Z.x, zy: Z.y, t: performance.now() }; }
      }
      return;
    }
    if (!pan || e.type === 'pointercancel') { pan = null; return; }
    const dx = p.x - pan.x0, dy = p.y - pan.y0, moved = Math.hypot(dx, dy), now = performance.now();
    pan = null;
    if (wasPinch) return;
    if (moved < 10) { // a tap: double tap toggles zoom
      if (now - lastTap < 300 && lastTapAt && Math.hypot(p.x - lastTapAt.x, p.y - lastTapAt.y) < 40) {
        lastTap = 0;
        if (Z.s > 1.01) zReset(true); else zTo(2.5, p.x, p.y, true);
      } else { lastTap = now; lastTapAt = p; }
      return;
    }
    if (Z.s <= 1.01 && Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy)) step(dx < 0 ? 1 : -1);
  };
  st.addEventListener('pointerup', end); st.addEventListener('pointercancel', end);
}
document.addEventListener('keydown', e => { if (cur === 'view' && !$('#mask').classList.contains('on')) { if (e.key === 'ArrowLeft') step(-1); if (e.key === 'ArrowRight') step(1); } });
$('#vEdit').onclick = () => editPage(vIdx);
$('#vRot').onclick = () => rotatePage(vIdx);
$('#vLeft').onclick = () => movePage(vIdx, -1);
$('#vRight').onclick = () => movePage(vIdx, 1);
$('#vDel').onclick = () => delPage(vIdx);
$('#vSend').onclick = () => sendDialog([{ doc, idx: [vIdx] }], renderView);
const rerender = () => cur === 'view' ? renderView() : renderDoc();
async function saveDoc() { doc.updated = Date.now(); await dbPut(doc); }
async function movePage(i, d) {
  if (i + d < 0 || i + d >= doc.pages.length) return;
  const p = doc.pages.splice(i, 1)[0]; doc.pages.splice(i + d, 0, p); await saveDoc();
  if (cur === 'view') { vIdx = i + d; toast(`Sekarang halaman ${vIdx + 1}`); }
  rerender();
}
async function delPage(i) {
  if (!await ask('Hapus halaman?', `Halaman ${i + 1} akan dihapus dan nggak bisa dikembalikan.`, 'Hapus', true)) return;
  doc.pages.splice(i, 1);
  if (!doc.pages.length) { await dbDel(doc.id); doc = null; history.go(cur === 'view' ? -2 : -1); toast('Dokumen kosong dihapus'); return; }
  await saveDoc();
  if (cur === 'view') toast('Halaman dihapus');
  rerender();
}
async function rotatePage(i) {
  busy(true);
  const p = doc.pages[i]; p.rot = ((p.rot || 0) + 1) % 4;
  await renderPage(p); await saveDoc(); busy(false); rerender();
}
// build output + thumb from original + params
async function renderPage(p) {
  const src = await loadBitmap(p.orig);
  const c = fit(src, MAXSRC);
  const out = rotate(applyFilter(warp(c, p.quad), p.filter), p.rot || 0);
  p.out = await toBlob(out, 0.88); p.w = out.width; p.h = out.height;
  p.thumb = await toBlob(fit(out, 360), 0.8);
}
const docMenu = () => sheet(doc.name, [
  { icon: 'edit', label: 'Ganti nama', fn: async () => { const n = await promptName('Ganti nama', doc.name); if (n) { doc.name = n; await saveDoc(); renderDoc(); } } },
  { icon: 'all', label: 'Pilih halaman', fn: () => enterSel('doc') },
  { icon: 'del', label: 'Hapus folder', del: true, fn: async () => { if (await ask('Hapus folder?', `"${doc.name}" dan semua halamannya akan dihapus permanen.`, 'Hapus', true)) { await dbDel(doc.id); doc = null; history.back(); toast('Folder dihapus'); } } },
]);

/* ---------------- export ---------------- */
const safe = s => s.replace(/[\\/:*?"<>|]+/g, '_').slice(0, 60) || 'dokumen';
async function shareFiles(files, title = 'Pindai') {
  if (navigator.canShare && navigator.canShare({ files })) {
    try { await navigator.share({ files, title }); return; }
    catch (e) {
      if (e.name === 'AbortError') return;
      if (e.name === 'NotAllowedError') {
        $('#dlg').className = 'dlg';
        $('#dlg').innerHTML = `<h3>File siap</h3><p>${files.length} file siap dikirim.</p><div class="row"><button class="ghost" id="rN">Batal</button><button class="btn" id="rY">Bagikan</button></div>`;
        $('#rN').onclick = () => closeDlg();
        // share first: it must run straight from the tap
        $('#rY').onclick = () => { navigator.share({ files, title }).catch(() => {}); closeDlg(); };
        openDlg();
        return;
      }
    }
  }
  for (const f of files) {
    const a = document.createElement('a'); a.href = URL.createObjectURL(f); a.download = f.name;
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }
  toast(files.length > 1 ? `${files.length} file diunduh` : 'File diunduh');
}
async function makePdf(pages) {
  const enc = new TextEncoder(), parts = [], offs = [];
  let len = 0;
  const push = v => { const b = typeof v === 'string' ? enc.encode(v) : v; parts.push(b); len += b.length; };
  const obj = (id, fn) => { offs[id] = len; push(`${id} 0 obj\n`); fn(); push('\nendobj\n'); };
  push('%PDF-1.4\n%âãÏÓ\n');
  const n = pages.length, pid = i => 3 + i * 3;
  obj(1, () => push('<< /Type /Catalog /Pages 2 0 R >>'));
  obj(2, () => push(`<< /Type /Pages /Count ${n} /Kids [${pages.map((_, i) => `${pid(i)} 0 R`).join(' ')}] >>`));
  for (let i = 0; i < n; i++) {
    const p = pages[i], bytes = new Uint8Array(await p.out.arrayBuffer());
    const land = p.w > p.h, PW = land ? 841.89 : 595.28, PH = land ? 595.28 : 841.89;
    const s = Math.min(PW / p.w, PH / p.h), dw = p.w * s, dh = p.h * s, dx = (PW - dw) / 2, dy = (PH - dh) / 2;
    const cs = `q ${dw.toFixed(2)} 0 0 ${dh.toFixed(2)} ${dx.toFixed(2)} ${dy.toFixed(2)} cm /Im0 Do Q`;
    obj(pid(i), () => push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PW} ${PH}] /Resources << /XObject << /Im0 ${pid(i) + 2} 0 R >> >> /Contents ${pid(i) + 1} 0 R >>`));
    obj(pid(i) + 1, () => push(`<< /Length ${cs.length} >>\nstream\n${cs}\nendstream`));
    obj(pid(i) + 2, () => { push(`<< /Type /XObject /Subtype /Image /Width ${p.w} /Height ${p.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${bytes.length} >>\nstream\n`); push(bytes); push('\nendstream'); });
  }
  const total = 3 + n * 3, xref = len;
  let x = `xref\n0 ${total}\n0000000000 65535 f \n`;
  for (let i = 1; i < total; i++) x += String(offs[i]).padStart(10, '0') + ' 00000 n \n';
  push(x + `trailer\n<< /Size ${total} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(parts, { type: 'application/pdf' });
}
let fmt = 'pdf';
try { fmt = localStorage.getItem('pindai-fmt') || 'pdf'; } catch (_) {}
// list: [{doc, idx:[page indices]}]; lets the user rename each folder, then shares
function sendDialog(list, after) {
  const pages = list.reduce((s, x) => s + x.idx.length, 0);
  const one = list.length === 1, d0 = list[0].doc;
  const what = one
    ? (list[0].idx.length === d0.pages.length ? `Semua ${pages} halaman` : `${pages} dari ${d0.pages.length} halaman`)
    : `${list.length} folder, ${pages} halaman`;
  $('#dlg').className = 'dlg';
  $('#dlg').innerHTML = `<h3>Kirim</h3><p>${esc(what)}</p><form id="sf"><div class="names">${list.map((x, k) =>
    `<label for="sn${k}">${one ? 'Nama folder' : 'Nama folder ' + (k + 1)}</label><input id="sn${k}" maxlength="80" autocomplete="off">`).join('')}</div>
    <label>Format</label><div class="seg"><button type="button" data-f="pdf">PDF</button><button type="button" data-f="jpg">JPG</button></div>
    <div class="row"><button type="button" class="ghost" id="sN">Batal</button><button class="btn" id="sY">Kirim</button></div></form>`;
  list.forEach((x, k) => { $('#sn' + k).value = x.doc.name; });
  const segs = $('#dlg').querySelectorAll('.seg button');
  const paint = () => segs.forEach(b => b.classList.toggle('on', b.dataset.f === fmt));
  segs.forEach(b => b.onclick = () => { fmt = b.dataset.f; try { localStorage.setItem('pindai-fmt', fmt); } catch (_) {} paint(); });
  paint();
  $('#sN').onclick = () => closeDlg();
  $('#sf').onsubmit = async e => {
    e.preventDefault();
    // rename folders that changed
    for (let k = 0; k < list.length; k++) {
      const nm = $('#sn' + k).value.trim(), d = list[k].doc;
      if (nm && nm !== d.name) { d.name = nm; d.updated = Date.now(); await dbPut(d); if (doc && doc.id === d.id) doc.name = nm; }
    }
    await closeDlg();
    busy(true, fmt === 'pdf' ? 'Membuat PDF…' : 'Menyiapkan gambar…');
    try {
      const files = [];
      for (const { doc: d, idx } of list) {
        const pg = idx.map(i => d.pages[i]);
        if (fmt === 'pdf') files.push(new File([await makePdf(pg)], safe(d.name) + '.pdf', { type: 'application/pdf' }));
        else pg.forEach((p, j) => files.push(new File([p.out], `${safe(d.name)}-${j + 1}.jpg`, { type: 'image/jpeg' })));
      }
      busy(false);
      if (after) after();
      await shareFiles(files, list.length === 1 ? list[0].doc.name : 'Pindai');
    } catch (err) { busy(false); console.error(err); toast('Gagal menyiapkan file'); }
  };
  openDlg();
}

/* ---------------- camera ---------------- */
let stream = null, scanTarget = null;
const vid = $('#vid'), ov = $('#ov');
function startScan(target) { scanTarget = target; flow++; go('cam'); startCam(); }
async function startCam() {
  $('#camErr').classList.remove('on');
  if (stream) return;
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return camFail('Browser ini belum bisa buka kamera langsung (butuh HTTPS).');
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 3840 }, height: { ideal: 2160 } } });
    if (cur !== 'cam') return stopCam();
    vid.srcObject = stream; await vid.play().catch(() => {});
    const tr = stream.getVideoTracks()[0], caps = tr.getCapabilities ? tr.getCapabilities() : {};
    $('#torch').hidden = !caps.torch; torchOn = false;
  } catch (e) { camFail(e.name === 'NotAllowedError' ? 'Izin kamera ditolak. Izinkan kamera di pengaturan browser, atau pakai kamera HP di bawah.' : 'Kamera nggak bisa dibuka di sini.'); }
}
function camFail(t) { $('#camErrTxt').textContent = t; $('#camErr').classList.add('on'); }
function stopCam() {
  if (stream) stream.getTracks().forEach(t => t.stop());
  stream = null; vid.srcObject = null;
  ov.getContext('2d').clearRect(0, 0, ov.width, ov.height);
}
let torchOn = false;
$('#torch').onclick = async () => {
  if (!stream) return; torchOn = !torchOn;
  try { await stream.getVideoTracks()[0].applyConstraints({ advanced: [{ torch: torchOn }] }); $('#torch').style.color = torchOn ? 'var(--acc)' : ''; } catch (_) {}
};
$('#camClose').onclick = () => history.back();
$('#shutter').onclick = async () => {
  if (!stream || !vid.videoWidth) return;
  const c = canvas(vid.videoWidth, vid.videoHeight); c.getContext('2d').drawImage(vid, 0, 0);
  const blob = await toBlob(c, 0.92);
  beginCrop(blob, null);
};
$('#camGal').onclick = () => $('#fGal').click();
$('#camFile').onclick = () => $('#fCam').click();
$('#fCam').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) beginCrop(f, null); };
$('#fGal').onchange = async e => {
  const files = [...e.target.files]; e.target.value = '';
  if (!files.length) return;
  if (files.length === 1) { if (cur !== 'cam') flow++; beginCrop(files[0], null, cur !== 'cam'); return; }
  busy(true);
  try {
    const pages = [];
    for (let i = 0; i < files.length; i++) {
      busy(true, `Memproses ${i + 1} dari ${files.length}…`);
      pages.push(await autoPage(files[i]));
    }
    await addPages(pages);
  } catch (err) { console.error(err); toast('Ada gambar yang gagal diproses'); }
  busy(false);
};
async function autoPage(file) {
  const bmp = await loadBitmap(file), c = fit(bmp, MAXSRC);
  const orig = await toBlob(c, 0.9);
  const p = { id: uid(), orig, quad: detect(c) || fullQuad(c.width, c.height), filter: 'magic', rot: 0 };
  await renderPage(p); return p;
}
async function addPages(pages) {
  let d = scanTarget ? await dbGet(scanTarget) : null;
  const isNew = !d;
  if (!d) { const t = Date.now(); d = { id: uid(), name: 'Pindai ' + new Date(t).toLocaleDateString('id-ID', { day: '2-digit', month: '2-digit', year: 'numeric' }).replace(/\//g, '-') + ' ' + new Date(t).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }).replace(/[.:]/g, '.'), created: t, pages: [] }; }
  d.pages.push(...pages); d.updated = Date.now();
  await dbPut(d);
  doc = d; scanTarget = d.id;
  toast(pages.length > 1 ? `${pages.length} halaman ditambahkan` : 'Halaman disimpan');
  if (isNew) pendingOpen = d.id;
  if (cur === 'doc') { renderDoc(); return; }
  if (isNew && flow === 0) { pendingOpen = null; openDoc(d.id); return; }
  endFlow();
}

/* ---------------- crop screen ---------------- */
let C = null; // {src canvas, quad, rot, filter, page index or null, orig blob}
async function beginCrop(blob, pageIndex, pushedAlready) {
  busy(true);
  try {
    const bmp = await loadBitmap(blob), src = fit(bmp, MAXSRC);
    const orig = pageIndex == null ? await toBlob(src, 0.9) : blob;
    const p = pageIndex == null ? null : doc.pages[pageIndex];
    C = { src, orig, idx: pageIndex, quad: p ? p.quad.map(o => ({ ...o })) : (detect(src) || fullQuad(src.width, src.height, 0.04)), rot: p ? p.rot || 0 : 0, filter: p ? p.filter : 'magic' };
    busy(false);
    if (!pushedAlready) flow++;
    go('crop'); layoutCrop();
  } catch (e) { busy(false); console.error(e); toast('Gambar nggak bisa dibuka'); }
}
function editPage(i) { flow = 0; scanTarget = doc.id; flow++; beginCrop(doc.pages[i].orig, i, true); }
let view = { s: 1, ox: 0, oy: 0 };
function layoutCrop() {
  if (!C) return;
  const st = $('#cStage'), W = st.clientWidth, H = st.clientHeight, pad = 26;
  const s = Math.min((W - pad * 2) / C.src.width, (H - pad * 2) / C.src.height);
  const dw = C.src.width * s, dh = C.src.height * s;
  view = { s, ox: (W - dw) / 2, oy: (H - dh) / 2 };
  const cv = $('#cImg'), dpr = devicePixelRatio || 1;
  cv.width = Math.round(dw * dpr); cv.height = Math.round(dh * dpr);
  Object.assign(cv.style, { width: dw + 'px', height: dh + 'px', left: view.ox + 'px', top: view.oy + 'px' });
  const x = cv.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(C.src, 0, 0, cv.width, cv.height);
  const svg = $('#cSvg'); Object.assign(svg.style, { left: 0, top: 0, width: W + 'px', height: H + 'px' });
  drawQuad();
}
// handles 0-3 = corners, 4-7 = middle of side k (between corner k and k+1)
function handles() {
  const c = C.quad.map(p => ({ x: p.x * view.s + view.ox, y: p.y * view.s + view.oy }));
  const m = c.map((a, k) => { const b = c[(k + 1) % 4]; return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, ang: Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI }; });
  return { c, m };
}
function drawQuad(active = -1) {
  const { c, m } = handles();
  const poly = c.map(p => p.x + ',' + p.y).join(' ');
  $('#cSvg').innerHTML = `<polygon points="${poly}" fill="rgba(20,70,255,.18)" stroke="#3d6bff" stroke-width="2.5"/>` +
    m.map((p, k) => `<rect x="-17" y="-7" width="34" height="14" rx="7" transform="translate(${p.x} ${p.y}) rotate(${p.ang})" fill="${active === k + 4 ? '#ffc400' : '#fff'}" stroke="#1446ff" stroke-width="3"/>`).join('') +
    c.map((p, i) => `<circle cx="${p.x}" cy="${p.y}" r="11" fill="${active === i ? '#ffc400' : '#fff'}" stroke="#1446ff" stroke-width="3"/>`).join('');
}
/* edge map of an image, for snapping lines onto real edges */
const edgeCache = new WeakMap();
const edgeMap = () => edgeMapOf(C.src);
function edgeMapOf(src) {
  if (edgeCache.has(src)) return edgeCache.get(src);
  const k = Math.min(1, 520 / Math.max(src.width, src.height));
  const w = Math.max(8, Math.round(src.width * k)), h = Math.max(8, Math.round(src.height * k));
  const cv = canvas(w, h), x = cv.getContext('2d', { willReadFrequently: true });
  x.imageSmoothingQuality = 'high'; x.drawImage(src, 0, 0, w, h);
  const d = x.getImageData(0, 0, w, h).data, g = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) g[i] = 0.3 * d[i * 4] + 0.59 * d[i * 4 + 1] + 0.11 * d[i * 4 + 2];
  const gx = new Float32Array(w * h), gy = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) for (let X = 1; X < w - 1; X++) {
    const i = y * w + X;
    gx[i] = (g[i - w + 1] + 2 * g[i + 1] + g[i + w + 1] - g[i - w - 1] - 2 * g[i - 1] - g[i + w - 1]) / 4;
    gy[i] = (g[i + w - 1] + 2 * g[i + w] + g[i + w + 1] - g[i - w - 1] - 2 * g[i - w] - g[i - w + 1]) / 4;
  }
  const E = { k, w, h, gx, gy, g }; edgeCache.set(src, E); return E;
}
// how well the segment a-b (image px) sits on one continuous straight edge.
// Mean contrast across the line, weighted by how much of the line is actually on the edge,
// so a real border scores high and a row of letters (full of gaps) does not.
function lineScore(E, a, b, thr = 6, tol = 1) {
  const ax = a.x * E.k, ay = a.y * E.k, bx = b.x * E.k, by = b.y * E.k;
  const len = Math.hypot(bx - ax, by - ay); if (len < 4) return 0;
  const nx = -(by - ay) / len, ny = (bx - ax) / len, N = Math.min(40, Math.max(8, len | 0));
  let pos = 0, neg = 0, np = 0, nn = 0, cnt = 0;
  for (let k = 0; k < N; k++) {
    const t = 0.06 + 0.88 * k / (N - 1);
    const x = ax + (bx - ax) * t, y = ay + (by - ay) * t;
    if (x < tol + 1 || y < tol + 1 || x >= E.w - tol - 2 || y >= E.h - tol - 2) continue;
    let best = 0;
    for (let o = -tol; o <= tol; o++) {
      const i = Math.round(y + ny * o) * E.w + Math.round(x + nx * o);
      const v = E.gx[i] * nx + E.gy[i] * ny; if (Math.abs(v) > Math.abs(best)) best = v;
    }
    if (best > 0) { pos += best; if (best > thr) np++; } else { neg -= best; if (best < -thr) nn++; }
    cnt++;
  }
  if (cnt < N * 0.6) return 0;
  const main = pos >= neg ? pos : neg, other = pos >= neg ? neg : pos, cov = (pos >= neg ? np : nn) / cnt;
  return Math.max(0, (main - other * 0.5) / cnt) * cov * cov;
}
const SNAP_MIN = 10; // mean contrast (grey levels) a line needs before we snap to it
{
  let drag = -1, start = null;
  const st = $('#cStage'), loupe = $('#loupe'), lx = loupe.getContext('2d');
  const near = (cx, cy) => {
    const { c, m } = handles(); let bi = -1, bd = 40 * 40;
    [...c, ...m].forEach((p, i) => { const d = (p.x - cx) ** 2 + (p.y - cy) ** 2; if (d < bd) { bd = d; bi = i; } });
    // a corner within 28px wins over a side handle
    c.forEach((p, i) => { if ((p.x - cx) ** 2 + (p.y - cy) ** 2 < 28 * 28) bi = i; });
    return bi;
  };
  const pos = e => { const r = st.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  st.addEventListener('pointerdown', e => {
    if (!C) return; const [x, y] = pos(e); drag = near(x, y);
    if (drag < 0) return;
    st.setPointerCapture(e.pointerId);
    start = { x, y, q: C.quad.map(p => ({ ...p })) };
    move(x, y);
  });
  st.addEventListener('pointermove', e => { if (drag >= 0) { const [x, y] = pos(e); move(x, y); } });
  const up = () => { if (drag >= 0) drawQuad(); drag = -1; loupe.style.display = 'none'; };
  st.addEventListener('pointerup', up); st.addEventListener('pointercancel', up);
  const clamp = p => { p.x = Math.min(C.src.width, Math.max(0, p.x)); p.y = Math.min(C.src.height, Math.max(0, p.y)); };
  function move(x, y) {
    let look;
    if (drag < 4) {
      const p = C.quad[drag]; p.x = (x - view.ox) / view.s; p.y = (y - view.oy) / view.s; clamp(p);
      // corners follow the finger exactly (no snap); only side handles snap
      look = p;
    } else {
      // side handle: slide the whole side straight in/out, both corners together
      const k = drag - 4, a0 = start.q[k], b0 = start.q[(k + 1) % 4];
      let nx = -(b0.y - a0.y), ny = b0.x - a0.x; const len = Math.hypot(nx, ny) || 1; nx /= len; ny /= len;
      const d = ((x - start.x) * nx + (y - start.y) * ny) / view.s;
      const a = C.quad[k], b = C.quad[(k + 1) % 4];
      // snap: the offset near the finger where the side sits on the strongest straight edge
      const E = edgeMap(), R = 22 / view.s, step = Math.max(0.5 / E.k, R / 30);
      let bd = d, bs = SNAP_MIN;
      for (let o = d - R; o <= d + R; o += step) {
        const sc = lineScore(E, { x: a0.x + nx * o, y: a0.y + ny * o }, { x: b0.x + nx * o, y: b0.y + ny * o }) - Math.abs(o - d) * view.s * 0.08;
        if (sc > bs) { bs = sc; bd = o; }
      }
      a.x = a0.x + nx * bd; a.y = a0.y + ny * bd; b.x = b0.x + nx * bd; b.y = b0.y + ny * bd; clamp(a); clamp(b);
      look = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    }
    drawQuad(drag);
    // magnifier
    loupe.style.display = 'block';
    loupe.style.left = (x < st.clientWidth / 2 ? st.clientWidth - 132 : 12) + 'px';
    const half = 120 / (view.s * 3);
    lx.fillStyle = '#000'; lx.fillRect(0, 0, 240, 240);
    lx.drawImage(C.src, look.x - half, look.y - half, half * 2, half * 2, 0, 0, 240, 240);
    lx.strokeStyle = '#3d6bff'; lx.lineWidth = 3; lx.beginPath(); lx.moveTo(120, 96); lx.lineTo(120, 144); lx.moveTo(96, 120); lx.lineTo(144, 120); lx.stroke();
  }
}
$('#cAuto').onclick = () => { const q = detect(C.src); if (q) { C.quad = q; drawQuad(); toast('Tepi dokumen terdeteksi'); } else toast('Tepi nggak ketemu, geser titiknya manual ya'); };
$('#cFull').onclick = () => { C.quad = fullQuad(C.src.width, C.src.height); drawQuad(); };
$('#cRot').onclick = () => {
  const H = C.src.height;
  C.src = rotate(C.src, 1);
  // rotate quad 90° clockwise: (x,y) -> (H - y, x); keep order starting top-left
  const q = C.quad.map(p => ({ x: H - p.y, y: p.x }));
  C.quad = [q[3], q[0], q[1], q[2]];
  C.rotatedSrc = true;
  layoutCrop();
};
window.addEventListener('resize', () => { if (cur === 'crop') layoutCrop(); if (cur === 'edit') layoutEdit(); });

/* ---------------- filter screen ---------------- */
let E = null;
$('#cNext').onclick = async () => {
  if (polyArea(C.quad) < 100) { toast('Area terlalu kecil'); return; }
  busy(true);
  await new Promise(r => setTimeout(r, 30));
  const prev = warp(C.src, C.quad, 1100);
  E = { prev, rot: 0 };
  busy(false);
  flow++; go('edit'); buildChips(); layoutEdit();
};
function buildChips() {
  const small = fit(E.prev, 140);
  $('#chips').innerHTML = FILTERS.map(f => `<button data-f="${f.id}" class="${f.id === C.filter ? 'on' : ''}"><canvas width="124" height="124"></canvas>${f.name}</button>`).join('');
  $('#chips').querySelectorAll('button').forEach(b => {
    const c = applyFilter(small, b.dataset.f), cv = b.querySelector('canvas'), x = cv.getContext('2d');
    const s = Math.max(124 / c.width, 124 / c.height); x.drawImage(c, (124 - c.width * s) / 2, (124 - c.height * s) / 2, c.width * s, c.height * s);
    b.onclick = () => { C.filter = b.dataset.f; $('#chips').querySelectorAll('button').forEach(o => o.classList.toggle('on', o === b)); layoutEdit(); };
  });
}
function layoutEdit() {
  if (!E) return;
  const img = rotate(applyFilter(E.prev, C.filter), E.rot);
  const st = $('#eStage'), W = st.clientWidth, H = st.clientHeight, pad = 18;
  const s = Math.min((W - pad * 2) / img.width, (H - pad * 2) / img.height), dw = img.width * s, dh = img.height * s;
  const cv = $('#eImg'), dpr = devicePixelRatio || 1;
  cv.width = Math.round(dw * dpr); cv.height = Math.round(dh * dpr);
  Object.assign(cv.style, { width: dw + 'px', height: dh + 'px', left: (W - dw) / 2 + 'px', top: (H - dh) / 2 + 'px', boxShadow: '0 6px 24px #000' });
  const x = cv.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(img, 0, 0, cv.width, cv.height);
}
$('#eRot').onclick = () => { E.rot = (E.rot + 1) % 4; layoutEdit(); };
$('#eSave').onclick = async () => {
  busy(true, 'Menyimpan…');
  await new Promise(r => setTimeout(r, 30));
  try {
    // bake crop-screen rotation into the stored original so quad stays valid
    const orig = C.rotatedSrc ? await toBlob(C.src, 0.9) : C.orig;
    const p = { id: C.idx != null ? doc.pages[C.idx].id : uid(), orig, quad: C.quad, filter: C.filter, rot: E.rot };
    await renderPage(p);
    if (C.idx != null) {
      doc.pages[C.idx] = p; await saveDoc();
      busy(false); toast('Halaman diperbarui'); endFlow();
    } else { busy(false); await addPages([p]); }
  } catch (e) { busy(false); console.error(e); toast('Gagal menyimpan'); }
  C = null; E = null;
};

/* ---------------- home buttons, install ---------------- */
$('#scanHome').onclick = () => startScan(null);
$('#impHome').onclick = () => { scanTarget = null; $('#fGal').click(); };
let deferred = null;
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferred = e; $('#inst').classList.add('on'); });
$('#instBtn').onclick = async () => {
  if (deferred) { deferred.prompt(); await deferred.userChoice.catch(() => {}); deferred = null; $('#inst').classList.remove('on'); }
  else toast('Di Safari: tekan tombol Bagikan lalu "Tambah ke Layar Utama"');
};
const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
if (!standalone && /iphone|ipad|ipod/i.test(navigator.userAgent)) { $('#instTxt').textContent = 'Pasang di iPhone: Bagikan → Tambah ke Layar Utama'; $('#instBtn').hidden = true; $('#inst').classList.add('on'); }
window.addEventListener('appinstalled', () => { $('#inst').classList.remove('on'); toast('Pindai terpasang'); });
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  const had = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(r => {
    r.update().catch(() => {});
    document.addEventListener('visibilitychange', () => { if (!document.hidden) r.update().catch(() => {}); });
  }).catch(() => {});
  // a new version took over: reload once so its files are used (not mid-scan)
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!had || reloaded) return;
    if (['home', 'doc', 'view'].includes(cur) && !$('#mask').classList.contains('on')) { reloaded = true; location.reload(); }
  });
}

openDB().then(renderHome).catch(() => { $('#docs').innerHTML = '<div class="empty">Penyimpanan browser nggak tersedia, dokumen nggak bisa disimpan.</div>'; });

window.__pindai = { detect, warp, applyFilter, makePdf, fullQuad, homography };
}
