/**
 * WaterTank.js — Sprint 5
 *
 * 新增 setLightMode(mode)：轉發給 LightIndicator，讓圓圈/方框隨模式切換。
 */
import { TankBody }        from './TankBody.js';
import { TankStand }       from './TankStand.js';
import { LightIndicator }  from './LightIndicator.js';
import { WaveVibrator }    from './WaveVibrator.js';
import { LineVibrator }    from './LineVibrator.js';
import { ProjectionBoard } from './ProjectionBoard.js';

export class WaterTank {
  constructor({ scene, domainWidth = 0.33, domainHeight = 0.33 }) {
    this._scene       = scene;
    this._accessories = [];

    this.body      = new TankBody       ({ scene, domainWidth, domainHeight });
    this.stand     = new TankStand      ({ scene, domainWidth, domainHeight });
    this.lightBar  = new LightIndicator ({ scene, domainWidth, domainHeight });
    this.vibrator      = new WaveVibrator ({ scene, x: 0, z: 0 });
    this.vibrator2     = new WaveVibrator ({ scene, x: 0, z: 0 });
    this.vibrator2._group.visible = false;
    this.lineVibrator  = new LineVibrator ({ scene,
      xMin: -domainWidth  / 2 + 0.012,
      xMax:  domainWidth  / 2 - 0.012,
      z:    -domainHeight / 2 + 0.035,  // 靠近後緣（上緣），距邊界 3.5cm
    });
    this.lineVibrator.visible = false;
    this.projBoard = new ProjectionBoard({ scene, domainWidth, domainHeight });
  }

  update(simTime, frequency, heightScale = 1, phase2 = 0, active = true) {
    this.vibrator.update(simTime, frequency, heightScale, 0, active);
    this.vibrator2.update(simTime, frequency, heightScale, phase2, active);
    this.lineVibrator.update(simTime, frequency, heightScale, active);
  }

  setSourcePosition(worldX, worldZ) {
    this.vibrator.setPosition(worldX, worldZ);
  }

  setSourcePosition2(worldX, worldZ) {
    this.vibrator2.setPosition(worldX, worldZ);
  }

  /** 轉發光源模式給 LightIndicator，讓圓圈/方框同步切換 */
  setLightMode(mode) {
    this.lightBar.setLightMode(mode);
  }

  addAccessory(mesh) {
    if (!this._accessories.includes(mesh)) {
      this._accessories.push(mesh);
      this._scene.add(mesh);
    }
  }

  removeAccessory(mesh) {
    const idx = this._accessories.indexOf(mesh);
    if (idx !== -1) {
      this._accessories.splice(idx, 1);
      this._scene.remove(mesh);
    }
  }

  dispose() {
    this.body.dispose();
    this.stand.dispose();
    this.lightBar.dispose();
    this.vibrator.dispose();
    this.vibrator2.dispose();
    this.lineVibrator.dispose();
    this.projBoard.dispose();
    for (const acc of this._accessories) this._scene.remove(acc);
    this._accessories = [];
  }
}
