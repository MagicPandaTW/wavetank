/**
 * LightBar.js — LED 燈條
 *
 * 依新比例（0.33m 水槽）重新設計：
 *   LED_Y = 0.100m（水面上方 10cm）
 *   支撐柱：從 TOP_Y=+0.022 到 LED_Y=+0.100，緊貼槽壁外側
 */
import * as THREE from 'three';

const WALL_T = 0.005;
const TOP_Y  = 0.022;
const LED_Y  = 0.100;

export class LightBar {
  constructor({ scene, domainWidth = 0.33, domainHeight = 0.33 }) {
    const W = domainWidth;

    this._scene = scene;
    this._group = new THREE.Group();

    const BAR_W = W + 0.042;   // 燈條比槽稍寬

    // 外殼（鋁合金灰）
    const housingMat = new THREE.MeshPhongMaterial({
      color:    0xb8c4d0,
      shininess: 50,
      specular: new THREE.Color(0x6a7a8a),
    });
    const housingGeo = new THREE.BoxGeometry(BAR_W, 0.014, 0.018);
    const housing = new THREE.Mesh(housingGeo, housingMat);
    housing.position.set(0, LED_Y, 0);
    this._group.add(housing);

    // 燈板（發光白色，底面）
    const ledMat = new THREE.MeshPhongMaterial({
      color:    0xffffff,
      emissive: new THREE.Color(0xfff4e0),
      emissiveIntensity: 0.70,
      shininess: 10,
    });
    const ledGeo = new THREE.BoxGeometry(BAR_W - 0.004, 0.003, 0.015);
    const ledPanel = new THREE.Mesh(ledGeo, ledMat);
    ledPanel.position.set(0, LED_Y - 0.009, 0);
    this._group.add(ledPanel);

    // 左右支撐柱（從槽壁頂到燈條底）
    const rodH   = LED_Y - TOP_Y - 0.006;
    const rodCY  = TOP_Y + 0.003 + rodH / 2;
    const rodX   = W / 2 + WALL_T + 0.006;
    const rodMat = new THREE.MeshPhongMaterial({ color: 0x1e2e40, shininess: 15 });
    const rodGeo = new THREE.CylinderGeometry(0.003, 0.003, rodH, 6);

    for (const sx of [1, -1]) {
      const rod = new THREE.Mesh(rodGeo, rodMat);
      rod.position.set(sx * rodX, rodCY, 0);
      this._group.add(rod);
    }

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
