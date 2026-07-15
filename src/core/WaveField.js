import { AbsorbingBoundary } from './BoundaryCondition.js';

/**
 * WaveField
 * 整個模擬系統唯一的「資料真相」。
 * 儲存一張 N×M 的高度場網格，未來四個視角（3D、俯視、底部投影、剖面）
 * 都只會「讀取」這裡的資料，絕不各自計算動畫，藉此保證多視角永遠同步。
 *
 * 座標系統：domain 以原點為中心，範圍是
 *   x ∈ [-domainWidth/2, domainWidth/2]
 *   y ∈ [-domainHeight/2, domainHeight/2]
 * 這樣波源放在 (0, 0) 就自然是水槽正中央，方便教學展示圓形波向外傳播。
 */
export class WaveField {
  constructor({
    gridSizeX = 128,
    gridSizeY = 128,
    domainWidth = 2,
    domainHeight = 2,
    sourceManager,
    boundaryCondition = new AbsorbingBoundary({ width: 0.2 }),
    modifiers = [],
  } = {}) {
    if (!sourceManager) {
      throw new Error('WaveField 需要一個 SourceManager 實例。');
    }

    this.gridSizeX = gridSizeX;
    this.gridSizeY = gridSizeY;
    this.domainWidth = domainWidth;
    this.domainHeight = domainHeight;

    this.sourceManager = sourceManager;
    this.boundaryCondition = boundaryCondition;

    // V1 這個陣列永遠是空的，但套用流程（見 update()）已經存在。
    // 未來 ObstacleModifier / SlitModifier / RefractionZoneModifier
    // 直接 push 進這個陣列就會生效，不需要修改 WaveField 本體。
    this.modifiers = modifiers;

    this.time = 0;
    this.heights = new Float32Array(gridSizeX * gridSizeY);

    this.dx = domainWidth / (gridSizeX - 1);
    this.dy = domainHeight / (gridSizeY - 1);
  }

  getDomainHalfExtents() {
    return { halfWidth: this.domainWidth / 2, halfHeight: this.domainHeight / 2 };
  }

  /** 網格索引 (i, j) 轉換成世界座標 (x, y) */
  indexToWorld(i, j) {
    const x = -this.domainWidth / 2 + i * this.dx;
    const y = -this.domainHeight / 2 + j * this.dy;
    return { x, y };
  }

  /**
   * 推進模擬時間並重新計算整個高度場。
   * 這是整個系統中唯一會「寫入」heights 的地方，
   * render 層之後只會呼叫 getStats() / sampleHeight() / 直接讀 heights，絕不寫入。
   */
  update(dt) {
    this.time += dt;

    for (let j = 0; j < this.gridSizeY; j++) {
      for (let i = 0; i < this.gridSizeX; i++) {
        const { x, y } = this.indexToWorld(i, j);

        let h = this.sourceManager.computeHeightAt(x, y, this.time);

        // 依序套用所有場域修飾器（V1 為空陣列，此迴圈是留給 V3 的擴充點）
        for (const modifier of this.modifiers) {
          h = modifier.applyToField(h, x, y, this.time);
        }

        // 最後套用邊界條件
        h = this.boundaryCondition.apply(h, x, y, this.time, this);

        this.heights[j * this.gridSizeX + i] = h;
      }
    }
  }

  reset() {
    this.time = 0;
    this.heights.fill(0);
  }

  /**
   * 在任意世界座標 (x, y) 用雙線性內插取樣高度。
   * 這是提供給未來剖面圖（ViewCrossSection）使用的查詢介面，
   * 放在 core 層是因為「查詢場的值」本來就是 WaveField 的責任，不屬於渲染層。
   */
  sampleHeight(x, y) {
    const fx = (x + this.domainWidth / 2) / this.dx;
    const fy = (y + this.domainHeight / 2) / this.dy;

    const i0 = Math.floor(fx);
    const j0 = Math.floor(fy);

    if (i0 < 0 || j0 < 0 || i0 >= this.gridSizeX - 1 || j0 >= this.gridSizeY - 1) {
      // 超出網格範圍時，夾在邊界內或回傳 0，避免存取到不存在的索引
      const ci = Math.min(Math.max(i0, 0), this.gridSizeX - 1);
      const cj = Math.min(Math.max(j0, 0), this.gridSizeY - 1);
      return this.heights[cj * this.gridSizeX + ci] ?? 0;
    }

    const i1 = i0 + 1;
    const j1 = j0 + 1;
    const tx = fx - i0;
    const ty = fy - j0;

    const h00 = this.heights[j0 * this.gridSizeX + i0];
    const h10 = this.heights[j0 * this.gridSizeX + i1];
    const h01 = this.heights[j1 * this.gridSizeX + i0];
    const h11 = this.heights[j1 * this.gridSizeX + i1];

    const hTop = h00 * (1 - tx) + h10 * tx;
    const hBottom = h01 * (1 - tx) + h11 * tx;
    return hTop * (1 - ty) + hBottom * ty;
  }

  /** debug 用：回傳目前高度場的統計值，方便確認模擬是否正常運作 */
  getStats() {
    let min = Infinity;
    let max = -Infinity;
    let sum = 0;
    for (let k = 0; k < this.heights.length; k++) {
      const h = this.heights[k];
      if (h < min) min = h;
      if (h > max) max = h;
      sum += h;
    }
    return {
      time: this.time,
      min,
      max,
      mean: sum / this.heights.length,
    };
  }
}
