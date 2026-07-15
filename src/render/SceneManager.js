/**
 * SceneManager.js
 *
 * Sprint 4 光源模式修正：
 *
 * 光源模式的物理意義（對應真實水波槽）：
 *
 *   點光源 (point)：
 *     光從單一點發出，照射到水面的角度因位置而異，
 *     水面上的照度不均勻（中心最亮，邊緣漸暗）。
 *     未來 Projection View：波紋投影到底部會有幾何放大效果，
 *     越靠近光源邊緣，同樣的波紋在投影板上看起來越大。
 *
 *   面光源 / 平行光 (area)：
 *     光線平行且均勻，水面各處受光角度相同，
 *     照度均勻，不因位置而改變。
 *     未來 Projection View：波紋投影為 1:1 比例，無幾何放大。
 *
 * 實作對應：
 *   點光源模式 → PointLight 在水槽正中央上方（LED_Y 高度），強度適中
 *                DirectionalLight 降到最低（不消失，讓邊緣不全黑）
 *   面光源模式 → DirectionalLight 強且均勻（正上方，近乎垂直）
 *                PointLight 關閉
 *
 * 注意：兩種模式的「整體視覺亮度」應保持接近，
 * 差異在於「均勻度」，而不是「亮不亮」。
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

export const LED_Y = 0.100;   // 燈具高度，與 LightIndicator 一致

export class SceneManager {
  constructor({ canvas }) {
    this._canvas = canvas;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x0f1117);
    this.scene.fog = new THREE.Fog(0x0f1117, 1.5, 5.0);

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    // Refraction (Wave Speed Zone) 的透明板用 clipping plane 裁出分界線
    // 其中一側，這個 flag 沒開的話 material.clippingPlanes 完全不會生效。
    this.renderer.localClippingEnabled = true;

    this.camera = new THREE.PerspectiveCamera(
      62,
      window.innerWidth / window.innerHeight,
      0.001,
      10
    );
    this.camera.position.set(0, 0.18, 0.24);
    this.camera.lookAt(0, -0.01, 0);

    this._setupLights();

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping  = true;
    this.controls.dampingFactor  = 0.06;
    this.controls.minDistance    = 0.05;
    this.controls.maxDistance    = 1.5;
    this.controls.target.set(0, -0.01, 0);
    this.controls.maxPolarAngle  = Math.PI * 0.82;
    this._defaultMaxPolarAngle   = Math.PI * 0.82; // 供 unlockTopView() 還原用

    // ── 側面視角磁吸 ─────────────────────────────────────────────────
    // 放開滑鼠時，若 polar angle 在水平面 ±12° 內，自動 snap 到精確側面。
    // azimuth 對齊最近的 90° 倍數（四個正側面之一）。
    this._snapEnabled   = true;
    this._snapThreshold = Math.PI / 15;  // 12°
    this._snapTarget    = null;
    this._snapProgress  = 0;
    this._snapTargetPos = null;

    const domEl = this.renderer.domElement;
    domEl.addEventListener('pointerup', () => {
      if (!this._snapEnabled) return;
      const polar   = this.controls.getPolarAngle();
      const azimuth = this.controls.getAzimuthalAngle();
      if (this.disableAutoSnap) return;   // 按鈕已控制視角，不需自動磁吸
      const TOP_THRESHOLD = Math.PI / 6;   // 30°
      if (polar < TOP_THRESHOLD) {
        // 俯視磁吸：snap 到正上方（polar=0），azimuth 保持不動
        this._snapTarget   = { polar: 0.001, azimuth, distance: this.controls.getDistance() };
        this._snapProgress = 0;
        this._snapType     = 'top';
      } else if (Math.abs(polar - Math.PI / 2) < this._snapThreshold) {
        // 側視磁吸：snap 到精確側面
        const snapped = Math.round(azimuth / (Math.PI / 2)) * (Math.PI / 2);
        this._snapTarget     = { polar: Math.PI / 2, azimuth: snapped, distance: this.controls.getDistance() };
        this._snapProgress   = 0;
        this._snapType       = 'side';
        this._snappedAzimuth = snapped;
      } else if (this._isSideLocked) {
        this._isSideLocked = false;
        if (this.onSnapRelease) this.onSnapRelease();
      } else if (this._isTopLocked) {
        this._isTopLocked = false;
        if (this.onTopRelease) this.onTopRelease();
      }
    });

    this._onResize = this._onResize.bind(this);
    window.addEventListener('resize', this._onResize);

    this._lightMode    = null;
    this._isSideLocked = false;
    this.onSnapDone    = null;
    this.onSnapRelease = null;
    this.onTopSnapDone = null;
    this.onTopRelease  = null;   // 使用者拖動離開俯視時觸發
    this._snapType     = null;
    this.disableAutoSnap = false;
    this._isTopLocked  = false;
  }

  _setupLights() {
    // 環境光：兩種模式共用，提供場景底色，避免背光面全黑
    this._ambient = new THREE.AmbientLight(0x0d2040, 1.5);
    this.scene.add(this._ambient);

    // 面光源模式：正上方平行光，盡量垂直讓照度均勻
    // position 離原點很遠且幾乎垂直，模擬平行光
    this._areaLight = new THREE.DirectionalLight(0xffffff, 0);
    this._areaLight.position.set(0, 10, 0.1);  // 幾乎正上方，微微前傾讓水面可見
    this.scene.add(this._areaLight);

    // 點光源模式：水槽正中央正上方
    // 位置 (0, LED_Y, 0)：x=0（水槽左右中央），z=0（水槽前後中央），y=LED_Y
    this._pointLight = new THREE.PointLight(0xfff8e0, 0, 1.2, 2.0);
    this._pointLight.position.set(0, LED_Y, 0);
    this.scene.add(this._pointLight);

    // 補光：極弱的前方藍白光，讓水槽壁/振動器在兩種模式下都不消失
    // 強度固定，不參與模式切換
    this._fillLight = new THREE.DirectionalLight(0x8ab0cc, 0.18);
    this._fillLight.position.set(0, 1, 4);
    this.scene.add(this._fillLight);
  }

  /**
   * 切換光源模式。
   * 差異是「均勻度」，不是「亮度」——兩種模式的整體亮度盡量相近。
   *
   * @param {'point'|'area'} mode
   */
  /**
   * 程式控制的 snap（按鈕觸發）。
   * 與使用者自然拖動觸發的 snap 一樣，完成時會觸發對應的 callback。
   * @param {'side'|'top'} type
   * @param {number} polar
   * @param {number} azimuth
   * @param {{x:number,y:number,z:number}|null} target
   *   可選：相機注視點也跟著這次 snap 一起動畫過去（見「投影視角」
   *   這輪的需求——不是只有角度/距離變，注視點本身也要平移，例如從
   *   水槽正上方平移到投影板正上方）。不給就維持原本行為（target 不動，
   *   跟之前所有呼叫端完全相容）。
   * @param {number|null} distance
   *   可選：動畫到指定距離，不給就維持目前距離不變（原本行為）。
   */
  snapTo(type, polar, azimuth, target = null, distance = null) {
    // 重置 lock 狀態，確保 snap 完成時 callback 能觸發
    this._isSideLocked = false;
    this._isTopLocked  = false;
    this._snapTarget     = { polar, azimuth, distance: distance ?? this.controls.getDistance() };
    this._snapProgress   = 0;
    this._snapType       = type;
    if (type === 'side') this._snappedAzimuth = azimuth;
    this._snapTargetPos = target
      ? { from: this.controls.target.clone(), to: new THREE.Vector3(target.x, target.y, target.z) }
      : null;
  }

  /**
   * 俯視鎖定的實際相機限制：只允許 Zoom + Pan，禁止 Orbit Rotate。
   * 這是修正「俯視鎖定按鍵存在但沒有真正作用」的關鍵——原本 _isTopLocked
   * 只是一個內部旗標，從來沒有真的去改 OrbitControls 的行為，callback
   * 會觸發，但相機實際上還是可以自由旋轉/傾斜/翻到側面或底面。
   *
   * minPolarAngle = maxPolarAngle = 0 是雙重保險：enableRotate=false 已經
   * 讓拖曳旋轉完全沒有作用，但額外鎖住 polar angle 範圍，避免任何其他
   * 程式路徑（例如未來新增的功能）不小心讓 polar 偏離正上方。
   */
  _applyTopLockConstraints() {
    this.controls.enableRotate   = false;
    this.controls.minPolarAngle  = 0;
    this.controls.maxPolarAngle  = 0;
    this.controls.enableZoom     = true;
    this.controls.enablePan      = true;
  }

  _releaseTopLockConstraints() {
    this.controls.enableRotate   = true;
    this.controls.minPolarAngle  = 0;
    this.controls.maxPolarAngle  = this._defaultMaxPolarAngle;
  }

  /** 強制鎖定俯視正上方 */
  lockTopView() {
    this._isTopLocked = true;
    // polar → 0（正上方），azimuth → 0（水槽正向對齊），同時 snap
    this._snapTarget   = { polar: 0.001, azimuth: 0, distance: this.controls.getDistance() };
    this._snapProgress = 0;
    this._snapType     = null;
    this._applyTopLockConstraints();
    // 防止鎖定生效瞬間，滑鼠剛拖曳完的慣性還在飄——跟其他 snap 完成時
    // 停止慣性用的是同一招。
    this.controls.saveState();
  }

  unlockTopView() {
    this._isTopLocked = false;
    this._releaseTopLockConstraints();
  }

  /**
   * 把 Three.js 世界座標轉成螢幕像素座標。
   * 用於讓 Canvas 2D overlay 精確對齊 3D 場景。
   * @param {THREE.Vector3} worldPos
   * @returns {{ x: number, y: number }}  螢幕像素座標（左上為原點）
   */
  worldToScreen(worldPos) {
    const v = worldPos.clone().project(this.camera);
    const w = this.renderer.domElement.width  / window.devicePixelRatio;
    const h = this.renderer.domElement.height / window.devicePixelRatio;
    return {
      x: (v.x + 1) / 2 * w,
      y: (-v.y + 1) / 2 * h,
    };
  }

  setLightMode(mode) {
    if (this._lightMode === mode) return;
    this._lightMode = mode;

    if (mode === 'point') {
      // 點光源：從水槽正中央上方單點照射，中央亮、邊緣漸暗
      // DirectionalLight 保留極低值讓邊角不全黑，但不搶主體
      this._areaLight.intensity  = 0.25;
      this._pointLight.intensity = 1.5;
    } else {
      // 面光源：均勻平行，各處受光一致
      // PointLight 關閉，DirectionalLight 調到與點光源中央區域主觀亮度相近
      this._areaLight.intensity  = 20.0;
      this._pointLight.intensity = 0;
    }
  }

  _onResize() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  }

  render() {
    // 磁吸動畫：在 snap 目標存在時，逐幀插值 camera 到側面位置
    if (this._snapTarget) {
      this._snapProgress = Math.min(1, this._snapProgress + 0.14);  // 每幀推進 14%（加快磁吸）
      const t   = 1 - Math.pow(1 - this._snapProgress, 3);          // ease-out cubic
      const cur = {
        polar:    this.controls.getPolarAngle(),
        azimuth:  this.controls.getAzimuthalAngle(),
        distance: this.controls.getDistance(),
      };
      const tgt = this._snapTarget;
      // target（相機注視點）如果這次 snap 有指定要動畫過去，一起用
      // 同一個 ease-out 的 t 內插；沒指定就維持原本行為（target 不動，
      // 直接讀 controls.target 目前的值）——見 snapTo() 的 target 參數
      // 說明，這輪為了「投影視角」新增，向下相容既有呼叫端。
      let cx, cy, cz;
      if (this._snapTargetPos) {
        const { from, to } = this._snapTargetPos;
        cx = from.x + (to.x - from.x) * t;
        cy = from.y + (to.y - from.y) * t;
        cz = from.z + (to.z - from.z) * t;
        this.controls.target.set(cx, cy, cz);
      } else {
        cx = this.controls.target.x;
        cy = this.controls.target.y;
        cz = this.controls.target.z;
      }
      // 用球座標手動設定 camera 位置
      const p   = cur.polar   + (tgt.polar   - cur.polar)   * t;
      const a   = cur.azimuth + (tgt.azimuth - cur.azimuth) * t;
      const d   = cur.distance + (tgt.distance - cur.distance) * t;
      this.camera.position.set(
        cx + d * Math.sin(p) * Math.sin(a),
        cy + d * Math.cos(p),
        cz + d * Math.sin(p) * Math.cos(a)
      );
      this.camera.lookAt(cx, cy, cz);
      if (this._snapProgress >= 1) {
        const snapType = this._snapType;
        this._snapTarget = null;
        this._snapType   = null;
        this._snapTargetPos = null;
        // snap 完成後停止 OrbitControls 慣性，避免繼續漂移
        this.controls.saveState();
        if (snapType === 'side' && !this._isSideLocked) {
          this._isSideLocked = true;
          if (this.onSnapDone) this.onSnapDone(this._snappedAzimuth);
        } else if (snapType === 'top') {
          if (!this._isTopLocked) {
            this._isTopLocked = true;
            if (this.onTopSnapDone) this.onTopSnapDone();
          }
        }
      }
    }
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }

  dispose() {
    window.removeEventListener('resize', this._onResize);
    this.controls.dispose();
    this.renderer.dispose();
  }
}
