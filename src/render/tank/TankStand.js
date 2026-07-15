/**
 * TankStand.js — 極簡支架
 *
 * 目的：讓水槽「不是漂浮的」，不用追求家具細節。
 * 設計：4 支細方柱，10mm × 10mm，高 9cm。
 * 無橫桿、無裝飾，保持最小視覺干擾。
 */
import * as THREE from 'three';

const WALL_T     = 0.005;
const WATER_D    = 0.008;
const BOTTOM_Y   = -(WATER_D + WALL_T);   // -0.013（槽底外面）
const LEG_W      = 0.010;                  // 10mm 方柱截面
const STAND_H    = 0.090;                  // 9cm 高
const LEG_TOP_Y  = BOTTOM_Y;              // 腳架頂與槽底齊平
const LEG_CTR_Y  = LEG_TOP_Y - STAND_H / 2;

export const STAND_BOTTOM_Y = LEG_TOP_Y - STAND_H;   // ≈ -0.103，供 ProjectionBoard 使用

export class TankStand {
  constructor({ scene, domainWidth = 0.33, domainHeight = 0.33 }) {
    const W = domainWidth;
    const D = domainHeight;

    this._scene = scene;
    this._group = new THREE.Group();

    const metalMat = new THREE.MeshPhongMaterial({
      color:    0x1c2d3e,
      shininess: 20,
    });

    // 角柱偏移：緊貼槽壁外緣
    const offX = W / 2 + WALL_T + LEG_W / 2;
    const offZ = D / 2 + WALL_T + LEG_W / 2;

    const legGeo = new THREE.BoxGeometry(LEG_W, STAND_H, LEG_W);
    for (const [sx, sz] of [[1,1],[1,-1],[-1,1],[-1,-1]]) {
      const leg = new THREE.Mesh(legGeo, metalMat);
      leg.position.set(sx * offX, LEG_CTR_Y, sz * offZ);
      this._group.add(leg);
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
