/**
 * FieldModifier（抽象基底類別）
 *
 * 代表「會改變波場行為的區域」，未來的障礙物（ObstacleModifier）、
 * 狹縫（SlitModifier）、折射區（RefractionZoneModifier）都會繼承這個類別。
 *
 * V1 刻意不實作任何子類別，只建立這個介面與 WaveField 中呼叫它的迴圈，
 * 讓 V3 加入這些功能時，WaveField 本體不需要重寫，只需要把新的
 * modifier 實例 push 進 WaveField.modifiers 陣列即可生效。
 */
export class FieldModifier {
  constructor({ id, priority = 0 } = {}) {
    if (new.target === FieldModifier) {
      throw new Error('FieldModifier 是抽象類別，不能直接被實例化，請建立子類別。');
    }
    this.id = id;
    this.priority = priority; // 多個 modifier 疊加時的套用順序，數字小的先套用
  }

  /**
   * 子類別必須實作這個方法。
   * @param {number} rawHeight - 套用此 modifier 之前的高度值
   * @param {number} x - 世界座標 x
   * @param {number} y - 世界座標 y
   * @param {number} t - 目前模擬時間
   * @returns {number} 套用此 modifier 之後的高度值
   */
  applyToField(rawHeight, x, y, t) {
    throw new Error('FieldModifier.applyToField() 必須由子類別實作。');
  }
}
