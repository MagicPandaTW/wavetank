/**
 * runDebugTest.js
 * Milestone 1 的驗收腳本：純 Node.js 執行，不依賴瀏覽器或 Three.js。
 *
 * 執行方式：
 *   node src/core/debug/runDebugTest.js
 *
 * 這個腳本會依序驗證：
 * 1. 波源參數是否滿足 v = fλ
 * 2. 波場能否隨時間正常更新（跑 50 步並印出統計值）
 * 3. 波前傳播的因果性（尚未到達的區域高度應為 0）
 * 4. 吸收邊界是否確實讓邊緣振幅衰減
 */

import { WaveSource } from '../WaveSource.js';
import { SourceManager } from '../SourceManager.js';
import { WaveField } from '../WaveField.js';
import { SimulationClock } from '../SimulationClock.js';
import { AbsorbingBoundary } from '../BoundaryCondition.js';
import { PhysicsConstants } from '../PhysicsConstants.js';

console.log('========== Milestone 1：core 物理層驗收 ==========\n');

// ---------- 1. 建立波源並驗證 v = fλ ----------
const source = new WaveSource({
  x: 0,
  y: 0,
  frequency: 2,     // Hz
  waveSpeed: 1,      // m/s
  amplitude: 0.05,   // m
  phase: 0,
  damping: 0.3,      // 每公尺衰減係數
  startTime: 0,
});

console.log('【波源參數】');
console.log(`  frequency (f) = ${source.frequency} Hz`);
console.log(`  waveSpeed (v) = ${source.waveSpeed} m/s`);
console.log(`  wavelength (λ, 由 v/f 推導) = ${source.wavelength.toFixed(4)} m`);

const consistent = PhysicsConstants.isConsistent(
  source.waveSpeed,
  source.frequency,
  source.wavelength
);
console.log(`  v = fλ 是否成立？ ${consistent ? '✅ 是' : '❌ 否（有 bug）'}\n`);

// ---------- 2. 組裝 SourceManager / WaveField / SimulationClock ----------
const sourceManager = new SourceManager();
sourceManager.addSource(source);

const boundary = new AbsorbingBoundary({ width: 0.3 });

const field = new WaveField({
  gridSizeX: 64,
  gridSizeY: 64,
  domainWidth: 2,
  domainHeight: 2,
  sourceManager,
  boundaryCondition: boundary,
  modifiers: [], // V1：空陣列，僅驗證流程不會出錯
});

const clock = new SimulationClock({
  onTick: (dt) => field.update(dt),
  onReset: () => field.reset(),
});
clock.play();

// ---------- 3. 跑 50 步，每 10 步印出統計值 ----------
console.log('【模擬過程】(dt = 0.05s，共 50 步)');
const dt = 0.05;
for (let step = 1; step <= 50; step++) {
  clock.tick(dt);
  if (step % 10 === 0) {
    const stats = field.getStats();
    console.log(
      `  step ${String(step).padStart(2, ' ')} | t = ${stats.time.toFixed(2)}s` +
        ` | min = ${stats.min.toFixed(5)} | max = ${stats.max.toFixed(5)}` +
        ` | mean = ${stats.mean.toExponential(3)}`
    );
  }
}

// ---------- 4. 驗證波前因果性 ----------
console.log('\n【波前因果性檢查】');
const farX = 0.9; // 接近水槽邊緣，但仍在吸收帶之外
const earlyTime = 0.1; // 波速 1 m/s，走到 0.9m 需要 0.9 秒，此時波不該到
const heightBeforeWaveArrives = source.getHeightAt(farX, 0, earlyTime);
console.log(
  `  t = ${earlyTime}s 時，距波源 ${farX}m 處的高度 = ${heightBeforeWaveArrives}` +
    `（應為 0，波前尚未到達）`
);

const lateTime = 1.2;
const heightAfterWaveArrives = source.getHeightAt(farX, 0, lateTime);
console.log(
  `  t = ${lateTime}s 時，距波源 ${farX}m 處的高度 = ${heightAfterWaveArrives.toFixed(5)}` +
    `（應非 0，波前已經通過）`
);

// ---------- 5. 驗證吸收邊界確實衰減 ----------
console.log('\n【吸收邊界檢查】');
field.reset();
clock.reset();
clock.play();
for (let step = 0; step < 200; step++) {
  clock.tick(dt); // 讓場穩定下來，波傳到邊緣
}
const centerHeight = Math.abs(field.sampleHeight(0, 0));
const edgeHeight = Math.abs(field.sampleHeight(0.95, 0)); // 靠近邊緣（吸收帶內）
console.log(`  水槽中心 |高度| ≈ ${centerHeight.toFixed(5)}`);
console.log(
  `  靠近邊緣 |高度| ≈ ${edgeHeight.toFixed(5)}（應明顯小於中心，因為吸收邊界 + 距離衰減）`
);

console.log('\n========== 驗收腳本結束 ==========');
