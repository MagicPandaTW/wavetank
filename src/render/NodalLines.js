/**
 * 節線／腹線（2026-11-08 老師：把節線與腹線標清楚；點波源反射也是一種干涉）。
 *
 * 通用版：給兩個「焦點」f1、f2（雙點波源＝兩個波源；點波源反射＝波源＋
 * 它在反射板另一側的鏡像），算路徑差 ΔL = r1 − r2 的等高線：
 *   ΔL = mλ 與 ΔL = (m+½)λ 兩組雙曲線。
 *   同相（reversed=false）：mλ 是腹線、(m+½)λ 是節線；反相剛好互換
 *   （固定端反射的鏡像波源就是反相，所以反射板本身 ΔL=0 是節線）。
 * 等高線用 marching squares 在可視水槽的格子上抽出來，再用 clip 半平面
 * 只留有意義的那一側（波源前方／波源這一側）。
 *
 * 線：有寬度的扁帶子（不是 1 px 的 Line），腹線實線、節線虛線；貼水面一份、
 * 貼投影板一份，main.js 依視角切換哪一份可見。
 * 字：不畫在 3D 裡，而是 HTML 標籤疊在 canvas 上面（每幀把線上的候選點投影
 * 到螢幕），所以字的大小跟介面文字一樣（跟上面「干涉」分頁字同大小），
 * 不會隨鏡頭遠近縮放；擺放時避開彼此、避開畫面邊緣（老師 2026-11-08）。
 * 純渲染、不碰物理。
 */
import * as THREE from 'three';

const COLOR_ANTI = 0xff5a36;   // 腹線：亮橘紅（藍水面、灰投影板上都清楚）
const COLOR_NODE = 0x22e5ff;   // 節線：亮青
const RIBBON_W = 0.0022;       // 線寬（公尺）
const DASH = 0.010, GAP = 0.006;
const GRID = 176;              // 等高線取樣格數
const LABEL_FRACS = [0.26, 0.42, 0.58, 0.74, 0.9, 0.14];   // 沿線由外往內的候選位置（左右兩組錯開）
const LABEL_FRACS_L = [0.34, 0.5, 0.66, 0.82, 0.2];

export class NodalLines {
  /**
   * @param scene   Three.js scene
   * @param opts    { waterY, boardY, camera, overlayParent }：overlayParent 是放 canvas 的那個容器，
   *                HTML 標籤層會疊在它上面
   */
  constructor(scene, { waterY = 0.004, boardY = -0.112, camera = null, overlayParent = null, canvas = null, avoidSelector = '' } = {}) {
    this._scene = scene;
    this._camera = camera;
    this._canvas = canvas;                 // 投影要用 canvas 自己的大小與位置（容器可能比 canvas 大）
    this._avoidSelector = avoidSelector;   // 這些元素（播放鈕、分頁列…）的範圍不放字（老師：字與框不重疊）
    this._groups = { water: new THREE.Group(), board: new THREE.Group() };
    this._groups.water.position.y = waterY;
    this._groups.board.position.y = boardY;
    scene.add(this._groups.water);
    scene.add(this._groups.board);
    this._key = '';
    this._visible = false;
    this._onBoard = false;
    this._labelData = [];      // [{ text, color, pts:[{x,y}] }]
    this._labelEls = [];
    this._overlay = null;
    if (overlayParent) {
      const ov = document.createElement('div');
      ov.style.cssText = 'position:absolute;inset:0;pointer-events:none;overflow:hidden;z-index:5;';
      if (getComputedStyle(overlayParent).position === 'static') overlayParent.style.position = 'relative';
      overlayParent.appendChild(ov);
      this._overlay = ov;
    }
    this._setVisible();
  }

  setVisible(visible, onBoard) {
    this._visible = !!visible; this._onBoard = !!onBoard; this._setVisible();
    if (!this._visible) this._hideLabels();
  }
  _setVisible() {
    this._groups.water.visible = this._visible && !this._onBoard;
    this._groups.board.visible = this._visible && this._onBoard;
  }

  /** 每幀呼叫；參數沒變就不重建。p = { f1:{x,y}, f2:{x,y}, lambda, reversed, clip:{nx,ny,ax,ay}, halfW, halfH } */
  update(p) {
    if (!this._visible) return;
    const key = [p.f1.x, p.f1.y, p.f2.x, p.f2.y, p.lambda, p.reversed ? 1 : 0, p.clip.nx, p.clip.ny, p.clip.ax, p.clip.ay, p.halfW, p.halfH].map(v => (+v).toFixed(5)).join('|');
    if (key === this._key) return;
    this._key = key;
    const curves = this._contours(p);
    for (const g of Object.values(this._groups)) this._rebuild(g, curves);
    this._prepareLabels(curves, p);
  }

  // ── 幾何：等高線 ────────────────────────────────────────────────────────
  _contours({ f1, f2, lambda, reversed, clip, halfW, halfH }) {
    const d = Math.hypot(f2.x - f1.x, f2.y - f1.y);
    const out = [];
    if (!(d > 0) || !(lambda > 0)) return out;
    const N = GRID, xs = i => -halfW + (2 * halfW) * i / (N - 1), ys = j => -halfH + (2 * halfH) * j / (N - 1);
    const D = new Float32Array(N * N), inside = new Uint8Array(N * N);
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const x = xs(i), y = ys(j);
      D[j * N + i] = Math.hypot(x - f1.x, y - f1.y) - Math.hypot(x - f2.x, y - f2.y);
      inside[j * N + i] = ((x - clip.ax) * clip.nx + (y - clip.ay) * clip.ny) > 0.002 ? 1 : 0;
    }
    const kMax = Math.floor(2 * d / lambda);
    for (let k = -kMax; k <= kMax; k++) {
      const level = k * lambda / 2;
      if (Math.abs(level) >= d - 1e-6) continue;
      const isHalf = (k & 1) !== 0, m = isHalf ? (Math.abs(k) - 1) / 2 : Math.abs(k) / 2;
      const antinode = isHalf ? reversed : !reversed;
      const segs = this._marchingSquares(D, inside, N, level, xs, ys);
      if (!segs.length) continue;
      out.push({ k, level, m, isHalf, antinode, segs });
    }
    return out;
  }

  /** 標準 marching squares（只留四角都在 clip 區域內的格子），回傳 [{x1,y1,x2,y2}] */
  _marchingSquares(D, inside, N, level, xs, ys) {
    const segs = [];
    const lerp = (a, b, va, vb) => a + (b - a) * ((level - va) / (vb - va || 1e-12));
    for (let j = 0; j < N - 1; j++) for (let i = 0; i < N - 1; i++) {
      const i0 = j * N + i, i1 = i0 + 1, i2 = i0 + N + 1, i3 = i0 + N;
      if (!(inside[i0] && inside[i1] && inside[i2] && inside[i3])) continue;
      const v0 = D[i0], v1 = D[i1], v2 = D[i2], v3 = D[i3];
      const c = (v0 > level ? 1 : 0) | (v1 > level ? 2 : 0) | (v2 > level ? 4 : 0) | (v3 > level ? 8 : 0);
      if (c === 0 || c === 15) continue;
      const x0 = xs(i), x1 = xs(i + 1), y0 = ys(j), y1 = ys(j + 1);
      const pts = [];
      if ((c & 1) !== (c & 2) >> 1) pts.push({ x: lerp(x0, x1, v0, v1), y: y0 });
      if ((c & 2) >> 1 !== (c & 4) >> 2) pts.push({ x: x1, y: lerp(y0, y1, v1, v2) });
      if ((c & 4) >> 2 !== (c & 8) >> 3) pts.push({ x: lerp(x1, x0, v2, v3), y: y1 });
      if ((c & 8) >> 3 !== (c & 1)) pts.push({ x: x0, y: lerp(y1, y0, v3, v0) });
      if (pts.length >= 2) segs.push({ x1: pts[0].x, y1: pts[0].y, x2: pts[1].x, y2: pts[1].y });
      if (pts.length === 4) segs.push({ x1: pts[2].x, y1: pts[2].y, x2: pts[3].x, y2: pts[3].y });
    }
    return segs;
  }

  // ── 線 ─────────────────────────────────────────────────────────────────
  _rebuild(group, curves) {
    while (group.children.length) { const c = group.children.pop(); c.geometry?.dispose(); c.material?.dispose(); }
    for (const cv of curves) {
      const mesh = this._ribbon(cv.segs, cv.antinode ? COLOR_ANTI : COLOR_NODE, !cv.antinode);
      if (mesh) group.add(mesh);
    }
  }

  /** 把線段拼成有寬度的扁帶子（每段一個小矩形；虛線＝依到起點的距離切 dash/gap） */
  _ribbon(segs, color, dashed) {
    const verts = [];
    const quad = (ax, ay, bx, by) => {
      const dx = bx - ax, dy = by - ay, L = Math.hypot(dx, dy); if (L < 1e-9) return;
      const nx = -dy / L * RIBBON_W / 2, ny = dx / L * RIBBON_W / 2;
      verts.push(ax + nx, 0, ay + ny, bx + nx, 0, by + ny, bx - nx, 0, by - ny,  ax + nx, 0, ay + ny, bx - nx, 0, by - ny, ax - nx, 0, ay - ny);
    };
    if (!dashed) { for (const s of segs) quad(s.x1, s.y1, s.x2, s.y2); }
    else {
      const ref = segs[0];
      for (const s of segs) {
        const mx = (s.x1 + s.x2) / 2, my = (s.y1 + s.y2) / 2;
        if (Math.hypot(mx - ref.x1, my - ref.y1) % (DASH + GAP) < DASH) quad(s.x1, s.y1, s.x2, s.y2);
      }
    }
    if (!verts.length) return null;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
    const mat = new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide, transparent: true, opacity: 0.95, depthTest: false });
    const mesh = new THREE.Mesh(geo, mat); mesh.renderOrder = 6;
    return mesh;
  }

  // ── 字（HTML 疊層，每幀投影）──────────────────────────────────────────
  _prepareLabels(curves, { f1, f2 }) {
    const mid = { x: (f1.x + f2.x) / 2, y: (f1.y + f2.y) / 2 };
    this._labelData = curves.map(cv => {
      const pts = cv.segs.map(s => ({ x: s.x1, y: s.y1, d: Math.hypot(s.x1 - mid.x, s.y1 - mid.y) })).sort((a, b) => b.d - a.d);
      const fr = cv.k < 0 ? LABEL_FRACS_L : LABEL_FRACS;
      const dl = cv.isHalf ? cv.m + 0.5 : cv.m;
      return {
        text: `${cv.antinode ? '腹' : '節'} ΔL = ${dl === 0 ? '0' : dl + 'λ'}`,
        color: '#' + (cv.antinode ? COLOR_ANTI : COLOR_NODE).toString(16).padStart(6, '0'),
        cands: fr.map(f => pts[Math.min(pts.length - 1, Math.floor(pts.length * f))]).filter(Boolean),
      };
    });
  }

  _hideLabels() { for (const el of this._labelEls) el.style.display = 'none'; }

  /**
   * 每幀呼叫（在 render 之後）：把候選點投影到螢幕，挑第一個不跟已放標籤重疊、
   * 也不貼畫面邊緣的位置。字的大小由 CSS（跟分頁按鈕同一個變數）決定。
   */
  updateLabels() {
    if (!this._overlay || !this._camera) return;
    if (!this._visible || !this._labelData.length) { this._hideLabels(); return; }
    const ovR = this._overlay.getBoundingClientRect();
    const cvR = this._canvas ? this._canvas.getBoundingClientRect() : ovR;
    const W = cvR.width, H = cvR.height, ox = cvR.left - ovR.left, oy = cvR.top - ovR.top;   // canvas 在疊層裡的位置
    if (!(W > 0 && H > 0)) return;
    const yWorld = this._onBoard ? this._groups.board.position.y : this._groups.water.position.y;
    const v = new THREE.Vector3(), placed = [], margin = 10;
    // 要避開的介面元素（轉成疊層座標，當成已放好的標籤）
    if (this._avoidSelector) {
      for (const el of document.querySelectorAll(this._avoidSelector)) {
        if (el.hidden) continue;
        const r = el.getBoundingClientRect();
        if (!(r.width > 0 && r.height > 0)) continue;   // 注意：position:fixed 的面板 offsetParent 是 null，不能拿它判斷
        placed.push({ x: r.left - ovR.left + r.width / 2, y: r.top - ovR.top + r.height / 2, w: r.width, h: r.height });
      }
    }
    this._labelData.forEach((ld, idx) => {
      let el = this._labelEls[idx];
      if (!el) {
        el = document.createElement('div');
        el.style.cssText = 'position:absolute;transform:translate(-50%,-50%);padding:0.15em 0.5em;border-radius:0.4em;background:rgba(0,0,0,0.62);font-weight:700;white-space:nowrap;font-size:var(--fs-small, 16px);line-height:1.25;';
        this._overlay.appendChild(el); this._labelEls.push(el);
      }
      el.textContent = ld.text; el.style.color = ld.color; el.style.display = '';
      const w = el.offsetWidth || 90, h = el.offsetHeight || 24;
      let ok = null;
      for (const c of ld.cands) {
        v.set(c.x, yWorld, c.y).project(this._camera);
        if (v.z > 1) continue;                                          // 在鏡頭後面
        const sx = ox + (v.x + 1) / 2 * W, sy = oy + (1 - v.y) / 2 * H;
        if (sx - w / 2 < ox + margin || sx + w / 2 > ox + W - margin || sy - h / 2 < oy + margin || sy + h / 2 > oy + H - margin) continue;
        if (placed.some(p => Math.abs(p.x - sx) < (p.w + w) / 2 + 6 && Math.abs(p.y - sy) < (p.h + h) / 2 + 4)) continue;
        ok = { x: sx, y: sy }; break;
      }
      if (!ok) { el.style.display = 'none'; return; }
      placed.push({ x: ok.x, y: ok.y, w, h });
      el.style.left = ok.x + 'px'; el.style.top = ok.y + 'px';
    });
    for (let i = this._labelData.length; i < this._labelEls.length; i++) this._labelEls[i].style.display = 'none';
  }
}
