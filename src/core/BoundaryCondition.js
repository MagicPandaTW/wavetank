/**
 * BoundaryCondition.js
 * 邊界條件的抽象基底類別 + V1 唯一的實作：AbsorbingBoundary。
 *
 * 之所以把基底類別跟實作放在同一個檔案，是因為 V1 只有一種邊界條件；
 * 當 V2 加入 ReflectingBoundary 時，再拆成 boundaries/ 資料夾即可，
 * 對外的 import 介面（WaveField 只認得 apply() 這個方法）完全不受影響。
 */

export class BoundaryCondition {
  constructor({ width = 0.2 } = {}) {
    if (new.target === BoundaryCondition) {
      throw new Error('BoundaryCondition 是抽象類別，不能直接被實例化，請建立子類別。');
    }
    // 邊界影響範圍的寬度（世界座標單位，例如公尺）
    this.width = width;
  }

  /**
   * 子類別必須實作這個方法。
   * @param {number} rawHeight - 套用邊界條件之前的高度值
   * @param {number} x - 世界座標 x
   * @param {number} y - 世界座標 y
   * @param {number} t - 目前模擬時間
   * @param {import('./WaveField.js').WaveField} field - WaveField 實例，可讀取 domain 範圍
   * @returns {number} 套用邊界條件之後的高度值
   */
  apply(rawHeight, x, y, t, field) {
    throw new Error('BoundaryCondition.apply() 必須由子類別實作。');
  }
}

/**
 * AbsorbingBoundary
 * 讓靠近水槽邊緣的波振幅平滑衰減至 0，避免波打到邊界後產生不合理的反射假象。
 *
 * 做法：計算目前點到最近邊界的距離 distToEdge，
 * - distToEdge >= width：完全不衰減（factor = 1）
 * - distToEdge <= 0（在邊界上或邊界外）：完全衰減（factor = 0）
 * - 中間用 smoothstep 平滑過渡，避免衰減邊界處出現視覺上的硬邊
 */
export class AbsorbingBoundary extends BoundaryCondition {
  apply(rawHeight, x, y, t, field) {
    if (this.width <= 0) return rawHeight;

    const { halfWidth, halfHeight } = field.getDomainHalfExtents();

    const distToEdge = Math.min(halfWidth - Math.abs(x), halfHeight - Math.abs(y));

    if (distToEdge >= this.width) return rawHeight;
    if (distToEdge <= 0) return 0;

    const factor = smoothstep(0, this.width, distToEdge);
    return rawHeight * factor;
  }
}

/** 標準 smoothstep 函式，用於平滑過渡（回傳 0~1 之間的值） */
function smoothstep(edge0, edge1, value) {
  const t = Math.min(1, Math.max(0, (value - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}
