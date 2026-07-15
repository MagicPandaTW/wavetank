/**
 * SourceManager
 * 管理多個 WaveSource，負責疊加運算（線性疊加原理）。
 * V1 雖然只會用到一個波源，但介面從一開始就是陣列，
 * 未來加入雙波源干涉、多波源時，WaveField 完全不需要改動。
 */
export class SourceManager {
  constructor() {
    this.sources = [];
  }

  addSource(source) {
    this.sources.push(source);
    return source;
  }

  removeSource(sourceId) {
    const index = this.sources.findIndex((s) => s.id === sourceId);
    if (index !== -1) {
      this.sources.splice(index, 1);
      return true;
    }
    return false;
  }

  getSource(sourceId) {
    return this.sources.find((s) => s.id === sourceId);
  }

  clear() {
    this.sources = [];
  }

  /** 依線性疊加原理，加總所有波源在 (x, y, t) 的貢獻 */
  computeHeightAt(x, y, t) {
    let total = 0;
    for (const source of this.sources) {
      total += source.getHeightAt(x, y, t);
    }
    return total;
  }
}
