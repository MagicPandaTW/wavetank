import { PhysicsConstants } from './PhysicsConstants.js';

let sourceIdCounter = 0;

/**
 * WaveSource
 * 代表水波槽中的一個點波源。
 *
 * 設計決策：
 * - frequency（f）與 waveSpeed（v）是「主控參數」，wavelength（λ）永遠由 v/f 推導，
 *   確保 v = fλ 這個關係在任何時候都不會被打破，也不需要額外的一致性檢查程式碼。
 * - 若未來 UI 想讓使用者直接拖動「波長」滑桿，請呼叫 setWavelength()，
 *   由呼叫端決定要反推 frequency 還是 waveSpeed（預設反推 frequency，波速視為介質固有性質）。
 */
export class WaveSource {
  constructor({
    id,
    x = 0,
    y = 0,
    frequency = 1,
    waveSpeed = 1,
    amplitude = 1,
    phase = 0,
    damping = 0,
    startTime = 0,
  } = {}) {
    this.id = id ?? `source_${sourceIdCounter++}`;
    this.x = x;
    this.y = y;
    this.frequency = frequency;
    this.waveSpeed = waveSpeed;
    this.amplitude = amplitude;
    this.phase = phase;
    this.damping = damping; // 每單位距離的振幅衰減係數，>= 0
    this.startTime = startTime;
    this.enabled = true;
  }

  /** 波長由 v/f 推導，永遠保持 v = fλ 成立 */
  get wavelength() {
    return PhysicsConstants.wavelength(this.waveSpeed, this.frequency);
  }

  /**
   * 設定波長。keep 參數決定哪個量維持不變：
   * - keep = 'waveSpeed'（預設）：波速不變，反推 frequency = v / λ
   * - keep = 'frequency'：頻率不變，反推 waveSpeed = f * λ
   */
  setWavelength(newWavelength, keep = 'waveSpeed') {
    if (keep === 'frequency') {
      this.waveSpeed = PhysicsConstants.waveSpeed(this.frequency, newWavelength);
    } else {
      this.frequency = PhysicsConstants.frequency(this.waveSpeed, newWavelength);
    }
  }

  setPosition(x, y) {
    this.x = x;
    this.y = y;
  }

  /**
   * 計算此波源在世界座標 (x, y)、時間 t 對高度場的貢獻。
   *
   * 物理模型（教學簡化版，非真實流體力學，採波函數疊加）：
   * - 波以圓形向外傳播，波前尚未到達的區域高度為 0（保留因果性，教學上可清楚看到波前擴散）。
   * - 振幅隨距離做指數衰減 exp(-damping * r)，模擬能量隨距離擴散。
   * - h(r, t) = A * exp(-damping * r) * sin(k*r - ω*(t - startTime) + phase)
   */
  getHeightAt(x, y, t) {
    if (!this.enabled) return 0;

    const dtSinceStart = t - this.startTime;
    if (dtSinceStart < 0) return 0;

    const dx = x - this.x;
    const dy = y - this.y;
    const r = Math.sqrt(dx * dx + dy * dy);

    // 波前尚未傳到這個位置
    const travelTime = r / this.waveSpeed;
    if (dtSinceStart < travelTime) return 0;

    const k = PhysicsConstants.waveNumber(this.wavelength);
    const omega = PhysicsConstants.angularFrequency(this.frequency);

    const spatialDamping = Math.exp(-this.damping * r);
    const phaseArg = k * r - omega * dtSinceStart + this.phase;

    return this.amplitude * spatialDamping * Math.sin(phaseArg);
  }
}
