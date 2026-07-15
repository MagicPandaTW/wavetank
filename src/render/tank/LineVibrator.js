/**
 * LineVibrator.js
 *
 * 線波源振動板視覺模型。
 * 外觀：靠近水槽上緣的一條細長薄板，整體上下振動，模擬線波源。
 *
 * 結構：
 *   - 主板體：細長 BoxGeometry，沿 X 軸橫向延伸，略低於水面
 *   - 兩側端柱：極細短柱，暗示振動器固定點
 *   - 整體顏色：深灰金屬色，帶一點高光
 *
 * 振動動畫：整片板子整體上下，跟 FDTDWaveField._injectSource() 實際
 * 注入的相位公式一致（sin(+ωt)，見 update() 內的說明），不是舊版
 * analytic WaveSource 的 -sin 公式。
 *
 * 2026-07 修正：新增 setSpan(xMin, xMax)，讓這個板子的長度/位置可以
 * 隨時跟目前的 Physics SourceConfig（Line Length / X Offset）同步。
 * 之前建構時傳入的 xMin/xMax 是一次性的，之後老師調整長度/位移滑桿，
 * 這個板子完全不會變——render 跟 physics 各自維護一份不同的長度/位置，
 * 是這輪要修正的 bug。setSpan() 呼叫端（three-demo/main.js）傳入的
 * 應該是「render 專用、已經裁切到可視水槽範圍」的端點，不是完整的
 * physics 端點——真正的物理造波器可能延伸進看不到的 padding，但這個
 * 板子模型本身不應該畫出水槽外面，避免視覺上穿出玻璃壁。
 */
import * as THREE from 'three';

const BASE_Y  =  0.001;   // 靜止時板子中心 Y（略高於水面）
const VIS_OSC =  0.001;   // 視覺振動振幅 1mm
const TWO_PI  =  Math.PI * 2;
const PILLAR_INSET = 0.008; // 端柱離板子端點的內縮距離

export class LineVibrator {
  constructor({ scene, xMin = -0.145, xMax = 0.145, z = -0.13 }) {
    this._scene = scene;
    this._group = new THREE.Group();
    this._group.position.set(0, BASE_Y, z);

    this._boardMat = new THREE.MeshPhongMaterial({
      color:     0x6a7888,
      shininess: 80,
      specular:  new THREE.Color(0x99aabb),
    });
    this._pillarMat = new THREE.MeshPhongMaterial({ color: 0x4a5560, shininess: 40 });

    // 主板（薄長方體）——實際尺寸/位置在 setSpan() 裡建立，這裡先給一個
    // 空殼 Mesh，避免建構函式跟 setSpan() 各寫一份重複的建構邏輯。
    this._board = new THREE.Mesh(new THREE.BoxGeometry(1, 0.003, 0.006), this._boardMat);
    this._group.add(this._board);

    // 兩側端柱（細短柱，暗示固定結構）
    this._pillars = [
      new THREE.Mesh(new THREE.BoxGeometry(0.006, 0.012, 0.006), this._pillarMat),
      new THREE.Mesh(new THREE.BoxGeometry(0.006, 0.012, 0.006), this._pillarMat),
    ];
    for (const pm of this._pillars) this._group.add(pm);

    this.setSpan(xMin, xMax);

    scene.add(this._group);
  }

  /**
   * 依照目前 render 用的 xMin/xMax（可視水槽範圍內，已經裁切過）重建
   * 板子的寬度跟位置。呼叫端每次波源的 Line Length / X Offset 改變時
   * 都應該呼叫這個方法，不要只改 physics、不更新這裡。
   */
  setSpan(xMin, xMax) {
    const W = Math.max(0.001, xMax - xMin);
    const centerX = (xMin + xMax) / 2;

    this._board.geometry.dispose();
    this._board.geometry = new THREE.BoxGeometry(W, 0.003, 0.006);
    this._board.position.set(centerX, 0, 0);

    const [pLeft, pRight] = this._pillars;
    pLeft.position.set(xMin + PILLAR_INSET, 0.004, 0);
    pRight.position.set(xMax - PILLAR_INSET, 0.004, 0);
  }

  /**
   * 每幀：整板上下振動。
   *
   * 相位公式修正（這輪）：原本用 -sin 對齊舊版 analytic WaveSource 的
   * h(r=0,t)=A*sin(-ωt) 公式，但實際物理引擎 FDTDWaveField._injectSource()
   * 注入的是 target=amp*sin(ω·localT+phase)，ωt 項符號相反——這是換成
   * FDTD 之後沒有一起更新動畫公式的 render 層錯誤（不影響任何物理
   * 數值），修正後正負號改成跟 _injectSource() 一致，見 WaveVibrator.js
   * 的同一輪修正說明。
   *
   * active=false（脈衝模式的靜默期間）時固定在靜止位置，理由同
   * WaveVibrator.update() 的說明。
   */
  update(simTime, frequency, heightScale = 1, active = true) {
    if (!active) {
      this._group.position.y = BASE_Y;
      return;
    }
    const osc = Math.min(VIS_OSC * heightScale, 0.008);
    this._group.position.y = BASE_Y + Math.sin(TWO_PI * frequency * simTime) * osc;
  }

  set visible(v) { this._group.visible = v; }
  get visible()  { return this._group.visible; }

  dispose() {
    this._group.traverse(obj => {
      if (obj.geometry) obj.geometry.dispose();
      if (obj.material && !Array.isArray(obj.material)) obj.material.dispose();
    });
    this._scene.remove(this._group);
  }
}
