/**
 * TopTeachingOverlay.js
 *
 * 俯視教學視角（Top Teaching View）的理想波前疊層。獨立的 2D canvas，蓋在
 * WebGL canvas 上方，跟 Three.js 場景完全脫鉤，不會動到 SceneManager /
 * WaterSurfaceMesh 既有邏輯。
 *
 * 設計原則（沿用上一輪確認過的方向，這輪擴充範圍不變）：
 *
 *   1. 線圖是「絕對理想」畫面：全部用解析幾何算，不讀 FDTD 的
 *      field.heights。理由：FDTD 場帶著 padding／sponge／Dirichlet
 *      相位反轉等數值實作細節，拿來畫「教科書等相位線」反而不乾淨。
 *
 *   2. 座標映射跟 3D 俯視鏡頭在 azimuth=0 時的視覺方向一致：World +y
 *      （WaveField 座標）在俯視鏡頭下是「螢幕下方」，這裡直接把 world y
 *      對應到 canvas 的 +y，不用翻轉。
 *
 *   3. 左旋／右旋 90° 只旋轉這張疊層本身，跟 Three.js 相機的 azimuth
 *      是兩件事，故意分開控制。
 *
 *   4. 黑底白線／白底黑線兩種配色可切換（setColorScheme()），純粹視覺
 *      偏好，不影響任何幾何計算。
 *
 * ============================================================
 * 這輪新增：Double / Reflection / Refraction / Diffraction 四種情境
 * ============================================================
 *
 * 全部延續「絕對理想」原則，用解析幾何算，不讀 field.heights：
 *
 *   - Double：兩個點波源各自的同心圓（Point 邏輯呼叫兩次），反相時
 *     其中一個波源的圓額外位移 λ/2（見 _drawPointWavefronts 的
 *     phaseDistance 參數），視覺上兩組圓的交錯就是干涉圖樣，不需要
 *     額外算「建設性/破壞性干涉」的位置。
 *
 *   - Reflection：用「鏡像波源法」（method of images）——把真實波源
 *     （點或線）對反射鏡線做鏡射，得到一個虛擬波源，虛擬波源的波前
 *     （在真實波源那一側的部分）就精確等於反射波，角度與相位自動
 *     正確，不需要另外算「入射角=反射角」或相位銜接。畫面上只保留
 *     波源那一側（鏡子後面沒有波，見 _clipHalfPlane）。這個方法對點
 *     波源、線波源都成立（都是這輪支援的範圍）。
 *
 *   - Refraction：只支援線波源（點波源在傾斜界面下，界面各點入射角
 *     不同，嚴格來說需要逐點 ray tracing 才能畫出正確彎折波前，這輪
 *     不做；點波源進入 Refraction 情境時，退化成忽略波速區、直接畫
 *     原本的點波源波前，不會顯示錯誤的折射線）。線波源的折射用向量
 *     版 Snell's law 算彎折方向，相位用「界面上參考點的到達時間」對齊
 *     ，確保折射波前跟入射波前在界面上精確銜接，見
 *     _computeRefractedDirection() 與 _drawRefractionScene()。
 *
 *   - Diffraction：嚴格 Huygens-Fresnel 疊加，用幾何包絡線法（不是
 *     read field.heights，仍然是解析幾何）：擋板上「存活波前段」
 *     （Slit＝開口那段有限線段；Obstacle＝障礙物兩側的兩段半無限
 *     線段）上每一點同時變成新的點波源，新波前＝這些點波源圓形波前
 *     的包絡線。對任意一點，正下方若落在存活波前段內，包絡線＝直接
 *     延伸的原波前（"平的"）；正下方若落在被擋住的區域，包絡線＝以
 *     最近的存活波前段端點為圓心的圓弧。Slit 因此是「開口正後方直接
 *     延伸＋兩側各自最近開口邊緣的圓弧」，不是簡化成單一個中心點波源
 *     （只有開口寬度趨近於 0 時兩者才等價，開口有實際寬度時單點近似
 *     會低估直接穿透的部分）；Obstacle 是「兩側直接延伸＋陰影帶兩個
 *     邊緣圓弧疊加（允許交錯，這就是疊加本身）」。完整推導見
 *     _drawDiffractionScene() 內的說明。
 *
 * 這些情境全部共用同一組向量幾何 helper（_reflectPointAcrossLine /
 * _reflectVectorAcrossNormal / _clipHalfPlane 等），不是每個情境各自
 * 寫一套裁切邏輯。
 */
export class TopTeachingOverlay {
  constructor({ canvas, domainWidth, domainHeight }) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.domainWidth = domainWidth;
    this.domainHeight = domainHeight;

    this.rotationDeg = 0; // 0/90/180/270，只影響這張疊層，跟 3D 相機無關
    this.colorScheme = 'dark'; // 'dark'（黑底白線）| 'light'（白底黑線）
    // 套色：入射／反射／折射用不同顏色標示，預設開啟（見這輪對話
    // 「完美線圖：預設有套色的黑底」）。跟波前線同色系但獨立分開一組
    // 常數（見 ROLE_COLORS），不是共用水面填色/輪廓線那組顏色。
    this.dualColorMode = true;
    // 這輪對話新增：干涉情境的波谷虛線顯示/隱藏，預設開啟，只影響
    // _drawDoubleScene()（其他情境的完美線圖不受影響，波谷虛線這輪
    // 明確限定只有干涉才需要，見 _drawPointWavefronts() 的
    // drawTroughDashed 參數說明）。
    this.showTrough = true;
    // 折射情境預設不畫反射分量（見這輪對話：折射本來就以入射+折射為
    // 主，反射是次要資訊），但保留切換開關，見 toggleRefractionReflection()。
    this.showRefractionReflection = false;
    this._visible = false;

    this._cx = 0;
    this._cy = 0;
    this._squareSize = 0;
    this._scale = 1; // px per world-meter

    this._onResize = this._onResize.bind(this);
    window.addEventListener('resize', this._onResize);
    this._onResize();
  }

  get visible() {
    return this._visible;
  }

  show() {
    this._visible = true;
    this.canvas.hidden = false;
    this._onResize(); // 顯示當下重新量一次可視區域，避免面板開合期間量到舊尺寸
  }

  hide() {
    this._visible = false;
    this.canvas.hidden = true;
  }

  setRotation(deg) {
    this.rotationDeg = ((Math.round(deg) % 360) + 360) % 360;
  }

  rotateLeft() {
    this.setRotation(this.rotationDeg - 90);
  }

  rotateRight() {
    this.setRotation(this.rotationDeg + 90);
  }

  setColorScheme(scheme) {
    this.colorScheme = scheme === 'light' ? 'light' : 'dark';
  }

  toggleColorScheme() {
    this.setColorScheme(this.colorScheme === 'dark' ? 'light' : 'dark');
  }

  toggleDualColorMode() {
    this.dualColorMode = !this.dualColorMode;
  }

  toggleShowTrough() {
    this.showTrough = !this.showTrough;
  }

  toggleRefractionReflection() {
    this.showRefractionReflection = !this.showRefractionReflection;
  }

  /**
   * 套色規則（這輪定案）：入射＝藍、反射＝綠、折射＝橘，跟波前線的
   * 白色/顏色系統是獨立的一組常數，不是共用水面填色那組。黑底跟
   * 白底各自需要不同亮度：黑底要夠亮才看得清楚，白底則要夠深（飽和
   * 一點），不能直接共用同一組色碼，所以每個角色底下分 dark/light
   * 兩個版本，由 _roleColor() 依目前 colorScheme 選對應版本。
   */
  static ROLE_COLORS = {
    incident:  { dark: '#4d94ff', light: '#0d47a1' }, // 藍
    reflected: { dark: '#ffa64d', light: '#b3560d' }, // 橘（這輪對調）
    refracted: { dark: '#4dff88', light: '#1b5e20' }, // 綠（這輪對調）
    // 這輪對話：干涉模式左右波源上色，數值沿用既有的橘/藍（跟
    // reflected/incident 同一組色碼），只是換一個語意化的名字——
    // 干涉情境不會跟反射情境同時畫在畫面上，共用同一組經過驗證過
    // 對比度的顏色沒有風險，不用另外調色。左＝橘，右＝藍（這輪
    // 指定的順序，不隨反相/同相改變）。
    sourceLeft:  { dark: '#ffa64d', light: '#b3560d' },
    sourceRight: { dark: '#4d94ff', light: '#0d47a1' },
  };

  /** role: 'incident' | 'reflected' | 'refracted'，依目前 colorScheme 回傳對應亮度版本。 */
  _roleColor(role) {
    const c = TopTeachingOverlay.ROLE_COLORS[role];
    if (!c) return this._fg;
    return this.colorScheme === 'light' ? c.light : c.dark;
  }

  /**
   * 量測可視繪圖區域：避開左右面板（#left-panel / #right-panel），
   * 方框置中在剩餘的可視寬度／整個可視高度之中，取較小邊當方形邊長。
   */
  _onResize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = window.innerWidth;
    const h = window.innerHeight;

    this.canvas.width = w * dpr;
    this.canvas.height = h * dpr;
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const leftEl = document.getElementById('left-panel');
    const rightEl = document.getElementById('right-panel');
    const leftPx = leftEl ? leftEl.getBoundingClientRect().right : 0;
    const rightPx = rightEl ? Math.max(0, w - rightEl.getBoundingClientRect().left) : 0;
    const availW = Math.max(120, w - leftPx - rightPx);
    const availH = h;

    const margin = 56;
    this._squareSize = Math.max(120, Math.min(availW, availH) - margin * 2);
    this._cx = leftPx + availW / 2;
    this._cy = availH / 2;
    this._scale = this._squareSize / this.domainWidth; // domainWidth === domainHeight（方形水槽）
  }

  _worldToLocal(x, y) {
    return { x: x * this._scale, y: y * this._scale };
  }

  _clear() {
    const ctx = this.ctx;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = this.colorScheme === 'light' ? '#ffffff' : '#000000';
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.restore();
  }

  // ---------------------------------------------------------------------
  // 向量幾何 helper（world 座標系，跟 canvas 局部座標無關）
  // ---------------------------------------------------------------------

  static _dot(a, b) { return a.x * b.x + a.y * b.y; }
  static _sub(a, b) { return { x: a.x - b.x, y: a.y - b.y }; }
  static _add(a, b) { return { x: a.x + b.x, y: a.y + b.y }; }
  static _scaleVec(a, s) { return { x: a.x * s, y: a.y * s }; }

  /** 把向量 v 對法向量 n（單位向量）做鏡射：v - 2*(v·n)*n */
  static _reflectVectorAcrossNormal(v, n) {
    const d = TopTeachingOverlay._dot(v, n);
    return TopTeachingOverlay._sub(v, TopTeachingOverlay._scaleVec(n, 2 * d));
  }

  /** 把世界座標點 P 對「過 anchor、法向量 n」的直線做鏡射。 */
  static _reflectPointAcrossLine(P, anchor, n) {
    const rel = TopTeachingOverlay._sub(P, anchor);
    const d = TopTeachingOverlay._dot(rel, n);
    return TopTeachingOverlay._sub(P, TopTeachingOverlay._scaleVec(n, 2 * d));
  }

  /**
   * Sutherland-Hodgman：把方形水槽（4 個角，world 座標）跟半平面
   * {P : sign*dot(P-anchor,normal) >= 0} 做交集，回傳裁切後的多邊形頂點
   * （world 座標）。用來限制某個情境的波前只畫在「正確的那一側」，
   * 不用每條線自己算跟半平面的交點。
   */
  _clipSquareToHalfPlane(anchor, normal, sign) {
    const half = this.domainWidth / 2;
    const square = [
      { x: -half, y: -half }, { x: half, y: -half },
      { x: half, y: half }, { x: -half, y: half },
    ];
    const EPS = 1e-9;
    const side = (P) => sign * ((P.x - anchor.x) * normal.x + (P.y - anchor.y) * normal.y);

    let poly = square;
    const out = [];
    for (let i = 0; i < poly.length; i++) {
      const cur = poly[i];
      const nxt = poly[(i + 1) % poly.length];
      const curIn = side(cur) >= -EPS;
      const nxtIn = side(nxt) >= -EPS;
      if (curIn) out.push(cur);
      if (curIn !== nxtIn) {
        const sCur = side(cur);
        const sNxt = side(nxt);
        const t = sCur / (sCur - sNxt);
        out.push({ x: cur.x + (nxt.x - cur.x) * t, y: cur.y + (nxt.y - cur.y) * t });
      }
    }
    return out;
  }

  /** 把 world 座標多邊形轉成目前局部座標系的 canvas path 並 clip。 */
  _clipToPolygon(polygon) {
    const ctx = this.ctx;
    if (!polygon || polygon.length < 3) {
      // 空交集（例如錨點/角度組合讓整個方框都在另一側），clip 成一個
      // 零面積的路徑，後續繪製自然什麼都畫不出來，不用另外特判跳過。
      ctx.beginPath();
      ctx.rect(0, 0, 0, 0);
      ctx.clip();
      return;
    }
    ctx.beginPath();
    polygon.forEach((p, i) => {
      const lp = this._worldToLocal(p.x, p.y);
      if (i === 0) ctx.moveTo(lp.x, lp.y); else ctx.lineTo(lp.x, lp.y);
    });
    ctx.closePath();
    ctx.clip();
  }

  // ---------------------------------------------------------------------
  // 主要進入點
  // ---------------------------------------------------------------------

  /**
   * state: {
   *   scene: 'point'|'line'|'double'|'reflection'|'refraction'|'diffraction',
   *   frequency, waveSpeed, time,          // 主波源（Reflection/Refraction/
   *                                        // Diffraction 情境固定用 Line，
   *                                        // 除非 primarySourceType 指定為 point）
   *   primarySourceType: 'point'|'line',   // Reflection/Diffraction 情境下，
   *                                        // 目前實際選用的波源類型
   *   point: { x, y },                     // scene==='point' 或 primary 為 point 時
   *   line:  { y },                        // scene==='line' 或 primary 為 line 時
   *   double: { leftX, rightX, y, reversed },
   *   reflection: { angleDeg, anchorY },
   *   refraction: { angleDeg, anchorY, speedRatio },
   *   diffraction: { mode, anchorY, slitWidth, obstacleWidth },
   * }
   */
  draw(state) {
    if (!this._visible) return;
    this._clear();

    const ctx = this.ctx;
    const fg = this.colorScheme === 'light' ? '#000000' : '#ffffff';
    this._fg = fg;

    ctx.save();
    ctx.translate(this._cx, this._cy);
    ctx.rotate((this.rotationDeg * Math.PI) / 180);

    // 水槽外框
    ctx.strokeStyle = fg;
    ctx.lineWidth = 2;
    ctx.strokeRect(-this._squareSize / 2, -this._squareSize / 2, this._squareSize, this._squareSize);

    ctx.save();
    ctx.beginPath();
    ctx.rect(-this._squareSize / 2, -this._squareSize / 2, this._squareSize, this._squareSize);
    ctx.clip(); // 全域裁切：任何情境的線都不畫出方框外

    const frequency = state.frequency;
    const waveSpeed = state.waveSpeed;
    const time = state.time || 0;
    const wavelength = frequency > 0 ? waveSpeed / frequency : 0;

    // fdtd-152：脈衝模式的發射窗口資訊，見 _isEmissionActive() 說明。
    // state 沒有提供（呼叫端還沒串上，例如目前的 Refraction/Diffraction）
    // 時是 null，各 _draw*Wavefronts() 沿用修正前的行為，不受影響。
    const pulseCtx = state.sourceMode
      ? {
          mode: state.sourceMode,
          pulseCount: state.pulseCount,
          pulseGap: state.pulseGap,
          startTime: state.startTime || 0,
          frequency,
          time,
          nowTime: time, // fdtd-156：真正的現在時刻，跟 time 一樣（這裡沒有平移）
          waveSpeed,
        }
      : null;

    switch (state.scene) {
      case 'point':
        this._drawPointWavefronts(state.point, wavelength, this._mod(waveSpeed * time, wavelength), true, null, pulseCtx);
        break;
      case 'line':
        this._drawPlaneWavefronts(
          { x: 0, y: state.line.y }, { x: 0, y: 1 }, wavelength,
          this._mod((waveSpeed * time), wavelength), false, null, pulseCtx
        );
        this._drawSourceMarkerLine(state.line.y);
        break;
      case 'double':
        this._drawDoubleScene(state.double, wavelength, time, waveSpeed, pulseCtx);
        break;
      case 'reflection':
        this._drawReflectionScene(state, wavelength, pulseCtx);
        break;
      case 'refraction':
        this._drawRefractionScene(state);
        break;
      case 'diffraction':
        this._drawDiffractionScene(state, wavelength);
        break;
    }

    ctx.restore(); // 解除方框 clip
    ctx.restore(); // 解除 translate/rotate
  }

  _mod(a, m) {
    if (!(m > 0)) return 0;
    return ((a % m) + m) % m;
  }

  /**
   * fdtd-152：脈衝模式修正。之前 draw() 完全沒有讀波源的連續/脈衝狀態
   * （state 裡也沒有這個欄位），永遠照連續模式畫出從波源到畫面邊緣的
   * 整族波前——脈衝模式下這是錯的，波源只在 burst 窗口內真正發射過，
   * 畫面應該只呈現「確實被發射過、而且還沒傳出畫面」的那幾圈/那幾條，
   * 不是無限延伸。
   *
   * 做法：每一圈/每一條波前線都對應一個「發射時刻」`tEmit = time -
   * 傳播距離/waveSpeed`（距離波源多遠，就代表是多早之前發射的）。
   * 連續模式：只要 tEmit 在波源啟動之後就算數（維持原本行為）。
   * 脈衝模式：`tEmit` 要落在某一次 burst 窗口內才算數，邏輯跟
   * FDTDWaveField._getPulseActiveWindow() 完全對應（同一個
   * burstDuration = pulseCount/frequency、cycleDuration = burstDuration
   * + pulseGap 的週期性窗口判斷），確保「理想線圖」跟實際物理場的脈衝
   * 開關時間一致，不是自己另外湊一套。
   *
   * pulse 為 null（呼叫端沒有提供脈衝資訊）時永遠回傳 true，維持修正前
   * 的行為——這是刻意的向下相容設計，Refraction／Diffraction 這輪還沒
   * 串上這個機制的呼叫路徑不會受影響、不會意外改變行為。
   */
  /**
   * fdtd-155~160：早期版本試過「週期性重複、只認目前週期」（避免歷史
   * burst 疊加成一片）跟各種配套修正（`nowTime`／`noCycleRestriction`
   * ……），過程中反覆出現同步問題，細節見 CHANGELOG-155~160.md。
   *
   * fdtd-164：使用者直接定案——脈衝模式不需要自動週期性重複，改成
   * 單次觸發（每次 `triggerPulse()` 開一個窗口，過了就靜默，不會自動
   * 開下一個）。physics 端（`FDTDWaveField._getPulseActiveWindow()`）
   * 已經改成這個語意，這裡完全對應：不再需要「週期索引」這個概念，
   * 只要問「這個發射時刻，是不是落在『目前這一次』的窗口
   * `[startTime, startTime+burstDuration)` 內」，不用管歷史週期、不用
   * 分 `time`/`nowTime`、不用 `noCycleRestriction`——一大堆複雜度直接
   * 消失，因為它們原本存在的理由（處理「週期性重複」帶來的同步問題）
   * 本身不存在了。
   */
  _isEmissionActive(tEmit, pulse) {
    if (!pulse) return true;
    const startTime = pulse.startTime || 0;
    if (tEmit < startTime - 1e-9) return false;
    if (pulse.mode !== 'pulse') return true;
    const frequency = pulse.frequency;
    if (!(frequency > 0)) return false;
    const burstDuration = pulse.pulseCount / frequency;
    if (!(burstDuration > 0)) return false;
    return tEmit < startTime + burstDuration;
  }


  // ---------------------------------------------------------------------
  // 基礎波前族：點波源同心圓 / 平面波平行線
  // ---------------------------------------------------------------------

  /**
   * 點波源理想波前：以 point 為圓心、間距 λ 的同心圓。phaseDistance 是
   * 已經算好（mod 過）的相位距離，不同呼叫端自己決定怎麼算（一般情境
   * 用 waveSpeed*time mod λ；反相 Double 額外加 λ/2；Huygens 次波源
   * 額外扣掉波抵達次波源的傳播時間）。
   */
  /**
   * drawTroughDashed（這輪對話新增，預設 false）：只有干涉模式的
   * 完美線圖會傳 true——除了原本每隔一個波長畫一圈的「波峰」實線，
   * 額外在半波長偏移處（phaseDistance + wavelength/2）多畫一族虛線
   * 圈代表「波谷」。半波長偏移是否等於波谷，跟 _drawDoubleScene()
   * 裡 reversed（反相）用同一個 halfLambda 概念代表「差半個週期」
   * 是同一套物理，不是另外發明的規則。
   *
   * 只有這個參數為 true 時才會多畫這一族虛線，其他呼叫端（單點波源、
   * 反射、折射）完全不受影響，維持原本只畫波峰的行為。
   *
   * 白底模式（colorScheme==='light'）線會稍微加粗——這輪對話特別
   * 提醒的：白底上同樣的顏色/線寬視覺對比會比黑底弱，尤其虛線本來
   * 線段就比較破碎，需要更粗一點才不會糊成一片看不清楚。
   */
  _drawPointWavefronts(point, wavelength, phaseDistance, drawMarker = true, colorOverride = null, pulseCtx = null, drawTroughDashed = false) {
    const ctx = this.ctx;
    const p = this._worldToLocal(point.x, point.y);
    const color = colorOverride || this._fg;
    const isLight = this.colorScheme === 'light';

    if (drawMarker) {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 4, 0, Math.PI * 2);
      ctx.fill();
    }

    if (!(wavelength > 0)) return;

    const maxRadius = Math.hypot(this.domainWidth, this.domainHeight); // 涵蓋方框對角線，保守夠用
    ctx.strokeStyle = color;

    // 波峰：實線，每隔一個波長一圈（原本就有的行為，完全不變）。
    ctx.setLineDash([]);
    ctx.lineWidth = isLight ? 2 : 1.5;
    for (let r = phaseDistance; r < maxRadius; r += wavelength) {
      if (r <= 1e-4) continue; // 跳過半徑 0（波源正中央的退化圓）
      if (pulseCtx) {
        const tEmit = pulseCtx.time - r / pulseCtx.waveSpeed;
        if (!this._isEmissionActive(tEmit, pulseCtx)) continue;
      }
      ctx.beginPath();
      ctx.arc(p.x, p.y, r * this._scale, 0, Math.PI * 2);
      ctx.stroke();
    }

    // 波谷：虛線，偏移半個波長，只有 drawTroughDashed=true 才畫。
    if (drawTroughDashed) {
      const halfLambda = wavelength / 2;
      ctx.setLineDash(isLight ? [7, 5] : [6, 4]);
      ctx.lineWidth = isLight ? 1.8 : 1.3;
      for (let r = phaseDistance + halfLambda; r < maxRadius; r += wavelength) {
        if (r <= 1e-4) continue;
        if (pulseCtx) {
          const tEmit = pulseCtx.time - r / pulseCtx.waveSpeed;
          if (!this._isEmissionActive(tEmit, pulseCtx)) continue;
        }
        ctx.beginPath();
        ctx.arc(p.x, p.y, r * this._scale, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.setLineDash([]); // 重設，避免影響呼叫端接下來的其他繪製
    }
  }

  /**
   * 平面波理想波前：一族間距 λ、垂直於 dir（單位向量）的直線，從
   * anchor 沿 dir 方向每 λ 一條，phaseDistance 是已經算好（mod 過）的
   * 起始偏移。畫成「無限長」直線（超出方框的部分交給外層 clip 處理），
   * 不用自己算線段跟方框的交點。
   *
   * bidirectional：預設 false，只往 +dir 方向掃（s>=phaseDistance），
   * 適用「真實波源」——波源後面本來就沒有波，s<0 沒有物理意義。
   * Reflection／Refraction 用的是「虛擬波源」（鏡像錨點／折射錨點），
   * 錨點本身通常落在畫面看不到的一側，波前家族要同時往 +dir 跟 -dir
   * 兩個方向掃，才能涵蓋界面上所有需要銜接的位置——只掃單一方向會
   * 漏掉一部分交界處的線，造成入射/折射線在界面上對不起來（銜接處
   * 出現缺口），這是這輪修正的重點，呼叫端見 _drawReflectionScene()
   * 跟 _drawRefractionScene()。
   */
  /**
   * fdtd-157：新增 causalClip 參數（預設 null，不影響任何現有呼叫端）。
   *
   * 只有折射情境的折射族會用到：單一 P0/t0 的相位模型，只在「已經
   * 進入穩態、整條界面都持續在透射」時才對——波源剛開始發射（或脈衝
   * 每次 burst 剛開始）的當下，入射波其實是沿著界面（斜的）逐點掃過
   * 去的，還沒掃到的界面段落，理論上不該有任何折射波，但舊實作是
   * 每條折射波前線都畫成貫穿整個畫面的無限長平面波，等於假設「整條
   * 界面已經透射很久了」，這在剛開始（或脈衝每次重來）時是錯的，
   * 造成折射線延伸到入射波其實還沒到的地方，跟入射線接不起來。
   *
   * causalClip(s) 回傳 `{ point, sign }`：這條線只在
   * `dot(P - point, tangent) * sign >= 0` 的那一段才畫（point 是世界
   * 座標，落在這條線本身之上——見 _drawRefractionScene() 裡怎麼算）。
   */
  _drawPlaneWavefronts(anchor, dir, wavelength, phaseDistance, bidirectional = false, colorOverride = null, pulseCtx = null, causalClip = null) {
    if (!(wavelength > 0)) return;
    const ctx = this.ctx;
    const tangent = { x: -dir.y, y: dir.x };
    const BIG = (this.domainWidth + this.domainHeight) * 2; // 保證線段兩端都畫出方框外
    const maxDist = this.domainWidth + this.domainHeight;
    const startS = bidirectional
      ? phaseDistance - Math.ceil(maxDist / wavelength) * wavelength
      : phaseDistance;

    ctx.strokeStyle = colorOverride || this._fg;
    ctx.lineWidth = 1.5;

    for (let s = startS; s < maxDist; s += wavelength) {
      if (Math.abs(s) <= 1e-4) continue;
      if (pulseCtx) {
        const tEmit = pulseCtx.time - Math.abs(s) / pulseCtx.waveSpeed;
        if (!this._isEmissionActive(tEmit, pulseCtx)) continue;
      }
      const base = { x: anchor.x + dir.x * s, y: anchor.y + dir.y * s };

      let tMin = -BIG;
      let tMax = BIG;
      if (causalClip) {
        const c = causalClip(s);
        if (c) {
          const relX = c.point.x - base.x;
          const relY = c.point.y - base.y;
          const tCross = relX * tangent.x + relY * tangent.y; // tangent 是單位向量，直接投影即可
          if (c.sign > 0) tMin = Math.max(tMin, tCross);
          else tMax = Math.min(tMax, tCross);
        }
      }
      if (tMin >= tMax) continue; // 這條線在可視範圍內完全不存在（還沒被透射到）

      const p1 = this._worldToLocal(base.x + tangent.x * tMin, base.y + tangent.y * tMin);
      const p2 = this._worldToLocal(base.x + tangent.x * tMax, base.y + tangent.y * tMax);
      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.stroke();
    }
  }

  /** 線波源標記：波源那條線本身，實心加粗，跟波前線區分開來。 */
  _drawSourceMarkerLine(y) {
    const ctx = this.ctx;
    const half = this._squareSize / 2;
    const ly = this._worldToLocal(0, y).y;
    ctx.save();
    ctx.strokeStyle = this._fg;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(-half, ly);
    ctx.lineTo(half, ly);
    ctx.stroke();
    ctx.restore();
  }

  // ---------------------------------------------------------------------
  // Double Source
  // ---------------------------------------------------------------------

  /**
   * 兩個點波源各自的同心圓。反相（reversed）時右側波源的圓額外位移
   * λ/2——這正是「反相」的幾何意義（波峰對波谷），兩組圓交錯出來的
   * 花紋本身就是干涉圖樣，不需要另外算建設性/破壞性干涉線的位置。
   */
  /**
   * 這輪對話：左右波源分別上色（左＝橘/sourceLeft，右＝藍/sourceRight，
   * 固定不隨反相/同相改變），並且波峰/波谷分開畫（波峰實線、波谷
   * 虛線，drawTroughDashed=true），方便老師指出建設性/破壞性干涉
   * 分別是哪兩種波前相遇。
   */
  _drawDoubleScene(double, wavelength, time, waveSpeed, pulseCtx = null) {
    if (!double) return;
    const basePhase = this._mod(waveSpeed * time, wavelength);
    const halfLambda = wavelength > 0 ? wavelength / 2 : 0;

    // 跟反射/折射/繞射場景一致：色彩是否套用，交給既有的「🌈 套色
    // 標示」教師開關（this.dualColorMode）決定，不是干涉情境自己
    // 另外寫死一定開——關掉時退回原本的單色（colorOverride=null）。
    const leftColor  = this.dualColorMode ? this._roleColor('sourceLeft')  : null;
    const rightColor = this.dualColorMode ? this._roleColor('sourceRight') : null;

    this._drawPointWavefronts({ x: double.leftX, y: double.y }, wavelength, basePhase, true, leftColor, pulseCtx, this.showTrough);
    const rightPhase = double.reversed ? this._mod(basePhase + halfLambda, wavelength) : basePhase;
    this._drawPointWavefronts({ x: double.rightX, y: double.y }, wavelength, rightPhase, true, rightColor, pulseCtx, this.showTrough);
  }

  // ---------------------------------------------------------------------
  // Reflection：鏡像波源法
  // ---------------------------------------------------------------------

  /**
   * 反射鏡幾何：過 anchor=(0,anchorY)、角度 angleDeg 的直線。
   * tangent＝沿鏡面方向，normal＝鏡面法向量。跟 FDTDWaveField.js /
   * main.js 用的是同一個角度定義（跟水平方向/x軸的夾角）。
   */
  _mirrorGeometry(angleDeg, anchorY) {
    const rad = (angleDeg * Math.PI) / 180;
    return {
      anchor: { x: 0, y: anchorY },
      tangent: { x: Math.cos(rad), y: Math.sin(rad) },
      normal: { x: -Math.sin(rad), y: Math.cos(rad) },
    };
  }

  /**
   * Reflection 情境：真實波源（點或線）+ 鏡像波源，兩者共用同一個
   * clip（只保留波源那一側，鏡子後面沒有波）。
   *
   * 相位（這輪還原）：FDTDWaveField 的反射板邊界條件這輪從 Neumann
   * 改回 Dirichlet（見 FDTDWaveField.js 開頭的決策紀錄——Neumann 物理
   * 上可能更精確，但教學情境下干涉圖樣太不明顯，老師反映「感覺不到
   * 反射」，教學效果優先，改回 Dirichlet）。Dirichlet 邊界要求鏡像
   * 波源「振幅反號」才能讓邊界上入射+反射恆為 0，等效於相位多加半個
   * 波長（sin(x+π)=-sin(x)），這裡用 reflectedPhase 實作，要跟
   * FDTDWaveField 的實際物理保持一致，不是各自表述。
   */
  /**
   * 這輪對話修正：線波源反射的入射/反射波前線在鏡面上不連接（實測
   * 0% 相接率，間隔最大到幾百 mm）。根因跟折射在 fdtd-161 之前的
   * 問題一模一樣——入射族（真實波源）跟反射族（鏡像波源）是兩個各自
   * 獨立算 phase/position 的 `_drawPlaneWavefronts()` 呼叫，即使兩者
   * 都有做「雙向掃描」（見 _drawPlaneWavefronts() 開頭的說明），仍然
   * 沒有辦法保證兩個獨立參數化在鏡面上剛好對齊。
   *
   * 點波源分支完全沒有這個問題，維持原樣不動——純幾何驗證過：鏡面上
   * 任一點，到真實波源的距離恆等於到鏡像波源的距離（浮點精度等級的
   * 相等，不是近似），圓弧波前的連接是反射對稱性本身保證的，不需要
   * 額外處理。只有線波源（平面波）才需要這輪的修正。
   */
  _drawReflectionScene(state, wavelength, pulseCtx = null) {
    const { angleDeg, anchorY } = state.reflection || {};
    if (angleDeg == null) return;
    const { anchor, normal } = this._mirrorGeometry(angleDeg, anchorY);

    const isPoint = state.primarySourceType === 'point';
    const sourcePoint = isPoint ? state.point : { x: 0, y: state.line.y };

    const sourceSide = TopTeachingOverlay._dot(
      TopTeachingOverlay._sub(sourcePoint, anchor), normal
    );
    const sign = sourceSide >= 0 ? 1 : -1;

    const ctx = this.ctx;
    const time = state.time || 0;
    const waveSpeed = state.waveSpeed;
    const incidentColor  = this.dualColorMode ? this._roleColor('incident')  : null;
    const reflectedColor = this.dualColorMode ? this._roleColor('reflected') : null;

    if (isPoint) {
      const phase = this._mod(waveSpeed * time, wavelength);
      const reflectedPhase = this._mod(phase + wavelength / 2, wavelength); // Dirichlet 反號＝相位多加半個波長
      ctx.save();
      this._clipToPolygon(this._clipSquareToHalfPlane(anchor, normal, sign));
      this._drawPointWavefronts(sourcePoint, wavelength, phase, true, incidentColor, pulseCtx);
      const virtualPoint = TopTeachingOverlay._reflectPointAcrossLine(sourcePoint, anchor, normal);
      this._drawPointWavefronts(virtualPoint, wavelength, reflectedPhase, false, reflectedColor, pulseCtx);
      ctx.restore();
    } else if (Math.abs(normal.x) < 1e-6) {
      // 退化情況：鏡面水平，跟入射波前線平行，沒有單一交點，沿用
      // P0/t0 單點參考模型（跟折射的法向入射退化情況同一套邏輯）。
      this._drawReflectionScene_normalIncidence(
        anchor, normal, sourcePoint, sign, waveSpeed, wavelength, time, pulseCtx, incidentColor, reflectedColor
      );
    } else {
      this._drawReflectionScene_oblique(
        anchor, normal, sourcePoint, sign, waveSpeed, wavelength, time, pulseCtx, incidentColor, reflectedColor
      );
    }

    // 鏡面本身：畫一條參考線，幫助老師辨認鏡面位置/角度。
    this._strokeInfiniteLine(anchor, { x: normal.y, y: -normal.x });

    if (isPoint) this._markPoint(sourcePoint);
    else this._drawSourceMarkerLineIfVisible(sourcePoint.y);
  }

  /**
   * 一般（斜向）鏡面的線波源反射——每一條入射波前線（水平線
   * y=sourcePoint.y+s）直接解出跟鏡面的交點 P，入射段跟反射段都從
   * 這個「同一個 P」出發，這是 Huygens 原理的標準畫法：波前抵達
   * 邊界的那個點，本身就是新（反射）波前的起點，跟折射情境「transmission
   * continuity」是同一個圖學原則，不是巧合——一開始這裡誤用了
   * 「相位多加半個波長，另外算一個交點」的做法，想把 Dirichlet 邊界
   * 的相位反轉也反映到交點位置上，結果反而把兩段線拆到不同點，
   * 破壞了連接（0% 相接率）。相位反轉這件事，影響的是「這條反射線
   * 對應完整波形裡的哪一個相位」，不影響「這條線該從哪個幾何點畫
   * 出去」——這兩者是分開的問題，這裡修正為統一從同一個 P 出發。
   */
  _drawReflectionScene_oblique(
    anchor, normal, sourcePoint, sign, waveSpeed, wavelength, time, pulseCtx,
    incidentColor, reflectedColor
  ) {
    if (!(wavelength > 0)) return;
    const ctx = this.ctx;
    const maxDist = this.domainWidth + this.domainHeight;
    const BIG = maxDist * 2;
    const phase = this._mod(waveSpeed * time, wavelength);
    const dir = { x: 0, y: 1 };
    const reflectedDir = TopTeachingOverlay._reflectVectorAcrossNormal(dir, normal);

    ctx.save();
    this._clipToPolygon([
      { x: -this.domainWidth / 2, y: -this.domainHeight / 2 },
      { x: this.domainWidth / 2, y: -this.domainHeight / 2 },
      { x: this.domainWidth / 2, y: this.domainHeight / 2 },
      { x: -this.domainWidth / 2, y: this.domainHeight / 2 },
    ]);

    for (let s = phase; s < maxDist; s += wavelength) {
      if (s <= 1e-4) continue;
      if (pulseCtx) {
        const tEmit = pulseCtx.time - s / pulseCtx.waveSpeed;
        if (!this._isEmissionActive(tEmit, pulseCtx)) continue;
      }

      // 共用交點：水平線 y=sourcePoint.y+s 解鏡面交點，入射段跟反射
      // 段都從這一個 P 出發，跟折射情境完全同一套公式跟原則。
      const yLine = sourcePoint.y + s;
      const xCross = anchor.x - (normal.y * (yLine - anchor.y)) / normal.x;
      const P = { x: xCross, y: yLine };

      // 入射段：往「跟 sign 同號」的方向延伸（水平線，只有 +x/-x 兩種可能）。
      const probe1 = { x: P.x + 1, y: P.y };
      const side1 = TopTeachingOverlay._dot(TopTeachingOverlay._sub(probe1, anchor), normal) >= 0 ? 1 : -1;
      const incDir = side1 === sign ? { x: 1, y: 0 } : { x: -1, y: 0 };
      this._strokeRay(P, incDir, BIG, incidentColor);

      // 反射段：從同一個 P 出發，畫垂直於反射傳播方向的切線（波前線
      // 本身，不是傳播方向——跟折射段同一個原則，fdtd-161 修過的
      // 同一類 bug，這裡從一開始就用對的方式寫）。反射波跟入射波在
      // 同一側（都是 sign，波源那一側），不像折射要跨到另一側介質。
      const reflTangent = { x: -reflectedDir.y, y: reflectedDir.x };
      const probe2 = TopTeachingOverlay._add(P, reflTangent);
      const side2 = TopTeachingOverlay._dot(TopTeachingOverlay._sub(probe2, anchor), normal) >= 0 ? 1 : -1;
      const reflDir = side2 === sign ? reflTangent : TopTeachingOverlay._scaleVec(reflTangent, -1);
      this._strokeRay(P, reflDir, BIG, reflectedColor);
    }

    ctx.restore();
  }

  /**
   * 退化情況：鏡面水平（angleDeg=0），跟入射波前線平行，整條入射
   * 波前線同時抵達鏡面，沒有單一交點——沿用 P0/t0 單點參考模型（對
   * 這個特例本來就精確，不是近似），跟折射的法向入射處理同一套邏輯。
   */
  _drawReflectionScene_normalIncidence(
    anchor, normal, sourcePoint, sign, waveSpeed, wavelength, time, pulseCtx,
    incidentColor, reflectedColor
  ) {
    const ctx = this.ctx;
    const dir = { x: 0, y: 1 };
    const phase = this._mod(waveSpeed * time, wavelength);

    ctx.save();
    this._clipToPolygon(this._clipSquareToHalfPlane(anchor, normal, sign));
    this._drawPlaneWavefronts(sourcePoint, dir, wavelength, phase, false, incidentColor, pulseCtx);

    if (wavelength > 0) {
      const reflectedDir = TopTeachingOverlay._reflectVectorAcrossNormal(dir, normal);
      const reflectedPhase = this._mod(phase + wavelength / 2, wavelength);
      // 法向入射時，源軸（x=0）跟鏡面的交點就是 anchor 本身。
      this._drawPlaneWavefronts(anchor, reflectedDir, wavelength, reflectedPhase, true, reflectedColor, pulseCtx);
    }
    ctx.restore();
  }

  // ---------------------------------------------------------------------
  // Refraction：只支援線波源，向量版 Snell's law
  // ---------------------------------------------------------------------

  /**
   * 向量版 Snell's law：dir（單位向量，入射方向）打到法向量 normal
   * （指向介質 2 那一側）的界面，回傳折射方向（單位向量）。speedRatio
   * = v2/v1。全反射（sin(折射角) > 1）時回傳 null，呼叫端要處理。
   */
  _computeRefractedDirection(dir, normal, speedRatio) {
    const tangent = { x: -normal.y, y: normal.x };
    const cosI = TopTeachingOverlay._dot(dir, normal);
    const sinI = TopTeachingOverlay._dot(dir, tangent);
    const sinT = sinI * speedRatio;
    if (Math.abs(sinT) > 1) return null; // 全反射，這輪不處理，見呼叫端
    const cosT = Math.sqrt(Math.max(0, 1 - sinT * sinT)) * (cosI >= 0 ? 1 : -1);
    return TopTeachingOverlay._add(
      TopTeachingOverlay._scaleVec(normal, cosT),
      TopTeachingOverlay._scaleVec(tangent, sinT)
    );
  }

  /**
   * Refraction 情境（線波源限定，見檔案開頭說明）。介質 1（波源那側）
   * 波速 waveSpeed，介質 2（signedDistance>=0 那側，跟
   * FDTDWaveField._buildCField() 同一個判斷式）波速
   * waveSpeed*speedRatio。
   *
   * fdtd-154~160：舊做法把入射／折射當成兩個各自獨立算相位的波前族
   * （折射族用一個共用的參考點 P0 跟時間差 t0，整族沿用同一個
   * phase2），兩族各自的脈衝閘門、週期判斷只要有一點點沒對齊（時間
   * 平移、週期邊界、causal clip 的邊界……），就會讓兩族在界面上兜不
   * 起來——這幾輪反覆出現的斷線、脈衝消失，根本原因都是「兩段分開算，
   * 事後才想辦法讓它們同步」這個架構本身。
   *
   * fdtd-161：改成使用者建議的做法——每一條入射波前線，直接用界面的
   * 直線方程算出它跟界面的交點 P，入射段跟折射段都從同一個 P 出發，
   * 用同一個 tEmit、同一次 _isEmissionActive() 判斷要不要畫——兩段
   * 是不是同時存在，不再是「兩個獨立計算是否剛好一致」，而是「本來
   * 就是同一個判斷式」，架構上就不可能不同步。相位連續性（折射波前
   * 間距是否等於 wavelength2）由 Snell's law 保證（_computeRefractedDirection
   * 算出的方向本身就滿足切向波向量匹配，跟這裡怎麼畫無關，這部分
   * fdtd-157 的推導已經驗證過，不用重新證明）。
   *
   * 特例：入射方向垂直打在界面上（法向入射，角度=0，界面水平，跟
   * 入射波前線互相平行）時，「一條入射波前線跟界面只交於一點」這個
   * 前提不成立（整條線同時抵達界面），改用舊的、對這個特例本來就精確
   * 的 P0/t0 單點參考模型當退化情況處理。
   */
  _drawRefractionScene(state) {
    const { angleDeg, anchorY, speedRatio } = state.refraction || {};
    if (angleDeg == null || !state.line) return;

    const { anchor, normal } = this._mirrorGeometry(angleDeg, anchorY);
    const waveSpeed1 = state.waveSpeed;
    const waveSpeed2 = waveSpeed1 * speedRatio;
    const frequency = state.frequency;
    const wavelength1 = frequency > 0 ? waveSpeed1 / frequency : 0;
    const time = state.time || 0;

    const sourcePoint = { x: 0, y: state.line.y };
    const dir = { x: 0, y: 1 };

    const sourceSide = TopTeachingOverlay._dot(TopTeachingOverlay._sub(sourcePoint, anchor), normal);
    const sign1 = sourceSide >= 0 ? 1 : -1; // 介質 1（波源側）
    const sign2 = -sign1;                    // 介質 2

    const ctx = this.ctx;
    const incidentColor  = this.dualColorMode ? this._roleColor('incident')  : null;
    const refractedColor = this.dualColorMode ? this._roleColor('refracted') : null;
    const reflectedColor = this.dualColorMode ? this._roleColor('reflected') : null;

    const pulseCtx = state.sourceMode
      ? { mode: state.sourceMode, pulseCount: state.pulseCount, pulseGap: state.pulseGap,
          startTime: state.startTime || 0, frequency, time, nowTime: time, waveSpeed: waveSpeed1 }
      : null;

    const refractedDir = this._computeRefractedDirection(dir, normal, speedRatio);

    // 介面反射分量（可選，預設關閉）：完全在介質 1 那一側，不涉及跨
    // 介質連接，維持原本鏡像波源族的做法，不用套用這輪的新架構。
    if (this.showRefractionReflection) {
      ctx.save();
      this._clipToPolygon(this._clipSquareToHalfPlane(anchor, normal, sign1));
      const phase1 = this._mod(waveSpeed1 * time, wavelength1);
      const virtualAnchor = TopTeachingOverlay._reflectPointAcrossLine(sourcePoint, anchor, normal);
      const virtualDir = TopTeachingOverlay._reflectVectorAcrossNormal(dir, normal);
      this._drawPlaneWavefronts(virtualAnchor, virtualDir, wavelength1, phase1, true, reflectedColor, pulseCtx);
      ctx.restore();
    }

    if (Math.abs(normal.x) < 1e-6) {
      // 退化情況：法向入射（界面水平、跟入射波前線平行），單一交點的
      // 前提不成立，回退到 P0/t0 單點參考模型——對這個特例本來就精確
      // （界面上每一點的抵達時間都相同，不是近似）。
      this._drawRefractionScene_normalIncidence(
        state, anchor, normal, sourcePoint, dir, sign1, sign2,
        waveSpeed1, waveSpeed2, wavelength1, time, pulseCtx,
        incidentColor, refractedColor, refractedDir
      );
    } else {
      this._drawRefractionScene_oblique(
        anchor, normal, sourcePoint, sign1, sign2,
        waveSpeed1, wavelength1, time, pulseCtx,
        incidentColor, refractedColor, refractedDir
      );
    }

    this._strokeInfiniteLine(anchor, { x: normal.y, y: -normal.x });
    this._drawSourceMarkerLineIfVisible(sourcePoint.y);
  }

  /**
   * fdtd-161：一般（斜向）入射的折射繪製——每一條入射波前線（水平線
   * y=sourcePoint.y+s）直接解出跟界面的交點 P，入射段跟折射段都從
   * 這個 P 出發，用同一個 tEmit／同一次 _isEmissionActive() 判斷。
   */
  _drawRefractionScene_oblique(
    anchor, normal, sourcePoint, sign1, sign2,
    waveSpeed1, wavelength1, time, pulseCtx,
    incidentColor, refractedColor, refractedDir
  ) {
    if (!(wavelength1 > 0)) return;
    const ctx = this.ctx;
    const maxDist = this.domainWidth + this.domainHeight;
    const BIG = maxDist * 2;
    const phase1 = this._mod(waveSpeed1 * time, wavelength1);

    ctx.save();
    this._clipToPolygon([
      { x: -this.domainWidth / 2, y: -this.domainHeight / 2 },
      { x: this.domainWidth / 2, y: -this.domainHeight / 2 },
      { x: this.domainWidth / 2, y: this.domainHeight / 2 },
      { x: -this.domainWidth / 2, y: this.domainHeight / 2 },
    ]);

    for (let s = phase1; s < maxDist; s += wavelength1) {
      if (s <= 1e-4) continue;
      if (pulseCtx) {
        const tEmit = pulseCtx.time - s / pulseCtx.waveSpeed;
        if (!this._isEmissionActive(tEmit, pulseCtx)) continue;
      }

      const yLine = sourcePoint.y + s; // dir=(0,1) 固定，入射波前是水平線
      // 界面方程：normal.x*(x-anchor.x) + normal.y*(y-anchor.y) = 0，
      // 代入 y=yLine 解 x（呼叫端已經確保 |normal.x| 夠大，不會除以 0）。
      const xCross = anchor.x - (normal.y * (yLine - anchor.y)) / normal.x;
      const P = { x: xCross, y: yLine };

      // 入射段：往「跟 sign1 同號」的方向延伸（水平線，只有 +x/-x 兩種可能）。
      const probe1 = { x: P.x + 1, y: P.y };
      const side1 = TopTeachingOverlay._dot(TopTeachingOverlay._sub(probe1, anchor), normal) >= 0 ? 1 : -1;
      const incDir = side1 === sign1 ? { x: 1, y: 0 } : { x: -1, y: 0 };
      this._strokeRay(P, incDir, BIG, incidentColor);

      // 折射段：從同一個交點 P 出發，畫波前線本身——波前是垂直於
      // 「傳播方向」refractedDir 的線，不是沿著 refractedDir 畫（那樣
      // 畫出來的是一條指出「波往哪裡走」的射線，不是「這一瞬間波峰在
      // 哪裡」的波前，兩者是垂直關係，畫錯會讓角度看起來完全不對，
      // 跟 Snell's law 的實際計算結果對不上，即使角度本身算得完全
      // 正確也一樣——入射段已經正確用垂直於 dir=(0,1) 的方向
      // （±1,0）在畫，折射段這裡要用同樣的邏輯，垂直於 refractedDir。
      // 全反射（refractedDir=null）時這條線本來就不存在，跳過。
      if (refractedDir) {
        const refTangent = { x: -refractedDir.y, y: refractedDir.x }; // 垂直於傳播方向，這才是波前線的方向
        const probe2 = TopTeachingOverlay._add(P, refTangent);
        const side2 = TopTeachingOverlay._dot(TopTeachingOverlay._sub(probe2, anchor), normal) >= 0 ? 1 : -1;
        const refDir = side2 === sign2 ? refTangent : TopTeachingOverlay._scaleVec(refTangent, -1);
        this._strokeRay(P, refDir, BIG, refractedColor);
      }
    }

    ctx.restore();
  }

  /**
   * fdtd-161：法向入射（角度=0，界面跟入射波前線平行）的退化情況——
   * 每條入射波前線整條同時抵達界面，沒有單一交點，沿用舊的 P0/t0
   * 單點參考模型（對這個特例本來就精確，不是近似）。
   */
  _drawRefractionScene_normalIncidence(
    state, anchor, normal, sourcePoint, dir, sign1, sign2,
    waveSpeed1, waveSpeed2, wavelength1, time, pulseCtx,
    incidentColor, refractedColor, refractedDir
  ) {
    const ctx = this.ctx;
    const frequency = state.frequency;
    const wavelength2 = frequency > 0 ? waveSpeed2 / frequency : 0;
    const phase1 = this._mod(waveSpeed1 * time, wavelength1);

    ctx.save();
    this._clipToPolygon(this._clipSquareToHalfPlane(anchor, normal, sign1));
    this._drawPlaneWavefronts(sourcePoint, dir, wavelength1, phase1, false, incidentColor, pulseCtx);
    ctx.restore();

    if (refractedDir && wavelength2 > 0) {
      const P0 = anchor; // 法向入射時，源軸（x=0）跟界面的交點就是 anchor 本身
      const distToP0 = TopTeachingOverlay._dot(TopTeachingOverlay._sub(P0, sourcePoint), dir);
      const t0 = waveSpeed1 > 0 ? distToP0 / waveSpeed1 : 0;
      const phase2 = this._mod(waveSpeed2 * (time - t0), wavelength2);
      const pulseCtx2 = pulseCtx ? { ...pulseCtx, time: time - t0, nowTime: time, waveSpeed: waveSpeed2 } : null;

      ctx.save();
      this._clipToPolygon(this._clipSquareToHalfPlane(anchor, normal, sign2));
      this._drawPlaneWavefronts(P0, refractedDir, wavelength2, phase2, true, refractedColor, pulseCtx2, null);
      ctx.restore();
    }
  }

  /**
   * fdtd-161：從 base 沿 dir 方向畫一條長度 length 的單一射線（世界座標）。
   * 取名 `_strokeRay` 不是 `_strokeSegment`——後者已經是既有的
   * 「畫兩個世界座標端點之間的線段」輔助函式（繞射擋板本體用），
   * 一開始沒注意到撞名，同一個 class body 裡後宣告的方法會蓋掉先宣告
   * 的，導致這裡的呼叫全部被導去舊函式、參數對不上、線永遠是預設
   * 白色——這就是折射線一度完全消失的直接原因，找到之後改名解決。
   */
  _strokeRay(base, dir, length, colorOverride) {
    const ctx = this.ctx;
    const p1 = this._worldToLocal(base.x, base.y);
    const p2 = this._worldToLocal(base.x + dir.x * length, base.y + dir.y * length);
    ctx.strokeStyle = colorOverride || this._fg;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y);
    ctx.lineTo(p2.x, p2.y);
    ctx.stroke();
  }

  // ---------------------------------------------------------------------
  // Diffraction：嚴格 Huygens-Fresnel 疊加（幾何包絡線法）
  // ---------------------------------------------------------------------

  /**
   * 波源（點或線）傳播到某個點 P 所需的時間。線波源沿 +y 方向前進，
   * 抵達任何一點只跟 y 座標差有關（跟 x 無關，因為波前本身是水平線，
   * 整條擋板同時被打到）；點波源則是直線距離除以波速。
   */
  _travelTimeTo(isPoint, sourcePoint, P, waveSpeed) {
    if (!(waveSpeed > 0)) return 0;
    const dist = isPoint ? Math.hypot(P.x - sourcePoint.x, P.y - sourcePoint.y) : (P.y - sourcePoint.y);
    return dist / waveSpeed;
  }

  /**
   * Diffraction 情境。擋板固定水平、在 anchorY（目前 UI 固定 0，不可調）。
   *
   * 嚴格推導（線波源／平面波入射，整條擋板同時抵達，見這輪對話的完整
   * 推導）：Huygens 原理下，「存活波前段」（Slit＝開口那段有限線段；
   * Obstacle＝障礙物兩側的兩段半無限線段）上每一點同時變成新的點波源，
   * 新波前＝這些點波源的圓形波前的包絡線（envelope）。對任意一點 P：
   *
   *   - P 正下方就落在存活波前段上 → 最近點＝正下方那一點 → 包絡線
   *     在這裡＝原本沒有擋板時完全一樣的直線波前（"平的"，直接延伸）。
   *   - P 正下方不在存活波前段上（被擋住的區域）→ 最近點＝存活波前段
   *     最近的端點 → 包絡線在這裡＝以那個端點為圓心的圓弧。
   *
   * 這個規則對 Slit 跟 Obstacle 是同一套邏輯，只是「哪一段是存活波前」
   * 不同，所以兩種模式共用同一套「三條垂直帶」結構，只差在哪一條帶
   * 是「直接延伸」、哪一條是「邊緣圓弧」：
   *
   *   - Slit：中央開口帶＝直接延伸（開口本身沒有阻擋，最近點就是正
   *     下方自己）；兩側帶＝各自最近的那個開口邊緣負責的圓弧。這是
   *     這輪修正的重點——先前版本簡化成「開口中心一個點波源」，只有
   *     開口寬度趨近於 0 時才是這套嚴格推導的正確極限，開口有實際
   *     寬度（目前 UI 預設 slitWidth=0.04m，相對波長不算窄）時會低估
   *     「開口本身直接穿透」的部分，教學上不夠精確。
   *   - Obstacle：兩側直接通過帶（原本就對，障礙物兩側是半無限存活
   *     段，段內＝直接延伸）；中間陰影帶＝兩個邊緣圓弧疊加（段外＝
   *     兩個端點各自的圓弧，兩者同時存在、允許交錯，這正是「嚴格疊加」
   *     的體現，跟 Double Source 兩組圓交錯是同一種疊加）。
   *
   * 已知限制：這套「平的+圓弧」封閉解，嚴格成立的前提是整條存活波前
   * 段「同時」被主波打到（線波源正好符合，抵達整條擋板同一時刻）。
   * 主波源是點波源時，擋板上不同位置被打到的時間不同，嚴格來說每個
   * 邊緣圓弧的半徑不會再是同一個常數（需要對整條存活波前做真正的
   * Huygens 積分）——這裡仍沿用同一套三帶結構，但改用
   * _travelTimeTo() 各自算出每個邊緣點自己被打到的時間，是一個合理
   * 但非嚴格精確的延伸（見 _travelTimeTo() 說明），教學情境預設固定
   * 用 Line Source，點波源屬於邊界情況。
   */
  _drawDiffractionScene(state, wavelength) {
    const { mode, anchorY, slitWidth, obstacleWidth } = state.diffraction || {};
    if (anchorY == null) return;

    const barrierAnchor = { x: 0, y: anchorY };
    const barrierNormal = { x: 0, y: 1 }; // 固定水平擋板，法向量永遠朝 +y
    const isPoint = state.primarySourceType === 'point';
    const sourcePoint = isPoint ? state.point : { x: 0, y: state.line.y };
    const dir = { x: 0, y: 1 };
    const waveSpeed = state.waveSpeed;
    const time = state.time || 0;
    const phaseSource = this._mod(waveSpeed * time, wavelength);

    const ctx = this.ctx;
    const incidentColor  = this.dualColorMode ? this._roleColor('incident')  : null;
    const diffractedColor = this.dualColorMode ? this._roleColor('refracted') : null; // 借用「折射」橘色代表繞射次波源，不是反射
    const north = this.domainHeight / 2;
    const west = -this.domainWidth / 2;
    const east = this.domainWidth / 2;

    // 波源側（y < anchorY）：正常入射波前，不受擋板影響。
    ctx.save();
    this._clipToPolygon(this._clipSquareToHalfPlane(barrierAnchor, barrierNormal, -1));
    if (isPoint) this._drawPointWavefronts(sourcePoint, wavelength, phaseSource, true, incidentColor);
    else this._drawPlaneWavefronts(sourcePoint, dir, wavelength, phaseSource, false, incidentColor);
    ctx.restore();

    /** 「直接延伸」帶：原波前族原封不動延伸過去，不經過任何次波源。 */
    const drawFlatContinuation = (clipPoly) => {
      ctx.save();
      this._clipToPolygon(clipPoly);
      if (isPoint) this._drawPointWavefronts(sourcePoint, wavelength, phaseSource, false, incidentColor);
      else this._drawPlaneWavefronts(sourcePoint, dir, wavelength, phaseSource, false, incidentColor);
      ctx.restore();
    };

    /** 「邊緣圓弧」帶：存活波前段端點的 Huygens 次波源，相位對齊該端點被主波抵達的時間。 */
    const drawEdgeArc = (edgeX, clipPoly) => {
      ctx.save();
      this._clipToPolygon(clipPoly);
      const edgePoint = { x: edgeX, y: anchorY };
      const t0 = this._travelTimeTo(isPoint, sourcePoint, edgePoint, waveSpeed);
      const phase = this._mod(waveSpeed * (time - t0), wavelength);
      this._drawPointWavefronts(edgePoint, wavelength, phase, false, diffractedColor);
      ctx.restore();
    };

    if (mode === 'obstacle') {
      const half = obstacleWidth / 2;
      drawFlatContinuation(this._clipRect(anchorY, north, west, -half));
      drawFlatContinuation(this._clipRect(anchorY, north, half, east));
      // 中間陰影帶：兩個邊緣次波源疊加，允許交錯——這才是「嚴格疊加」。
      drawEdgeArc(-half, this._clipRect(anchorY, north, -half, half));
      drawEdgeArc(half, this._clipRect(anchorY, north, -half, half));

      this._strokeSegment({ x: west, y: anchorY }, { x: -half, y: anchorY });
      this._strokeSegment({ x: half, y: anchorY }, { x: east, y: anchorY });
    } else {
      const half = slitWidth / 2;
      this._strokeSegment({ x: west, y: anchorY }, { x: -half, y: anchorY });
      this._strokeSegment({ x: half, y: anchorY }, { x: east, y: anchorY });

      if (!isPoint) {
        // 線波源：波前線本身依遠場強度包絡調變，節線角度處自動斷開、
        // 腹線角度處波前完整可見，不再另外疊加抽象的參考線——見
        // _drawSlitDiffractedWavefronts() 說明。
        this._drawSlitDiffractedWavefronts(anchorY, half, wavelength, phaseSource, slitWidth);
      } else {
        // 點波源：遠場強度調變公式的前提是平面波正向入射，點波源不
        // 嚴格成立，這輪維持原本的近場包絡線（直接延伸+邊緣圓弧），
        // 不套用強度調變（見 _drawSlitDiffractedWavefronts() 開頭說明）。
        drawFlatContinuation(this._clipRect(anchorY, north, -half, half));
        drawEdgeArc(-half, this._clipRect(anchorY, north, west, -half));
        drawEdgeArc(half, this._clipRect(anchorY, north, half, east));
      }
    }

    if (isPoint) this._markPoint(sourcePoint);
    else this._drawSourceMarkerLine(sourcePoint.y);
  }

  /**
   * Slit 模式繞射波前（線波源限定）：波前的存在強度直接由夫朗和斐
   * 遠場強度包絡（sinc²）調變——節線角度處強度趨近 0，波前在那個
   * 方向被「抹除」出現缺口；腹線角度處強度回升，波前重新完整出現。
   * 不另外疊加一條抽象的節線/腹線參考線，波前本身的缺口/存在就是
   * 節線/腹線的視覺呈現，這是使用者這輪明確要的方式（取代前一版
   * 疊加參考線的做法）。
   *
   * 波前「位置」仍然沿用前面推導的近場包絡線（直接延伸+兩個邊緣
   * 圓弧，三段精確銜接成一條連續曲線，見檔案開頭推導），這裡只是
   * 把整條連續曲線改成逐點取樣繪製（不再用整條線一次 stroke），
   * 每一小段是否要畫，由該點相對開口中心的夾角 θ 算出的遠場強度
   * 決定。
   *
   * 已知簡化：這是「近場波前位置」疊加「遠場強度公式」的混合近似，
   * 嚴格來說近場跟遠場的過渡有更精細的 Fresnel 積分描述，這裡直接
   * 在所有半徑上都套用遠場強度公式，是教學上可接受的簡化（畫面上
   * 呈現的抵消/加強方向仍然是正確的遠場角度，只是「多遠算遠場」
   * 這個過渡沒有嚴格處理）。
   */
  _drawSlitDiffractedWavefronts(anchorY, half, wavelength, phaseSource, slitWidth) {
    if (!(wavelength > 0)) return;
    const ctx = this.ctx;
    const maxRadius = Math.hypot(this.domainWidth, this.domainHeight);

    ctx.save();
    this._clipToPolygon(this._clipSquareToHalfPlane({ x: 0, y: anchorY }, { x: 0, y: 1 }, 1));

    for (let r = phaseSource; r < maxRadius; r += wavelength) {
      if (r <= 1e-4) continue;
      this._strokeModulatedEnvelope(anchorY, half, r, slitWidth, wavelength);
    }

    ctx.restore();
  }

  /** 半徑 r 的完整包絡曲線取樣點（左圓弧→平段→右圓弧，精確銜接），世界座標。 */
  _slitEnvelopeSamplePoints(anchorY, half, r) {
    const pts = [];
    const stepRad = 0.025; // 弧段取樣角度間隔（約 1.4°），固定值，足夠平滑
    const flatSteps = 60;  // 平段固定取樣點數，跟半徑無關（平段長度本身跟 r 無關）

    for (let phi = Math.PI; phi >= Math.PI / 2 - 1e-9; phi -= stepRad) {
      pts.push({ x: -half + r * Math.cos(phi), y: anchorY + r * Math.sin(phi) });
    }
    for (let i = 0; i <= flatSteps; i++) {
      pts.push({ x: -half + 2 * half * (i / flatSteps), y: anchorY + r });
    }
    for (let phi = Math.PI / 2; phi >= -1e-9; phi -= stepRad) {
      pts.push({ x: half + r * Math.cos(phi), y: anchorY + r * Math.sin(phi) });
    }
    return pts;
  }

  /** 單狹縫遠場強度包絡（sinc²）。θ 是相對正前方（+y，遠離波源方向）的夾角。 */
  _slitFarFieldIntensity(x, y, anchorY, slitWidth, wavelength) {
    const theta = Math.atan2(x, y - anchorY);
    const beta = ((Math.PI * slitWidth) / wavelength) * Math.sin(theta);
    if (Math.abs(beta) < 1e-6) return 1;
    const s = Math.sin(beta) / beta;
    return s * s;
  }

  /**
   * 沿著半徑 r 的包絡曲線逐段畫線，強度低於門檻的地方直接跳過，
   * 造成波前在節線角度處出現缺口——這就是節線的視覺呈現方式，
   * 不需要另外畫參考線。門檻值選得夠小（尖峰值 1 的 8%），只在
   * 真正接近完全抵消的角度附近造成缺口，不會過度侵蝕腹線區域。
   */
  _strokeModulatedEnvelope(anchorY, half, r, slitWidth, wavelength) {
    const ctx = this.ctx;
    const THRESHOLD = 0.08;
    const pts = this._slitEnvelopeSamplePoints(anchorY, half, r);

    ctx.strokeStyle = this._fg;
    ctx.lineWidth = 1.5;

    let drawing = false;
    for (const p of pts) {
      const visible = this._slitFarFieldIntensity(p.x, p.y, anchorY, slitWidth, wavelength) > THRESHOLD;
      const lp = this._worldToLocal(p.x, p.y);
      if (visible) {
        if (!drawing) { ctx.beginPath(); ctx.moveTo(lp.x, lp.y); drawing = true; }
        else ctx.lineTo(lp.x, lp.y);
      } else if (drawing) {
        ctx.stroke();
        drawing = false;
      }
    }
    if (drawing) ctx.stroke();
  }


  /** 矩形裁切區域（world 座標），給 Diffraction 三條帶共用。 */
  _clipRect(yMin, yMax, xMin, xMax) {
    return [
      { x: xMin, y: yMin }, { x: xMax, y: yMin },
      { x: xMax, y: yMax }, { x: xMin, y: yMax },
    ];
  }

  // ---------------------------------------------------------------------
  // 參考線／標記的小工具
  // ---------------------------------------------------------------------

  /** 畫一條「無限長」參考線（鏡面／界面），超出方框的部分交給外層 clip。 */
  _strokeInfiniteLine(anchor, tangent) {
    const ctx = this.ctx;
    const BIG = (this.domainWidth + this.domainHeight) * 2;
    const p1 = this._worldToLocal(anchor.x - tangent.x * BIG, anchor.y - tangent.y * BIG);
    const p2 = this._worldToLocal(anchor.x + tangent.x * BIG, anchor.y + tangent.y * BIG);
    ctx.save();
    ctx.strokeStyle = this._fg;
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 5]);
    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y);
    ctx.lineTo(p2.x, p2.y);
    ctx.stroke();
    ctx.restore();
  }

  /** 畫一段有限長度的參考線（world 座標端點），目前用於擋板本體示意。 */
  _strokeSegment(P1, P2) {
    const ctx = this.ctx;
    const p1 = this._worldToLocal(P1.x, P1.y);
    const p2 = this._worldToLocal(P2.x, P2.y);
    ctx.save();
    ctx.strokeStyle = this._fg;
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y);
    ctx.lineTo(p2.x, p2.y);
    ctx.stroke();
    ctx.restore();
  }

  _markPoint(P) {
    const ctx = this.ctx;
    const p = this._worldToLocal(P.x, P.y);
    ctx.fillStyle = this._fg;
    ctx.beginPath();
    ctx.arc(p.x, p.y, 4, 0, Math.PI * 2);
    ctx.fill();
  }

  /** 線波源標記線只在「波源那一側」還在可視範圍內時才畫（半平面裁切後可能整條都不在畫面裡）。 */
  _drawSourceMarkerLineIfVisible(y) {
    // 簡化：直接畫在方框內，外層方框 clip 本來就會裁掉超出範圍的部分，
    // 不需要另外判斷是否可見。
    this._drawSourceMarkerLine(y);
  }
}
