/**
 * LightIndicator.js
 *
 * 光源視覺標示。
 *
 * 設計原則：
 *   - 光源模型只在側視 Teaching View 時顯示（由外部呼叫 setVisible）
 *   - 平時隱藏，不干擾俯視波形觀察
 *   - 點光源：小球（和振動器差不多大）
 *   - 面光源：薄橫條
 *   - 高度 LED_Y = 0.200m（投影幾何用，比水槽高兩倍）
 *   - 不畫光線，外觀極簡
 *
 * 教學意義：
 *   側視時讓學生看到「點光源是一個點」vs「面光源是一條線」，
 *   對應投影板上的幾何放大與不放大效果。
 */
import * as THREE from 'three';

export const LED_Y = 0.200;   // 光源高度（水槽高度的兩倍）

export class LightIndicator {
  constructor({ scene, domainWidth = 0.33, domainHeight = 0.33 }) {
    this._scene = scene;
    this._group = new THREE.Group();
    this._group.visible = false;  // 預設隱藏，側視 Teaching View 才顯示
    scene.add(this._group);

    const W = domainWidth;

    // ── 點光源：小發光球（和振動器差不多大，r≈0.005m）──────────────────
    this._pointGroup = new THREE.Group();

    const bulbGeo = new THREE.SphereGeometry(0.006, 12, 8);
    const bulbMat = new THREE.MeshBasicMaterial({
      color:       0xfffbe0,
      transparent: true,
      opacity:     0.92,
    });
    const bulb = new THREE.Mesh(bulbGeo, bulbMat);
    bulb.position.set(0, LED_Y, 0);
    this._pointGroup.add(bulb);

    // 淡光暈
    const glowGeo = new THREE.SphereGeometry(0.011, 12, 8);
    const glowMat = new THREE.MeshBasicMaterial({
      color:       0xfffbe0,
      transparent: true,
      opacity:     0.20,
    });
    const glow = new THREE.Mesh(glowGeo, glowMat);
    glow.position.set(0, LED_Y, 0);
    this._pointGroup.add(glow);

    this._group.add(this._pointGroup);

    // ── 面光源：覆蓋水槽上方的發光矩形面板 ──────────────────────────────
    this._areaGroup = new THREE.Group();

    const D = domainHeight;

    // 主發光面（PlaneGeometry，覆蓋整個水槽範圍）
    const panelGeo = new THREE.PlaneGeometry(W + 0.02, D + 0.02);
    const panelMat = new THREE.MeshBasicMaterial({
      color:       0xf0f5ff,
      transparent: true,
      opacity:     0.82,
      side:        THREE.DoubleSide,
    });
    const panel = new THREE.Mesh(panelGeo, panelMat);
    panel.rotation.x = -Math.PI / 2;  // 水平放置
    panel.position.set(0, LED_Y, 0);
    this._areaGroup.add(panel);

    // 外框線（讓面板邊界更清楚）
    const edgeGeo = new THREE.EdgesGeometry(new THREE.BoxGeometry(W + 0.02, 0.002, D + 0.02));
    const edgeMat = new THREE.LineBasicMaterial({
      color:       0xc8d8ff,
      transparent: true,
      opacity:     0.90,
    });
    const edge = new THREE.LineSegments(edgeGeo, edgeMat);
    edge.position.set(0, LED_Y, 0);
    this._areaGroup.add(edge);

    this._group.add(this._areaGroup);

    // 預設點光源
    this._pointGroup.visible = true;
    this._areaGroup.visible  = false;
    this._mode = 'point';
  }

  /** 切換光源模式（改變模型外觀） */
  setLightMode(mode) {
    this._mode = mode;
    this._pointGroup.visible = (mode === 'point');
    this._areaGroup.visible  = (mode === 'area');
  }

  /** 側視 Teaching View 開啟/關閉時呼叫 */
  setVisible(visible) {
    this._group.visible = visible;
  }

  dispose() {
    this._group.traverse(obj => {
      if (obj.geometry) obj.geometry.dispose();
      if (obj.material && !Array.isArray(obj.material)) obj.material.dispose();
    });
    this._scene.remove(this._group);
  }
}
