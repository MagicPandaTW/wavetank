/**
 * PhysicsConstants.js
 * 集中管理波動物理的基本關係式，避免 v = fλ 之類的公式散落在各處被重複寫、寫錯。
 * 這個檔案不依賴任何其他模組，是整個 core 層最底層的工具。
 */

export const TWO_PI = Math.PI * 2;

export const PhysicsConstants = {
  /** 角頻率 ω = 2πf */
  angularFrequency(frequency) {
    return TWO_PI * frequency;
  },

  /** 波數 k = 2π / λ */
  waveNumber(wavelength) {
    if (wavelength <= 0) {
      throw new Error(`PhysicsConstants.waveNumber: 波長必須大於 0，收到 ${wavelength}`);
    }
    return TWO_PI / wavelength;
  },

  /** 波速 v = f * λ */
  waveSpeed(frequency, wavelength) {
    return frequency * wavelength;
  },

  /** 頻率 f = v / λ */
  frequency(waveSpeed, wavelength) {
    if (wavelength <= 0) {
      throw new Error(`PhysicsConstants.frequency: 波長必須大於 0，收到 ${wavelength}`);
    }
    return waveSpeed / wavelength;
  },

  /** 波長 λ = v / f */
  wavelength(waveSpeed, frequency) {
    if (frequency <= 0) {
      throw new Error(`PhysicsConstants.wavelength: 頻率必須大於 0，收到 ${frequency}`);
    }
    return waveSpeed / frequency;
  },

  /**
   * 驗證 v、f、λ 三者是否滿足 v = fλ（容許浮點誤差）。
   * 回傳 true/false，不丟出例外，方便未來 UI 做即時檢查。
   */
  isConsistent(waveSpeed, frequency, wavelength, tolerance = 1e-6) {
    return Math.abs(waveSpeed - frequency * wavelength) <= tolerance;
  },
};
