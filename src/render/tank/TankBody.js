/**
 * TankBody.js — 透明壓克力水槽槽體
 *
 * 依照真實高中教學水波槽比例：
 *   有效水面：~33cm × 33cm
 *   外框尺寸：~34cm × 34cm（含 5mm 壓克力壁）
 *   水深：    ~8mm
 *   壁厚：    ~5mm 壓克力
 *
 * 座標系統（以水面為原點）：
 *   WATER_Y  =  0.000  水面（WaveField heights 零點）
 *   TOP_Y    = +0.022  壁頂（水面上方 22mm，防止水濺出）
 *   BOTTOM_Y = -0.013  槽底外面（8mm水深 + 5mm底板）
 *   WALL_H   =  0.035  壁高
 */
import * as THREE from 'three';

const WALL_T   = 0.005;          // 5mm 壓克力
const WATER_D  = 0.008;          // 8mm 水深
const BOTTOM_Y = -(WATER_D + WALL_T);   // -0.013
const TOP_Y    =  0.022;
const WALL_H   = TOP_Y - BOTTOM_Y;     //  0.035
const WALL_CY  = (TOP_Y + BOTTOM_Y) / 2;  // 0.0045

export class TankBody {
  constructor({ scene, domainWidth = 0.33, domainHeight = 0.33 }) {
    const W = domainWidth;
    const D = domainHeight;

    this._scene = scene;
    this._group = new THREE.Group();

    // ── 材質 ──────────────────────────────────────────────────────────
    const wallMat = new THREE.MeshPhongMaterial({
      color:       new THREE.Color(0xbcd8ec),
      transparent: true,
      opacity:     0.16,
      shininess:   160,
      specular:    new THREE.Color(0xd8f0ff),
      side:        THREE.DoubleSide,
      depthWrite:  false,
    });
    const bottomMat = new THREE.MeshPhongMaterial({
      color:       new THREE.Color(0x2a5060),
      transparent: true,
      opacity:     0.55,
      shininess:   30,
    });
    const edgeMat = new THREE.LineBasicMaterial({
      color:       0x90c8e0,
      transparent: true,
      opacity:     0.90,
    });

    // 每片壓克力板 = Mesh（透明）+ EdgesGeometry（讓輪廓清楚可見）
    const addPanel = (gw, gh, gd, px, py, pz, mat) => {
      const geo  = new THREE.BoxGeometry(gw, gh, gd);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(px, py, pz);
      mesh.renderOrder = 2;
      this._group.add(mesh);

      const eGeo  = new THREE.EdgesGeometry(geo);
      const lines = new THREE.LineSegments(eGeo, edgeMat);
      lines.position.set(px, py, pz);
      lines.renderOrder = 3;
      this._group.add(lines);
    };

    const OW = W + 2 * WALL_T;   // 外部總寬

    // 前壁 (+Z)、後壁 (-Z)：跨全外寬
    addPanel(OW, WALL_H, WALL_T, 0, WALL_CY,  D/2 + WALL_T/2, wallMat);
    addPanel(OW, WALL_H, WALL_T, 0, WALL_CY, -D/2 - WALL_T/2, wallMat);

    // 右壁 (+X)、左壁 (-X)：內深，嵌入前後壁之間
    addPanel(WALL_T, WALL_H, D,  W/2 + WALL_T/2, WALL_CY, 0, wallMat);
    addPanel(WALL_T, WALL_H, D, -W/2 - WALL_T/2, WALL_CY, 0, wallMat);

    // 底板
    addPanel(OW, WALL_T, D + 2*WALL_T, 0, BOTTOM_Y - WALL_T/2, 0, bottomMat);

    scene.add(this._group);
  }

  dispose() {
    this._group.traverse(obj => {
      if (obj.geometry) obj.geometry.dispose();
      if (obj.material && !Array.isArray(obj.material)) obj.material.dispose();
    });
    this._scene.remove(this._group);
  }
}
