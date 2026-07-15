/**
 * WaveVibrator.js — 波源振動器
 *
 * Sprint 4c 變更：
 *   - 移除垂直桿、頂部夾具，只保留振動球與水面標記環
 *   - 球縮小到 0.004m（4mm），接觸水面時視覺更精緻
 *   - 標記環保留，讓老師看得出波源位置
 */
import * as THREE from 'three';
import { LED_Y } from './LightIndicator.js';

const BASE_Y  = 0.001;   // 球心平衡位置（略高於水面，視覺上剛好接觸）
const VIS_OSC = 0.001;   // 1mm 視覺振動振幅
const TWO_PI  = Math.PI * 2;

export class WaveVibrator {
  constructor({ scene, x = 0, z = 0 }) {
    this._scene = scene;
    this._group = new THREE.Group();

    // 振動球（唯一主體，縮小到 4mm radius）
    const headMat = new THREE.MeshPhongMaterial({
      color:    0xaabbc8,
      shininess: 120,
      specular: new THREE.Color(0xffffff),
    });
    const headGeo = new THREE.SphereGeometry(0.004, 12, 10);
    this._head = new THREE.Mesh(headGeo, headMat);
    this._head.position.set(0, BASE_Y, 0);
    this._group.add(this._head);

    // 水面標記環（水平薄環，標示波源 XZ 位置）
    const ringGeo = new THREE.RingGeometry(0.006, 0.009, 28);
    const ringMat = new THREE.MeshBasicMaterial({
      color:       0x60b8e0,
      side:        THREE.DoubleSide,
      transparent: true,
      opacity:     0.50,
    });
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.set(0, 0.0005, 0);
    this._group.add(ring);

    this._group.position.set(x, 0, z);
    scene.add(this._group);
  }

  /**
   * active=false（脈衝模式的靜默期間）時，球固定在靜止位置，不繼續
   * 振動——這是這輪修正的重點：畫面上的震動器動畫，必須跟實際物理
   * 有沒有在注入一致，不能脈衝已經停了、球還在持續晃。
   *
   * 相位公式修正（這輪）：FDTDWaveField._injectSource() 實際注入的
   * 高度是 target = amp*sin(ω·localT + phase)（見該檔案），這裡原本
   * 沿用的是舊版 analytic WaveSource 的公式 h(r=0,t)=A*sin(-ωt+phase)
   * ——兩者 ωt 項符號相反，在 phase=0 時等於整整差了 180°，也就是
   * 「水面在波峰、球卻畫在最低點」這個回報的視覺 bug。FDTD 換掉舊
   * analytic engine 之後，這裡的動畫公式沒有一起更新，是純粹的
   * render 層錯誤，不影響任何物理數值。修正後改成正負號跟
   * _injectSource() 完全一致：球的位移方向（+y＝往上）直接對應
   * FDTD 注入高度的正負號，不再額外反相。
   */
  update(simTime, frequency, heightScale = 1, phase = 0, active = true) {
    if (!active) {
      this._head.position.y = BASE_Y;
      return;
    }
    const osc = Math.min(VIS_OSC * heightScale, 0.008);
    this._head.position.y = BASE_Y + Math.sin(TWO_PI * frequency * simTime + phase) * osc;
  }

  setPosition(worldX, worldZ) {
    this._group.position.set(worldX, 0, worldZ);
  }

  dispose() {
    this._group.traverse(obj => {
      if (obj.geometry) obj.geometry.dispose();
      if (obj.material && !Array.isArray(obj.material)) obj.material.dispose();
    });
    this._scene.remove(this._group);
  }
}
