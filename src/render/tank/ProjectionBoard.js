/**
 * ProjectionBoard.js — 下方白色投影板
 *
 * 位置：在腳架底部 (STAND_BOTTOM_Y ≈ -0.103) 之下。
 * 大小：比水槽外框稍大（視覺上像投影台）。
 *
 * 這輪新增：面光源（平行光）的真投影運算——不是外觀裝飾，是真的用
 * 高度場算出亮暗圖樣。
 *
 * 這輪確認的模型（參考真實水波槽照片的黑白對比風格，見這輪對話附的
 * 參考圖）：
 *   對每一點的波高，本質上是二值化的——波高為正（水面在中線以上）
 *   幾乎全亮，波高為負（中線以下）幾乎全暗，只有波高非常接近 0（波形
 *   跟中線交會的地方）才會看到一條窄窄的灰色過渡帶。效果是暗色/亮色
 *   面積各佔一半、邊界銳利，不是大範圍柔和漸層——這是真實水波槽照片
 *   常見的樣子（波峰/波谷處光線幾乎完全聚焦/發散到底，只有波節附近
 *   才有中間灰階）。
 *
 *   不分波源類型（點/雙點/線波源都套用同一套），過渡帶窄到什麼程度
 *   由 PROJ_HEIGHT_REF 這一個常數決定，見下方說明。
 *
 *   只在面光源模式下更新（見 updateProjection() 的 lightMode 判斷）；
 *   點光源版本這輪不做，見使用者這輪的「先做面光源的」要求。
 */
import * as THREE from 'three';
import { STAND_BOTTOM_Y } from './TankStand.js';

export const BOARD_Y = STAND_BOTTOM_Y - 0.010;   // ≈ -0.113，main.js 的投影視角相機對準這個高度

// 灰階三階的預設值：波谷（暗）／平衡（淺灰）／波峰（亮），跟
// WaterSurfaceMesh.js 的 rest/peak/trough 三色階是同一種設計，只是
// 這裡只有一個灰階分量（不分 RGB），純粹經驗值，不是量出來的物理
// 常數。這輪定案（老師用左側拉桿試出來的數字）：波谷 3%、平衡 18%、
// 波峰 35%——整體比之前暗很多，範圍也窄很多（3%~35%），這是照「水
// 會散射光線」的教學直覺調出來的，不是量出來的。拉桿留著（見左側
// 面板），這裡的常數只是新的初始預設值。
const DEFAULT_PROJ_TROUGH = 0.03;
const DEFAULT_PROJ_REST   = 0.18;
const DEFAULT_PROJ_PEAK   = 0.35;

// 振幅正規化參考值：波高除以這個值再 clamp 到 [-1,1] 決定內插比例，
// 這輪也改成可調整的實例屬性（this._heightRef，見
// setTransitionWidth()）——「灰色部分的比例」拉桿控制的就是這個值：
// 值越小，過渡帶越窄，大部分區域越快飽和成全黑/全白；值越大，過渡
// 帶越寬，灰色區域越多。
//
// 這個拉桿也直接關係到這輪回報的 bug：脈衝波形通過後，理論上該歸零
// 靜止的區域，FDTD 的吸收邊界/數值殘留不會精確到剛好是 0，會有極
// 微小的殘餘震盪——過渡帶抓得太窄（原本 0.0005）時，連這種遠低於
// 可見波高的殘留雜訊都會被判定成「振幅到達飽和值」，整片被推成
// 波峰的亮色，而不是停留在該有的平衡灰色。這不是誤判邏輯錯了，是
// 過渡帶門檻設得比數值殘留還小——調寬過渡帶（拉高這個值）能直接
// 把這種微小殘留濾掉，這也是新增這個拉桿的直接原因，不是額外加一
// 個跟 bug 無關的功能。
const DEFAULT_PROJ_HEIGHT_REF = 0.00022; // 對應左側拉桿「灰色比例」5%（0.0001+0.05*(0.0025-0.0001)），見 main.js 的映射公式

export class ProjectionBoard {
  /**
   * 標準 smoothstep：edge0~edge1 之間平滑內插 0~1（兩端一階導數為 0，
   * 不會有硬邊界的「角」），x<=edge0 回傳 0，x>=edge1 回傳 1。
   * 用在 updateProjection() 的小振幅柔和抑制。
   */
  static _smoothstep(edge0, edge1, x) {
    if (edge1 <= edge0) return x < edge0 ? 0 : 1;
    const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
    return t * t * (3 - 2 * t);
  }

  constructor({ scene, domainWidth = 0.33, domainHeight = 0.33 }) {
    const W = domainWidth;
    const D = domainHeight;
    const BW = W + 0.080;    // 板面比槽稍寬
    const BD = D + 0.080;

    this._scene = scene;
    this._group = new THREE.Group();
    this._domainWidth = domainWidth;
    this._domainHeight = domainHeight;

    // 灰階三階＋過渡帶寬度，可透過 setBrightnessLevels()／
    // setTransitionWidth() 即時調整（見左側面板的四個暫時拉桿），
    // 不用改程式碼、重新整理頁面。
    this._trough    = DEFAULT_PROJ_TROUGH;
    this._rest      = DEFAULT_PROJ_REST;
    this._peak      = DEFAULT_PROJ_PEAK;
    this._heightRef = DEFAULT_PROJ_HEIGHT_REF;
    this._deadzone = 0; // 0~1，低於這個比例（相對 _heightRef）直接顯示平衡灰色，見 setDeadzone()

    // 投影用的 canvas 材質：離屏 canvas，不加進 DOM，純粹拿來當
    // THREE.CanvasTexture 的來源，每幀依高度場更新像素。
    this._canvas = document.createElement('canvas');
    this._canvas.width = 128;
    this._canvas.height = 128;
    this._ctx = this._canvas.getContext('2d', { willReadFrequently: true });
    this._ctx.fillStyle = '#eef2f5';
    this._ctx.fillRect(0, 0, 128, 128);
    this._projTexture = new THREE.CanvasTexture(this._canvas);
    this._projTexture.colorSpace = THREE.SRGBColorSpace;

    // 白色投影面：改用 map（畫面上是投影運算出來的亮暗），color 留白
    // 不參與相乘染色，材質本身不再需要單獨的 emissive 開關版本，
    // setActive(false) 時改成把 texture 換成純黑（見 setActive()）。
    const surfaceMat = new THREE.MeshPhongMaterial({
      map:      this._projTexture,
      color:    0xffffff,
      emissive: new THREE.Color(0x1a1e22),
      emissiveIntensity: 0.12,
      shininess: 6,
    });
    const surfaceGeo = new THREE.PlaneGeometry(BW, BD);
    const surface = new THREE.Mesh(surfaceGeo, surfaceMat);
    surface.rotation.x = -Math.PI / 2;
    surface.position.set(0, BOARD_Y, 0);
    this._group.add(surface);
    this._surfaceMat = surfaceMat; // 供 setActive() 切換顏色用
    this._active = true;
    this.setActive(false); // 這輪改成預設關閉，見這輪對話「投影面按鈕：預設關閉」

    // 深色金屬外框
    const frameMat = new THREE.MeshPhongMaterial({
      color: 0x1a2535, shininess: 10,
    });
    const FT = 0.008;   // 框條寬度
    const FH = 0.005;   // 框條厚度
    for (const [fw, fd, fx, fz] of [
      [BW + 2*FT, FT, 0,        BD/2 + FT/2],
      [BW + 2*FT, FT, 0,       -BD/2 - FT/2],
      [FT,        BD, BW/2 + FT/2, 0        ],
      [FT,        BD,-BW/2 - FT/2, 0        ],
    ]) {
      const fGeo  = new THREE.BoxGeometry(fw, FH, fd);
      const fMesh = new THREE.Mesh(fGeo, frameMat);
      fMesh.position.set(fx, BOARD_Y + FH / 2, fz);
      this._group.add(fMesh);
    }

    scene.add(this._group);
  }

  /** 即時調整灰階三階（左側面板的三個暫時拉桿呼叫這個），value 是 0~1。 */
  setBrightnessLevels({ trough, rest, peak }) {
    if (trough != null) this._trough = trough;
    if (rest   != null) this._rest   = rest;
    if (peak   != null) this._peak   = peak;
  }

  /**
   * 即時調整過渡帶寬度（灰色部分的比例，見左側面板第四個拉桿）。
   * ref 越小，過渡帶越窄；越大，過渡帶越寬，也能拿來濾掉振幅趨近 0
   * 但沒有精確等於 0 的數值殘留（見檔案開頭關於這個 bug 的說明）。
   */
  setTransitionWidth(ref) {
    if (ref > 0) this._heightRef = ref;
  }

  /**
   * 「忽略小振幅」拉桿：0~1，相對 _heightRef 的比例，是 updateProjection()
   * 裡 smoothstep 柔和抑制的 noiseFloor 起點（見那邊的完整說明）——
   * 這輪從硬性切斷改成平滑曲線，這裡的語意不變，只是套用方式不同：
   * 低於這個比例開始平滑衰減到 0（平衡灰色），不是瞬間切斷。
   */
  setDeadzone(fraction) {
    this._deadzone = Math.max(0, Math.min(0.95, fraction));
  }

  /**
   * 每幀：面光源模式下，依目前高度場算出亮暗貼圖（波峰亮／平衡淺灰／
   * 波谷暗，銳利黑白對比＋窄過渡帶，見檔案開頭說明）。點光源模式
   * （或投影面被關閉）這輪不畫真投影，直接跳過，保持上一次畫面
   * （不會動態更新，但也不會亂畫）。
   *
   * heights：跟 WaterSurfaceMesh.updateFromField() 用同一份高度場
   * （field.heights，可視水槽網格，不是 sim 網格），nx/ny 是格點數。
   * 純粹讀取，不修改高度場本身，也不會回寫——投影只是「顯示」，
   * FDTD 場本身的小振幅雜波依然存在，只是不拿去畫在投影板上。
   * sourceType 這個參數留著給呼叫端傳（main.js 目前還是會傳
   * _sourceType），但這輪不再依它分支選過渡帶寬窄——不分波源類型，
   * 統一套用同一套二值化風格。
   *
   * obstacleMask（選填）：field.visibleObstacleMask，標記反射板本身
   * 佔用的格點（1=反射板實體）。這些格點的高度是 Dirichlet 邊界的
   * 固定值，不是真正開放的水面，拿去算投影亮暗沒有物理意義，這裡
   * 直接強制顯示平衡灰色（this._rest），不套用高度公式。
   *
   * 小振幅柔和抑制（這輪改寫）：原本用「死區」是硬切斷——低於門檻
   * 直接是平衡灰色，高於門檻立刻用線性公式，門檻正上方那一點的
   * 斜率是不連續的（有個「角」），對雜訊還是敏感（門檻附近的雜訊
   * 會在灰色/有顏色之間跳動）。這輪改成 smoothstep 版本：noiseFloor
   * 以下完全抑制（跟以前一樣是平衡灰色），noiseFloor 到 softKneeEnd
   * 之間用 smoothstep 平滑內插一個 0~1 的抑制係數，softKneeEnd 以上
   * 才是完整強度——整條曲線在 noiseFloor 跟 softKneeEnd 兩個端點都是
   * 平滑銜接（一階導數連續），不會有硬邊界，對雜訊更不敏感，同時
   * 波峰/波谷本身的振幅還是完整呈現，不會被柔化模糊掉。
   */
  updateProjection(heights, nx, ny, dx, lightMode, sourceType, obstacleMask) {
    if (!this._active || lightMode !== 'area') return;
    const trough = this._trough, rest = this._rest, peak = this._peak;

    const cw = this._canvas.width, ch = this._canvas.height;
    const img = this._ctx.getImageData(0, 0, cw, ch);
    const data = img.data;
    const restV = Math.round(rest * 255);

    // 折射情境常有格點級的數值殘留雜訊（見這輪對話），視覺上會變成
    // 顆粒狀的雜點。這裡先對高度場做一次輕度 3x3 平均（不是模糊最終
    // 畫面顏色，是平滑輸入的高度資料本身），物理上也合理——真實投影
    // 的光線本身就會因為水的散射、光學系統解析度等因素而自然平滑掉
    // 格點級的細節，不會是逐格點銳利分明的。平滑完再套用同一套銳利
    // 黑白對比公式，整體的波峰/波谷邊界還是清楚，只是不會有顆粒感。
    const smoothed = this._smoothHeights(heights, nx, ny);

    // noiseFloor/softKneeEnd：noiseFloor 沿用「忽略小振幅」拉桿（見
    // setDeadzone()，語意不變，只是套用方式從硬切斷改成平滑曲線的
    // 起點）；softKneeEnd 抓 noiseFloor 再加一段跟 _heightRef 成比例
    // 的過渡寬度，不额外加一個拉桿——即使「忽略小振幅」維持 0%，也會
    // 有這一小段平滑區，不是每次都要老師自己去調才有效果。
    const noiseFloor = this._deadzone * this._heightRef;
    const softKneeEnd = noiseFloor + 0.3 * this._heightRef;

    for (let cy = 0; cy < ch; cy++) {
      const j = Math.min(ny - 1, Math.max(0, Math.round((cy / (ch - 1)) * (ny - 1))));
      for (let cx = 0; cx < cw; cx++) {
        const i = Math.min(nx - 1, Math.max(0, Math.round((cx / (cw - 1)) * (nx - 1))));
        const idx = j * nx + i;
        const p = (cy * cw + cx) * 4;

        if (obstacleMask && obstacleMask[idx]) {
          data[p] = restV; data[p+1] = restV; data[p+2] = restV; data[p+3] = 255;
          continue;
        }

        const h = smoothed[idx];
        const absH = Math.abs(h);

        // 原本沒有任何抑制時該有的 t 值（跟以前的公式一樣，clamp 到 [-1,1]）
        const tNormal = Math.max(-1, Math.min(1, absH / this._heightRef)) * Math.sign(h);
        // 柔和抑制係數：noiseFloor 以下是 0（完全抑制），softKneeEnd
        // 以上是 1（完整強度），中間 smoothstep 平滑內插。
        const k = ProjectionBoard._smoothstep(noiseFloor, softKneeEnd, absH);
        const t = tNormal * k;

        const bright = t >= 0
          ? rest + (peak - rest) * t
          : rest + (rest - trough) * t; // t<0，這裡是減法
        const v = Math.round(bright * 255);
        data[p] = v; data[p+1] = v; data[p+2] = v; data[p+3] = 255;
      }
    }

    this._ctx.putImageData(img, 0, 0);
    this._projTexture.needsUpdate = true;
  }

  /**
   * 高度場的 3x3 box blur，重用同一塊緩衝區（避免每幀配置新陣列）。
   * 邊界格點用 clamp（超出範圍的鄰居用邊界值本身），不會產生黑邊。
   */
  _smoothHeights(heights, nx, ny) {
    if (!this._smoothBuf || this._smoothBuf.length !== nx * ny) {
      this._smoothBuf = new Float32Array(nx * ny);
    }
    const out = this._smoothBuf;
    for (let j = 0; j < ny; j++) {
      const jm = Math.max(0, j - 1), jp = Math.min(ny - 1, j + 1);
      for (let i = 0; i < nx; i++) {
        const im = Math.max(0, i - 1), ip = Math.min(nx - 1, i + 1);
        let sum = 0;
        sum += heights[jm * nx + im] + heights[jm * nx + i] + heights[jm * nx + ip];
        sum += heights[j  * nx + im] + heights[j  * nx + i] + heights[j  * nx + ip];
        sum += heights[jp * nx + im] + heights[jp * nx + i] + heights[jp * nx + ip];
        out[j * nx + i] = sum / 9;
      }
    }
    return out;
  }

  /**
   * 臨時功能：切換投影面存在感——關閉時整片變黑（沒有投影的樣子），
   * 開啟時恢復原本的白色投影面外觀。板子本身（幾何跟外框）一直都在
   * scene 裡，不是真的加入/移除，只是切換顏色跟自發光強度，這樣切換
   * 不會有 dispose/rebuild 的額外負擔，符合「臨時按鈕」的簡單定位。
   */
  setActive(active) {
    this._active = active;
    if (active) {
      this._surfaceMat.color.setHex(0xffffff);
      this._surfaceMat.emissive.setHex(0x1a1e22);
      this._surfaceMat.emissiveIntensity = 0.12;
    } else {
      this._surfaceMat.color.setHex(0x000000);
      this._surfaceMat.emissive.setHex(0x000000);
      this._surfaceMat.emissiveIntensity = 0;
    }
  }

  toggleActive() {
    this.setActive(!this._active);
    return this._active;
  }

  dispose() {
    this._projTexture.dispose();
    this._group.traverse(obj => {
      if (obj.geometry) obj.geometry.dispose();
      if (obj.material && !Array.isArray(obj.material)) obj.material.dispose();
    });
    this._scene.remove(this._group);
  }
}
