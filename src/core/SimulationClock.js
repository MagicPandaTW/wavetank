/**
 * SimulationClock
 * 管理模擬時間的推進與播放狀態，UI 的播放/暫停/重設按鈕只操作這個模組，
 * 不直接碰 WaveField，避免播放邏輯散落在各處。
 *
 * 設計上刻意不直接依賴 WaveField，而是透過建構子注入的 onTick / onReset callback。
 * 好處：
 * - core 層的測試（例如本次的 debug 腳本）可以不透過 UI、不透過瀏覽器就跑起來。
 * - 未來把驅動來源從「手動呼叫」換成 requestAnimationFrame，
 *   只需要換呼叫 tick() 的地方，SimulationClock 本身不用改。
 */
export class SimulationClock {
  constructor({ onTick, onReset, timeScale = 1 } = {}) {
    this.onTick = onTick;   // (dt) => void，通常是 field.update
    this.onReset = onReset; // () => void，通常是 field.reset
    this.timeScale = timeScale; // 可用來做「模擬速度加快/減慢」的教學功能
    this.playing = false;
    this.elapsed = 0;
  }

  play() {
    this.playing = true;
  }

  pause() {
    this.playing = false;
  }

  toggle() {
    this.playing = !this.playing;
  }

  reset() {
    this.elapsed = 0;
    this.playing = false;
    if (this.onReset) this.onReset();
  }

  /**
   * 推進一步模擬。dt 是真實經過的秒數（例如 requestAnimationFrame 給的 delta）。
   * 若目前是暫停狀態，這個方法什麼都不會做（時間不會累積，波場也不會更新）。
   */
  tick(dt) {
    if (!this.playing) return;
    const scaledDt = dt * this.timeScale;
    this.elapsed += scaledDt;
    if (this.onTick) this.onTick(scaledDt);
  }
}
