/**
 * WaterSurfaceMesh.js — Sprint 13 完整版
 *
 * 三層正常渲染：
 *   Layer 0  水體填色（四側面垂直面片）
 *   Layer 1  水面頂面（透明，vertexColors）
 *   Layer 2  輪廓線（前緣×3、後緣×3、中央×1）
 *
 * Teaching View：
 *   點波源（前後側視）：enterSideLock(sourceJ) / exitSideLock()
 *     - 沿 X 軸的切面填色 + 白色輪廓線
 *   線波源（左右側視）：enterLineSideLock() / exitLineSideLock()
 *     - 沿 Y 軸的切面填色 + 白色輪廓線
 */
import * as THREE from 'three';

/**
 * fdtd-151 Phase A：heightOnly 除錯模式專用的雙色高度映射。刻意用
 * 「同一個 delta 向量正負縮放」的方式構造 zero/positive/negative 三個
 * 顏色，而不是像 normal 模式那樣分別湊 peak/trough 兩個端點再回頭驗證
 * 對稱——L 是 RGB 的線性加權和，`zero+delta` 跟 `zero-delta` 對 zero 的
 * 亮度差必然精確相等（數學上不需要另外驗證），這是要展示給
 * symmetricGray／heightOnly 用的「保證對稱」設計，跟 normal 模式端點
 * 對稱不代表週期平均對稱是兩件事（見 TEST-RESULTS-151.md 的週期平均
 * 測試）。
 */
const HEIGHT_ONLY_ZERO  = [0.30, 0.38, 0.50]; // 中性藍灰，代表 height=0
const HEIGHT_ONLY_DELTA = [0.20, 0.22, 0.18]; // 正高度＝zero+delta（淺藍），負高度＝zero-delta（深藍）

const WATER_MODES = {
  // fdtd-150 Phase C：peak/trough 改成知覺亮度（Rec.709 luminance）對稱，
  // rest 不變。原本 peak 比 rest 亮很多（ΔL≈0.44）、trough 比 rest 暗
  // 得少很多（ΔL≈0.20），比例快 2.15 倍——同樣振幅的正負高度看起來
  // 強度差很多，反相之後還會有「深淺比例顛倒」的錯覺。這裡把 peak 的
  // 亮度增量壓到接近 trough 原本的增量（ΔL≈0.24，兩者都用這個目標值，
  // 沿原本的色相方向縮放，不是換成灰階或反過來讓 trough 變更暗——trough
  // 原本的 R/G 分量已經很接近 0，再往下沒有多少空間，這是「trough 儘量
  // 不變」这個要求本身的物理限制，不是沒去做）。數字全部列在
  // CHANGELOG-150.md／TEST-RESULTS.md。
  transparent: {
    rest:    [0.14, 0.35, 0.58],
    peak:    [0.364, 0.596, 0.809],  // 原本 [0.55, 0.80, 1.00]，ΔL 0.439→0.240
    trough:  [0.023, 0.080, 0.275],  // 原本 [0.04, 0.12, 0.32]，ΔL 0.205→0.240
    opacity: 0.16,       // 頂面：0.28 → 0.16，更透明（這輪調整）
    bodyOpacity: 0.32,   // 水體側面（Layer 0）原本固定 0.88，不受模式控制，
                         // 是「透明模式感覺不夠透明」的主因之一，這輪一起調低。
  },
  blue: {
    rest:    [0.04, 0.14, 0.42],
    // 這輪對話：加強深淺對比、提升可辨識度。原本 peak/trough 都是
    // ΔL≈0.100（見下面 fdtd-150 Phase C 的說明，那次是刻意做成對稱、
    // 而不是加強對比）。這次沿用同一個色相方向（peak/trough 對 rest
    // 的位移方向不變，只是整個位移量放大），把 ΔL 放大到約 0.12——
    // 這是「不改變色相、只放大同方向位移」這個做法在 RGB [0,1] 範圍
    // 內能做到的安全上限，卡點在 trough 的 R 分量（trough 本來就很暗，
    // R 分量已經接近 0，放大倍率大約到 1.25 倍、ΔL≈0.125 左右 R 就會
    // 被壓到 0，再放大就會被裁切、失去對稱性）。如果這個對比度實際
    // 測試起來還不夠明顯，下一步是調整色相方向本身（讓 trough 更依賴
    // B 分量、少依賴 R/G），可以做到更大對比，但 trough 的顏色會跟
    // 現在不太一樣，這輪先用同色相版本看效果。
    peak:    [0.090, 0.279, 0.556],  // ΔL 0.100→0.120，同色相方向放大
    trough:  [0.002, 0.014, 0.118],  // ΔL 0.100→0.120，同色相方向放大
    opacity: 0.92,
    bodyOpacity: 0.88,  // 維持原本固定值，藍色模式不用改
    // 輪廓線（Layer 2 白色描邊）專用的三色階，跟著波峰/波谷變色，但
    // 刻意比水面填色本身亮，不然波谷處的線會被暗色水體蓋過去、失去
    // 描邊的作用——這不是跟填色共用同一組顏色，是刻意設計的另一組。
    // fdtd-150 Phase C 沒有動這組：這是邊界可見度用的顏色，不是「代表
    // 波高的主要視覺線索」，跟這輪要修的問題（水面填色的知覺亮度不對稱）
    // 是兩件事，範圍之外。
    line: {
      rest:   [0.75, 0.85, 0.98],
      peak:   [1.00, 1.00, 1.00],
      trough: [0.30, 0.45, 0.70],
    },
  },
  // [DEBUG_MODE2] 移除時刪除此條目
  debug_displacement: {
    rest:    [0.1, 0.1, 0.1],
    peak:    [1.0, 0.0, 0.0],
    trough:  [0.0, 1.0, 0.0],
    opacity: 0.95,
  },
};

const BOTTOM_Y = -0.013;

export class WaterSurfaceMesh {
  constructor({ scene, gridSizeX, gridSizeY, domainWidth, domainHeight, heightScale = 1, waterMode = 'transparent', surfaceColorMode = 'normal' }) {
    this.gridSizeX     = gridSizeX;
    this.gridSizeY     = gridSizeY;
    this._domainWidth  = domainWidth;
    this._domainHeight = domainHeight;
    this.heightScale   = heightScale;
    this._waterMode    = waterMode;
    // fdtd-151 Phase A：'normal' | 'symmetricGray' | 'heightOnly'，只供
    // debug 使用（網址參數 ?surfaceColorMode=...，不開放教師 UI）。
    this._surfaceColorMode = surfaceColorMode;
    this._scene        = scene;
    this._sideLocked   = false;
    this._lineSideLocked = false;
    this._slSourceJ    = undefined;
    this._lineCenterI  = Math.floor(gridSizeX / 2);

    // ── Layer 0：水體填色 ────────────────────────────────────────────────
    const cfg = WATER_MODES[waterMode];
    this._bodyMesh = this._buildBodyMesh(gridSizeX, gridSizeY, domainWidth, domainHeight, scene, cfg.bodyOpacity);

    // ── Layer 1：水面頂面 ────────────────────────────────────────────────
    const N = gridSizeX * gridSizeY;
    const positions = new Float32Array(N * 3);
    const colors    = new Float32Array(N * 3);
    for (let j = 0; j < gridSizeY; j++) {
      for (let i = 0; i < gridSizeX; i++) {
        const k = j * gridSizeX + i;
        positions[k*3]   = (i/(gridSizeX-1) - 0.5) * domainWidth;
        positions[k*3+1] = 0;
        positions[k*3+2] = (j/(gridSizeY-1) - 0.5) * domainHeight;
        colors[k*3]=cfg.rest[0]; colors[k*3+1]=cfg.rest[1]; colors[k*3+2]=cfg.rest[2];
      }
    }
    const indices = [];
    for (let j = 0; j < gridSizeY-1; j++)
      for (let i = 0; i < gridSizeX-1; i++) {
        const a=j*gridSizeX+i, b=j*gridSizeX+i+1, c=(j+1)*gridSizeX+i, d=(j+1)*gridSizeX+i+1;
        indices.push(a,c,b, b,c,d);
      }
    this.geometry = new THREE.BufferGeometry();
    this.geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    this.geometry.setAttribute('color',    new THREE.BufferAttribute(colors, 3));
    this.geometry.setIndex(indices);
    this.material = new THREE.MeshBasicMaterial({
      vertexColors:true, side:THREE.DoubleSide, transparent:true, opacity:cfg.opacity, depthWrite:false,
    });
    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.renderOrder = 1;
    scene.add(this.mesh);

    // ── Layer 2：正常輪廓線 ──────────────────────────────────────────────
    this._lineFront  = this._buildSurfaceLine(gridSizeX, gridSizeY, domainWidth, domainHeight, 0,             scene, 0xffffff, 0.90,  0);
    this._lineFrontB = this._buildSurfaceLine(gridSizeX, gridSizeY, domainWidth, domainHeight, 0,             scene, 0xffffff, 0.50, -0.0008);
    this._lineFrontC = this._buildSurfaceLine(gridSizeX, gridSizeY, domainWidth, domainHeight, 0,             scene, 0xffffff, 0.50,  0.0008);
    this._lineBack   = this._buildSurfaceLine(gridSizeX, gridSizeY, domainWidth, domainHeight, gridSizeY-1,   scene, 0xffffff, 0.75,  0);
    this._lineBackB  = this._buildSurfaceLine(gridSizeX, gridSizeY, domainWidth, domainHeight, gridSizeY-1,   scene, 0xffffff, 0.35, -0.0008);
    this._lineBackC  = this._buildSurfaceLine(gridSizeX, gridSizeY, domainWidth, domainHeight, gridSizeY-1,   scene, 0xffffff, 0.35,  0.0008);
    this._lineMid    = this._buildSurfaceLine(gridSizeX, gridSizeY, domainWidth, domainHeight, Math.floor(gridSizeY/2), scene, 0xaad4f0, 0.0,  0);  // opacity=0，不顯示
    this._allLines = [
      this._lineFront, this._lineFrontB, this._lineFrontC,
      this._lineBack,  this._lineBackB,  this._lineBackC,
      this._lineMid,
    ];

    // [DEBUG_MODE2_START] ────────────────────────────────────────────────────
    // Debug mesh：獨立的網格，只在 debug_displacement 模式下顯示
    // 用獨立 mesh 避免和主水面材質衝突
    {
      const dbgGeo = new THREE.BufferGeometry();
      const dbgPos = new Float32Array(gridSizeX * gridSizeY * 3);
      const dbgCol = new Float32Array(gridSizeX * gridSizeY * 3);
      // 複製主水面的頂點位置
      dbgGeo.setAttribute('position', new THREE.BufferAttribute(dbgPos, 3));
      dbgGeo.setAttribute('color',    new THREE.BufferAttribute(dbgCol, 3));
      dbgGeo.setIndex(this.geometry.index);  // 共用 index
      const dbgMat = new THREE.MeshBasicMaterial({
        vertexColors: true,
        side:         THREE.DoubleSide,
        transparent:  false,   // 不透明，顏色最純粹
        depthWrite:   false,
      });
      this._dbgMesh = new THREE.Mesh(dbgGeo, dbgMat);
      this._dbgMesh.renderOrder = 5;
      this._dbgMesh.visible = false;
      scene.add(this._dbgMesh);
    }
    // [DEBUG_MODE2_END] ────────────────────────────────────────────────────────

    // ── 點波源 Teaching View 層（X 軸切面） ─────────────────────────────
    this._slFillMesh = this._buildSlFill(gridSizeX, domainWidth, scene);
    this._slLineMain = this._buildSurfaceLine(gridSizeX, gridSizeY, domainWidth, domainHeight, Math.floor(gridSizeY/2), scene, 0xffffff, 0.98,  0, false);
    this._slLineA    = this._buildSurfaceLine(gridSizeX, gridSizeY, domainWidth, domainHeight, Math.floor(gridSizeY/2), scene, 0xccecff, 0.72, -0.0014, false);
    this._slLineB    = this._buildSurfaceLine(gridSizeX, gridSizeY, domainWidth, domainHeight, Math.floor(gridSizeY/2), scene, 0xccecff, 0.72,  0.0014, false);
    // 點波源切面元素：不預先加入 scene，enterSideLock 時才加
    // （避免 visible=false 仍有殘影問題）

    // ── 線波源 Teaching View（裙邊置換）──────────────────────────────────
    // 水面本體完全不動；教學模式只是把前後左右四片裙邊全部藏起來
    // （跟原本教學模式的行為一致），改成在正中央（x=0）插一片跟真實
    // 裙邊「同一種材質、同一種樣式」的剖面裙邊，當作教學標記。
    // 這是刻意選的最小改動方案：不裁切水面、不做另一套簡化網格，
    // 直接重複使用已經驗證好看的裙邊視覺，風險最低、最不會跟「教學
    // 效果最高優先」的整體風格產生落差。
    this._lineCenterSkirt = this._buildLineCenterSkirt(gridSizeX, gridSizeY, domainWidth, domainHeight, scene);
    // 不預先加入 scene，enterLineSideLock 時才加

    // body 頂點索引基底
    this._bodyFrontTopBase = 0;
    this._bodyBackTopBase  = (gridSizeX-1)*4;
    this._bodyLeftTopBase  = (gridSizeX-1)*4*2;
    this._bodyRightTopBase = (gridSizeX-1)*4*2 + (gridSizeY-1)*4;
  }

  // ── 點波源 Teaching View ───────────────────────────────────────────────────
  enterSideLock(sourceJ) {
    this._sideLocked = true;
    this._slSourceJ  = sourceJ;
    const ny = this.gridSizeY, H = this._domainHeight;
    const z  = -H/2 + (sourceJ/(ny-1)) * H;
    this._repositionLineZ(this._slLineMain, z,  0);
    this._repositionLineZ(this._slLineA,   z, -0.0014);
    this._repositionLineZ(this._slLineB,   z,  0.0014);
    this._slFillMesh.position.z = z;
    this.mesh.visible = false;
    this._bodyMesh.visible = false;
    this._allLines.forEach(l => { l.visible = false; });
    // 進入時加入 scene（確保完全不殘影）
    this._scene.add(this._slFillMesh);
    this._scene.add(this._slLineMain);
    this._scene.add(this._slLineA);
    this._scene.add(this._slLineB);
  }

  exitSideLock() {
    this._sideLocked = false;
    this.mesh.visible = true;
    this._bodyMesh.visible = true;
    this._allLines.forEach(l => { l.visible = true; });
    // 離開時從 scene 移除（絕對不殘影）
    this._scene.remove(this._slFillMesh);
    this._scene.remove(this._slLineMain);
    this._scene.remove(this._slLineA);
    this._scene.remove(this._slLineB);
  }

  // ── 線波源 Teaching View ───────────────────────────────────────────────────
  /**
   * 線波源側視教學模式：左半邊（x<=0）維持原本立體水面＋裙邊，
   * 右半邊（x>=0）換成簡化教學圖示，分界固定在 x=0。
   * 用 clipping plane 裁掉主水面/裙邊的 x>0 部分，不是整片隱藏——
   * 這樣左半邊看到的就是貨真價實的原本渲染結果，不是另外做一份近似。
   */
  /**
   * 線波源側視教學模式（裙邊置換）：水面本體不動，只把四片裙邊藏起來，
   * 換成正中央（x=0）一片同樣式的剖面裙邊。
   */
  enterLineSideLock() {
    this._lineSideLocked = true;
    this._bodyMesh.visible = false;
    this._allLines.forEach(l => { l.visible = false; });
    this._scene.add(this._lineCenterSkirt);
  }

  exitLineSideLock() {
    this._lineSideLocked = false;
    this._bodyMesh.visible = true;
    this._allLines.forEach(l => { l.visible = true; });
    this.mesh.visible = true; // 離開教學模式一定要恢復顯示，不受切換狀態影響
    this._scene.remove(this._lineCenterSkirt);
  }

  /**
   * 線波源教學模式專用：切換水面本體（Layer 1）顯不顯示，讓老師可以
   * 單鍵切換「只看中央剖面」跟「剖面＋立體水面」。只影響水面本體，
   * 不影響中央剖面裙邊（裙邊永遠顯示，是教學標記的主體）。
   */
  setLineSurfaceVisible(visible) {
    this.mesh.visible = visible;
  }

  _repositionLineZ(line, z, zOffset) {
    const pa = line.geometry.attributes.position.array;
    for (let i = 0; i < pa.length/3; i++) pa[i*3+2] = z + zOffset;
    line.geometry.attributes.position.needsUpdate = true;
  }

  /**
   * fdtd-151 Phase A：切換 surfaceColorMode，只供 debug 使用。跟
   * setWaterMode() 是獨立的兩個維度——symmetricGray/heightOnly 會覆蓋
   * Layer 1（水面頂面）的顏色計算，不管 _waterMode 是 transparent、
   * blue 還是 debug_displacement，覆蓋規則見 updateFromField()。
   */
  setSurfaceColorMode(mode) {
    this._surfaceColorMode =
      mode === 'symmetricGray' || mode === 'heightOnly' ? mode : 'normal';
  }

  setWaterMode(mode) {
    // [DEBUG_MODE2] console.log 確認呼叫 - 移除時一起刪
    console.log('[WaterSurface] setWaterMode called:', mode, 'WATER_MODES has:', Object.keys(WATER_MODES));
    if (!WATER_MODES[mode]) { console.warn('[WaterSurface] mode not found:', mode); return; }
    this._waterMode = mode;
    if (!this._sideLocked && !this._lineSideLocked) {
      this.material.opacity = WATER_MODES[mode].opacity;
      // Layer 0 水體側面原本是建構時固定寫死的透明度，這輪改成跟著
      // 模式切換一起變（見 WATER_MODES[mode].bodyOpacity），不然切換
      // 顯示模式時只有頂面變透明、側面還是原本的固定值，看起來不一致。
      const bodyOpacity = WATER_MODES[mode].bodyOpacity;
      if (bodyOpacity != null) this._bodyMesh.material.opacity = bodyOpacity;
    }
    // [DEBUG_MODE2_START]
    const isDbg = (mode === 'debug_displacement');
    // 修正：教學鎖定模式（點波源側視 / 線波源側視）期間，水面/裙邊/輪廓線
    // 的顯示狀態由 enterSideLock()/enterLineSideLock() 自己控制，這裡不能
    // 無條件覆蓋回去——不然切一下顯示模式（透明/藍色/Debug），裙邊就會
    // 因為這裡的 !isDbg 又被重新打開，跟上面 opacity 那行本來就有的判斷式
    // 邏輯不一致，是先前漏掉的保護。
    if (!this._sideLocked && !this._lineSideLocked) {
      this.mesh.visible      = !isDbg;   // 主水面在 debug 時隱藏
      this._bodyMesh.visible = !isDbg;
      this._allLines.forEach(l => { l.visible = !isDbg; });
    }
    this._dbgMesh.visible  =  isDbg;   // debug mesh 在 debug 時顯示
    // [DEBUG_MODE2_END]
  }

  // ── 每幀更新 ──────────────────────────────────────────────────────────────
  updateFromField(heights) {
    const nx = this.gridSizeX, ny = this.gridSizeY;
    const scale = this.heightScale;
    const cfg = WATER_MODES[this._waterMode];
    const [rR,rG,rB]=cfg.rest, [pR,pG,pB]=cfg.peak, [tR,tG,tB]=cfg.trough;
    const dpR=pR-rR, dpG=pG-rG, dpB=pB-rB;
    const dtR=rR-tR, dtG=rG-tG, dtB=rB-tB;
    const maxAbs = 0.002 * Math.max(1, scale * 0.4);

    // Layer 1 頂面
    const posArr = this.geometry.attributes.position.array;
    const colArr = this.geometry.attributes.color.array;

    // [DEBUG_MODE2_START] ──────────────────────────────────────────────────────
    if (this._surfaceColorMode === 'symmetricGray') {
      // fdtd-151 Phase A：完全線性、正負對稱的灰階，height=0 固定中灰，
      // 不用累積 min/max、不用 RMS、不用絕對值、不用 log、不混入
      // line/normal/lighting——就是這一行 clamp+線性映射，heightRef 跟
      // normal 模式共用同一個 maxAbs，A/B 才有意義。優先於 _waterMode，
      // 不管目前是 transparent/blue/debug_displacement 都會被蓋過去。
      for (let k = 0; k < heights.length; k++) {
        const h = heights[k];
        posArr[k*3+1] = h * scale;
        const normalized = Math.max(-1, Math.min(1, h / maxAbs));
        const gray = 0.5 + 0.5 * normalized;
        colArr[k*3] = gray; colArr[k*3+1] = gray; colArr[k*3+2] = gray;
      }
    } else if (this._surfaceColorMode === 'heightOnly') {
      // fdtd-151 Phase A：雙色高度映射，只用來確認 field.heights 本身，
      // 不套用 peak/rest/trough 三色插值、不用波動能量/RMS/gradient/
      // 法線、不用材質光照、不用時間平均、不用自動正規化。zero±delta
      // 的建構方式保證正負高度對 zero 的知覺亮度差精確相等，見
      // HEIGHT_ONLY_ZERO/HEIGHT_ONLY_DELTA 的說明。
      const [zR, zG, zB] = HEIGHT_ONLY_ZERO;
      const [dR, dG, dB] = HEIGHT_ONLY_DELTA;
      for (let k = 0; k < heights.length; k++) {
        const h = heights[k];
        posArr[k*3+1] = h * scale;
        const normalized = Math.max(-1, Math.min(1, h / maxAbs));
        colArr[k*3]   = zR + dR * normalized;
        colArr[k*3+1] = zG + dG * normalized;
        colArr[k*3+2] = zB + dB * normalized;
      }
    } else if (this._waterMode === 'debug_displacement') {
      // debug mesh 用自己的 posArr/colArr，主水面不更新
      const dp = this._dbgMesh.geometry.attributes.position.array;
      const dc = this._dbgMesh.geometry.attributes.color.array;
      for (let k = 0; k < heights.length; k++) {
        const h = heights[k];
        // 保持主水面頂點在 y=0（不影響 Teaching View 等）
        posArr[k*3+1] = 0;
        // debug mesh 頂點跟波形走
        dp[k*3]   = posArr[k*3];    // x（從主水面複製）
        dp[k*3+1] = h * scale;       // y
        dp[k*3+2] = posArr[k*3+2];  // z
        const t = Math.max(-1, Math.min(1, h / maxAbs));
        if (t > 0.01) {
          dc[k*3]=1; dc[k*3+1]=0; dc[k*3+2]=0;      // 純紅
        } else if (t < -0.01) {
          dc[k*3]=0; dc[k*3+1]=1; dc[k*3+2]=0;      // 純綠
        } else {
          dc[k*3]=0.15; dc[k*3+1]=0.15; dc[k*3+2]=0.15;  // 靜止灰
        }
      }
      this._dbgMesh.geometry.attributes.position.needsUpdate = true;
      this._dbgMesh.geometry.attributes.color.needsUpdate    = true;
    } else {
    // [DEBUG_MODE2_END] ────────────────────────────────────────────────────────
    for (let k = 0; k < heights.length; k++) {
      const h = heights[k];
      posArr[k*3+1] = h * scale;
      const t = Math.max(-1, Math.min(1, h/maxAbs));
      if (t >= 0) { colArr[k*3]=rR+dpR*t; colArr[k*3+1]=rG+dpG*t; colArr[k*3+2]=rB+dpB*t; }
      else { const s=-t; colArr[k*3]=rR-dtR*s; colArr[k*3+1]=rG-dtG*s; colArr[k*3+2]=rB-dtB*s; }
    }
    // [DEBUG_MODE2_START] （else 閉合）
    } // end debug_displacement branch
    // [DEBUG_MODE2_END] ────────────────────────────────────────────────────────

    this.geometry.attributes.position.needsUpdate = true;
    this.geometry.attributes.color.needsUpdate    = true;

    // Layer 0 水體頂點
    const bp = this._bodyMesh.geometry.attributes.position.array;
    for (let i=0;i<nx-1;i++) { const b=this._bodyFrontTopBase+i*4; bp[b*3+1]=heights[i]*scale; bp[(b+2)*3+1]=heights[i+1]*scale; }
    for (let i=0;i<nx-1;i++) { const b=this._bodyBackTopBase+i*4; bp[b*3+1]=heights[(ny-1)*nx+i]*scale; bp[(b+2)*3+1]=heights[(ny-1)*nx+i+1]*scale; }
    for (let j=0;j<ny-1;j++) { const b=this._bodyLeftTopBase+j*4; bp[b*3+1]=heights[j*nx]*scale; bp[(b+2)*3+1]=heights[(j+1)*nx]*scale; }
    for (let j=0;j<ny-1;j++) { const b=this._bodyRightTopBase+j*4; bp[b*3+1]=heights[j*nx+(nx-1)]*scale; bp[(b+2)*3+1]=heights[(j+1)*nx+(nx-1)]*scale; }
    this._bodyMesh.geometry.attributes.position.needsUpdate = true;

    // Layer 2 正常輪廓線
    const lineRows = [0,0,0,ny-1,ny-1,ny-1,Math.floor(ny/2)];
    const lineCfg = cfg.line; // 只有設定了 line 三色階的模式（目前是 blue）才會變色
    let ldpR,ldpG,ldpB,ldtR,ldtG,ldtB,lrR,lrG,lrB;
    if (lineCfg) {
      [lrR,lrG,lrB] = lineCfg.rest;
      const [lpR2,lpG2,lpB2] = lineCfg.peak;
      const [ltR,ltG,ltB]    = lineCfg.trough;
      ldpR=lpR2-lrR; ldpG=lpG2-lrG; ldpB=lpB2-lrB;
      ldtR=lrR-ltR;  ldtG=lrG-ltG;  ldtB=lrB-ltB;
    }
    for (let li=0;li<this._allLines.length;li++) {
      const line=this._allLines[li], j=lineRows[li];
      const lp=line.geometry.attributes.position.array;
      for (let i=0;i<nx;i++) lp[i*3+1]=heights[j*nx+i]*scale;
      line.geometry.attributes.position.needsUpdate=true;

      if (lineCfg) {
        const lc = line.geometry.attributes.color.array;
        for (let i=0;i<nx;i++) {
          const t = Math.max(-1, Math.min(1, heights[j*nx+i]/maxAbs));
          if (t >= 0) { lc[i*3]=lrR+ldpR*t; lc[i*3+1]=lrG+ldpG*t; lc[i*3+2]=lrB+ldpB*t; }
          else { const s=-t; lc[i*3]=lrR-ldtR*s; lc[i*3+1]=lrG-ldtG*s; lc[i*3+2]=lrB-ldtB*s; }
        }
        line.geometry.attributes.color.needsUpdate = true;
      }
    }

    // 點波源切面線
    if (this._slSourceJ !== undefined) {
      const sj = this._slSourceJ;
      for (const line of [this._slLineMain, this._slLineA, this._slLineB]) {
        const lp=line.geometry.attributes.position.array;
        for (let i=0;i<nx;i++) lp[i*3+1]=heights[sj*nx+i]*scale*0.8;
        line.geometry.attributes.position.needsUpdate=true;
      }
      const fp=this._slFillMesh.geometry.attributes.position.array;
      for (let i=0;i<nx;i++) {
        const h=heights[sj*nx+i]*scale*0.8;
        const x=-this._domainWidth/2+i*(this._domainWidth/(nx-1));
        fp[i*6]=x; fp[i*6+1]=h;   fp[i*6+2]=0;
        fp[i*6+3]=x; fp[i*6+4]=BOTTOM_Y; fp[i*6+5]=0;
      }
      this._slFillMesh.geometry.attributes.position.needsUpdate=true;
    }

    // 線波源側視教學模式：正中央剖面裙邊（只在鎖定時更新，省算力）
    // 拓樸跟真實裙邊完全一樣（top 跟著波高、bottom 固定在 BOTTOM_Y），
    // 只是位置在 x=0，不在水槽邊緣。
    if (this._lineSideLocked) {
      const ci = this._lineCenterI;
      const cp = this._lineCenterSkirt.geometry.attributes.position.array;
      for (let j = 0; j < ny-1; j++) {
        const b = j*4;
        cp[b*3+1]     = heights[j*nx+ci]*scale;
        cp[(b+2)*3+1] = heights[(j+1)*nx+ci]*scale;
      }
      this._lineCenterSkirt.geometry.attributes.position.needsUpdate = true;
    }
  }

  // ── Builders ──────────────────────────────────────────────────────────────

  _buildBodyMesh(nx, ny, W, H, scene, bodyOpacity = 0.88) {
    const positions=[], colors=[], indices=[];
    let vi=0;
    const bC=[0.02,0.05,0.18], tC=[0.06,0.20,0.50];
    const dx=W/(nx-1), dz=H/(ny-1);
    const push=(x0,z0,x1,z1)=>{
      positions.push(x0,0,z0, x0,BOTTOM_Y,z0, x1,0,z1, x1,BOTTOM_Y,z1);
      colors.push(...tC,...bC,...tC,...bC);
      indices.push(vi,vi+1,vi+2, vi+2,vi+1,vi+3); vi+=4;
    };
    // 左右牆的 z 必須用跟主網格一致的方向（z = -H/2 + j*dz，隨 j 遞增）。
    // 曾經反過來寫成 H/2 - j*dz，跟每幀更新用的 heights[j*nx] 索引（隱含
    // -H/2+j*dz 這個方向）對不上，造成側視時左右牆的波形整個鏡像對調，
    // 視覺上像是「反方向前進的波」。前後牆的 x 方向本來就沒有這個問題，
    // 不要照抄前後牆的寫法時把方向搞反。
    for (let i=0;i<nx-1;i++) push(-W/2+i*dx, H/2, -W/2+(i+1)*dx, H/2);
    for (let i=0;i<nx-1;i++) push(-W/2+i*dx,-H/2, -W/2+(i+1)*dx,-H/2);
    for (let j=0;j<ny-1;j++) push(-W/2, -H/2+j*dz, -W/2, -H/2+(j+1)*dz);
    for (let j=0;j<ny-1;j++) push( W/2, -H/2+j*dz,  W/2, -H/2+(j+1)*dz);
    const geo=new THREE.BufferGeometry();
    geo.setAttribute('position',new THREE.BufferAttribute(new Float32Array(positions),3));
    geo.setAttribute('color',   new THREE.BufferAttribute(new Float32Array(colors),3));
    geo.setIndex(indices);
    const mat=new THREE.MeshBasicMaterial({vertexColors:true,side:THREE.DoubleSide,transparent:true,opacity:bodyOpacity,depthWrite:true});
    const mesh=new THREE.Mesh(geo,mat); mesh.renderOrder=0; scene.add(mesh); return mesh;
  }

  _buildSurfaceLine(nx, ny, W, H, jRow, scene, color, opacity, zOffset=0, addToScene=true) {
    const pos=new Float32Array(nx*3);
    const col=new Float32Array(nx*3);
    const dx=W/(nx-1);
    const z=-H/2+(jRow/(ny-1))*H+zOffset;
    const baseColor = new THREE.Color(color);
    for (let i=0;i<nx;i++){
      pos[i*3]=-W/2+i*dx; pos[i*3+1]=0; pos[i*3+2]=z;
      col[i*3]=baseColor.r; col[i*3+1]=baseColor.g; col[i*3+2]=baseColor.b;
    }
    const geo=new THREE.BufferGeometry();
    geo.setAttribute('position',new THREE.BufferAttribute(pos,3));
    geo.setAttribute('color',   new THREE.BufferAttribute(col,3));
    // vertexColors:true + material.color 留白色（不參與相乘/不變色）：
    // 初始顏色就是傳進來的 color，之後如果目前模式有設定 line 三色階
    // （見 WATER_MODES.blue.line），updateFromField() 每幀會覆寫這個
    // attribute 讓線跟著波峰/波谷變色；沒有 line 設定的模式（例如
    // transparent）則完全不覆寫，維持原本固定色的行為不變。
    const mat=new THREE.LineBasicMaterial({color:0xffffff, vertexColors:true, transparent:true, opacity, depthWrite:false});
    const line=new THREE.Line(geo,mat); line.renderOrder=4; if(addToScene!==false) scene.add(line); return line;
  }

  _buildSlFill(nx, W, scene) {
    const positions=new Float32Array(nx*2*3);
    const colors=new Float32Array(nx*2*3);
    const indices=[];
    for (let i=0;i<nx;i++){
      const x=-W/2+i*(W/(nx-1));
      positions[i*6]=x; positions[i*6+1]=0; positions[i*6+2]=0;
      positions[i*6+3]=x; positions[i*6+4]=BOTTOM_Y; positions[i*6+5]=0;
      colors[i*6]=0.08; colors[i*6+1]=0.30; colors[i*6+2]=0.65;
      colors[i*6+3]=0.01; colors[i*6+4]=0.06; colors[i*6+5]=0.22;
    }
    for (let i=0;i<nx-1;i++){
      const t0=i*2,b0=i*2+1,t1=(i+1)*2,b1=(i+1)*2+1;
      indices.push(t0,b0,t1, t1,b0,b1);
    }
    const geo=new THREE.BufferGeometry();
    geo.setAttribute('position',new THREE.BufferAttribute(positions,3));
    geo.setAttribute('color',   new THREE.BufferAttribute(colors,3));
    geo.setIndex(indices);
    const mat=new THREE.MeshBasicMaterial({vertexColors:true,transparent:true,opacity:0.82,side:THREE.DoubleSide,depthWrite:false});
    const mesh=new THREE.Mesh(geo,mat); mesh.renderOrder=3; return mesh;
  }

  /**
   * 線波源側視教學模式的正中央剖面裙邊：跟 _buildBodyMesh() 的左右牆
   * 用完全一樣的材質/樣式（同樣的 tC/bC 顏色、同樣的 MeshBasicMaterial
   * 設定），只是位置放在 x=0（水槽正中央）而不是 x=±W/2（水槽邊緣）。
   * 這是刻意選的最小改動方案：不另外設計一套「簡化教學風格」，直接
   * 重複使用已經驗證好看的裙邊視覺，風險最低。
   */
  _buildLineCenterSkirt(nx, ny, W, H, scene) {
    const dz = H/(ny-1);
    const bC=[0.02,0.05,0.18], tC=[0.06,0.20,0.50]; // 跟 _buildBodyMesh 完全一致

    const positions=[], colors=[], indices=[];
    let vi=0;
    for (let j=0; j<ny-1; j++) {
      const z0=-H/2+j*dz, z1=-H/2+(j+1)*dz;
      positions.push(0,0,z0, 0,BOTTOM_Y,z0, 0,0,z1, 0,BOTTOM_Y,z1);
      colors.push(...tC,...bC,...tC,...bC);
      indices.push(vi,vi+1,vi+2, vi+2,vi+1,vi+3); vi+=4;
    }

    const geo=new THREE.BufferGeometry();
    geo.setAttribute('position',new THREE.BufferAttribute(new Float32Array(positions),3));
    geo.setAttribute('color',   new THREE.BufferAttribute(new Float32Array(colors),3));
    geo.setIndex(indices);
    const mat=new THREE.MeshBasicMaterial({vertexColors:true, side:THREE.DoubleSide, transparent:true, opacity:0.88, depthWrite:true});
    const mesh=new THREE.Mesh(geo,mat);
    mesh.renderOrder=0;
    return mesh; // 不預先加入 scene，enterLineSideLock 時才加
  }

  dispose() {
    this.geometry.dispose(); this.material.dispose();
    this._scene.remove(this.mesh);
    // [DEBUG_MODE2_START]
    this._dbgMesh.geometry.dispose(); this._dbgMesh.material.dispose();
    this._scene.remove(this._dbgMesh);
    // [DEBUG_MODE2_END]
    this._bodyMesh.geometry.dispose(); this._bodyMesh.material.dispose();
    this._scene.remove(this._bodyMesh);
    for (const l of [...this._allLines, this._slLineMain, this._slLineA, this._slLineB]) {
      l.geometry.dispose(); l.material.dispose(); this._scene.remove(l);
    }
    this._slFillMesh.geometry.dispose(); this._slFillMesh.material.dispose();
    this._scene.remove(this._slFillMesh);
    this._lineCenterSkirt.geometry.dispose(); this._lineCenterSkirt.material.dispose();
    this._scene.remove(this._lineCenterSkirt);
  }
}
