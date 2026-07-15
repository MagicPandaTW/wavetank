/**
 * LinePlaneSource.js
 *
 * 教學用線波源：產生真正的平面波，不依賴多點疊加。
 *
 * 物理模型：
 *   距離 r 改為「到水平線的垂直距離」而非到點的距離：
 *     r = |y - this.y|
 *   波形傳播公式與 WaveSource 完全相同：
 *     h = A * exp(-damping * r) * sin(k*r - ω*(t-startTime) + phase)
 *   但因為 r 只與 y 有關，波前永遠是水平直線 → 純平面波。
 *
 * 邊界：
 *   只在 x ∈ [xMin, xMax] 範圍內有效（模擬有限寬度的振動板）。
 *   超出範圍回傳 0，WaveField 的邊界條件讓端點自然產生繞射。
 *
 * 介面：
 *   與 WaveSource 完全相容（enabled, frequency, waveSpeed, amplitude,
 *   damping, phase, startTime, wavelength getter），
 *   可直接 push 進 SourceManager.sources，不需要修改 SourceManager。
 *
 * 未來反射/繞射兼容性：
 *   - ReflectingBoundary 作用在 WaveField.heights，與 source 類型無關 ✓
 *   - SlitModifier 是 FieldModifier，作用在場域，與 source 類型無關 ✓
 *   - 高頻低頻波前都完美，無干涉條紋問題 ✓
 */
import { PhysicsConstants } from '../core/PhysicsConstants.js';

let _idCounter = 0;

export class LinePlaneSource {
  /**
   * @param {object} opts
   * @param {number} opts.y          線波源的 Y 座標（WaveField 座標）
   * @param {number} opts.xMin       線波源左端 X（WaveField 座標）
   * @param {number} opts.xMax       線波源右端 X
   * @param {number} opts.frequency
   * @param {number} opts.waveSpeed
   * @param {number} opts.amplitude
   * @param {number} [opts.damping]  平面波建議 0（不衰減）
   * @param {number} [opts.phase]
   * @param {number} [opts.startTime]
   */
  constructor({
    y          = 0,
    xMin       = -0.165,
    xMax       =  0.165,
    frequency  = 1,
    waveSpeed  = 1,
    amplitude  = 1,
    damping    = 0,
    phase      = 0,
    startTime  = 0,
  } = {}) {
    this.id        = `line_plane_${_idCounter++}`;
    this.y         = y;
    this.xMin      = xMin;
    this.xMax      = xMax;
    this.frequency = frequency;
    this.waveSpeed = waveSpeed;
    this.amplitude = amplitude;
    this.damping   = damping;
    this.phase     = phase;
    this.startTime = startTime;
    this.enabled   = true;
  }

  /** 波長由 v/f 推導，與 WaveSource 一致 */
  get wavelength() {
    return PhysicsConstants.wavelength(this.waveSpeed, this.frequency);
  }

  /**
   * 計算線波源在世界座標 (x, y)、時間 t 的高度貢獻。
   *
   * 距離 r = |y_field - this.y|（垂直距離，不是點距離）
   * 波只向下傳播（y > this.y 方向），y < this.y 區域回傳 0。
   * x 超出 [xMin, xMax] 回傳 0（模擬有限寬度振動板邊界）。
   */
  getHeightAt(x, y, t) {
    if (!this.enabled) return 0;

    // 邊界：x 超出線源範圍
    if (x < this.xMin || x > this.xMax) return 0;

    const dtSinceStart = t - this.startTime;
    if (dtSinceStart < 0) return 0;

    // 平面波距離：垂直距離（波只向 y > this.y 方向傳播）
    const r = y - this.y;
    if (r < 0) return 0;   // 波源後方無波

    // 波前因果性（與 WaveSource 相同）
    const travelTime = r / this.waveSpeed;
    if (dtSinceStart < travelTime) return 0;

    const k     = PhysicsConstants.waveNumber(this.wavelength);
    const omega = PhysicsConstants.angularFrequency(this.frequency);

    // 平面波不衰減（damping 通常設 0），保留介面一致性
    const spatialDamping = Math.exp(-this.damping * r);
    const phaseArg       = k * r - omega * dtSinceStart + this.phase;

    return this.amplitude * spatialDamping * Math.sin(phaseArg);
  }
}
