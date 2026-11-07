/**
 * three-demo/main.js — UI Architecture V1
 *
 * 四層獨立系統：
 *   ① Source     — 波源切換，各自記憶上次設定
 *   ② Experiment — 教學情境（目前只有自由水面，配件架構預留）
 *   ③ View       — 觀察視角（立體/俯視/側視）
 *   ④ Display    — 渲染顯示（水面/光源/Z軸）
 *
 * Physics Engine: FDTD（唯一引擎，見 DecisionLog D011/D012）。
 * 舊 analytic engine（WaveField/WaveSource(物理計算)/SourceManager/
 * AbsorbingBoundary）不再接線於此檔案，但原始檔案保留在 src/core/ 作為
 * 歷史備份，未刪除。
 *
 * WaveSource / LinePlaneSource 這兩個類別在這裡繼續被使用，但角色改變了：
 * 不再負責高度場計算，純粹當作「震動器動畫的參數容器」（震動器視覺擺動的
 * 頻率/位置來源），實際物理計算全部由 FDTDWaveField 負責。
 */

import { WaveSource }          from '../src/core/WaveSource.js';
import { SimulationClock }     from '../src/core/SimulationClock.js';
import { FDTDWaveField }       from '../src/core/FDTDWaveField.js';
import { SceneManager }        from '../src/render/SceneManager.js';
import { WaterSurfaceMesh }    from '../src/render/WaterSurfaceMesh.js';
import { WaterTank }           from '../src/render/tank/WaterTank.js';
import { LinePlaneSource }     from '../src/render/LinePlaneSource.js';
import { TopTeachingOverlay }  from '../src/render/TopTeachingOverlay.js';
import { BOARD_Y }             from '../src/render/tank/ProjectionBoard.js';
import { NodalLines }          from '../src/render/NodalLines.js';
import * as THREE              from 'three';

// ─── 常數 ─────────────────────────────────────────────────────────────────────
const GRID_SIZE   = 128;
const DOMAIN_SIZE = 0.33;
const GRID_DX     = DOMAIN_SIZE / (GRID_SIZE - 1);

// Line Source 造波器寬度：比原本 analytic 版本（±0.145）更貼近水槽全寬，
// 是先前 FDTD 驗證階段已經確認過的教學品質調整（縮小造波器兩端繞射造成的
// 泛白區），不是本次 Sprint 新增的物理功能，延續沿用。
// Line Source 造波器：真正端點延伸進「看不見的緩衝帶」（padding），老師
// 仍然只看得到可視範圍內的部分。這是先前輪評估過的結果：把真正端點推到
// 緩衝帶深處，可視範圍內的振幅分布會被拉平（邊緣振幅比例從約 0.52
// 提升到約 1.04，繞射造成的衰減幾乎消失），不是靠人工數值修正，是
// 讓有限長度造波器本身的繞射現象發生在畫面看不到的地方。
//
// 這輪新增「長度」跟「左右位移」兩個控制，改成可調整而不是寫死常數。
// _computeLineXRange() 統一算出實際的 xMin/xMax，並且用 field 自己的
// simDomainWidth/dx 動態算出安全邊界（離真正模擬牆至少留 2 格），
// 不管老師怎麼組合長度跟位移，都不會讓端點跑到 sim 網格外面。
let _lineLength = 0.49;   // 預設＝先前驗證過可行的版本（±0.245）
let _lineXOffset = 0;     // 正值往畫面右側，負值往畫面左側

/**
 * 反射／折射模式下，線波源物理長度要隨介面角度自動收縮——這是這輪
 * 新增的部分，理由見下方完整推導。
 *
 * 問題根源：線波源的真正物理端點故意延伸進看不見的 padding（見上面
 * 的說明，這是先前就有的設計，為了拉平可視範圍內的振幅分布）。角度
 * 為 0°（水平反射板）時，這些藏在 padding 裡的波源，往 +y 方向射出
 * 撞到水平反射板，會直接原路彈回（x 座標不變），永遠不會偏移回可視
 * 範圍——這也是「反射面為 0° 時不會出現異常」的原因。但反射板有角度
 * 時，反射方向會多出一個水平分量（sin2θ），這些藏在 padding 的波源
 * 反射之後，路徑可能會偏移、重新切回可視水槽，變成一道從「看不見的
 * 地方」冒出來的異常波紋，看起來像波跑到反射板另一側去了——但其實
 * 反射板本身完全沒有漏波，問題出在波源不該延伸這麼遠。折射模式同理
 * （用 Snell's law 算折射方向，取代反射方向）。
 *
 * 做法：把線波源上每個候選 x 位置，都當成一條沿 +y 方向出發的射線，
 * 算它撞到界面（反射板／折射分界線）之後的新方向，检查這條新方向的
 * 射線會不會重新穿過可視水槽矩形——如果原本這個 x 就在可視範圍內，
 * 一律保留（那是老師看得到的、正常的波源，不能因為這個檢查被排除）；
 * 如果這個 x 落在看不見的 padding 裡，且反射/折射後的路徑會重新進入
 * 可視矩形，就不安全，這個 x 不該注入。從可視邊緣往外掃描，找到第一個
 * 不安全的 x，那就是這一側的安全上限——因為反射板/折射線可能不是
 * 左右對稱擺放（anchorY 偏移、角度非 0 都會造成不對稱），左右兩側的
 * 安全長度用各自獨立算，不假設對稱。
 *
 * 算出來的安全上限拿去收窄 _computeLineXRange() 的 xMin/xMax，超出
 * 的部分直接不注入——不是額外加一層新的 taper，_buildLineKernel() 本來
 * 就會在傳進去的 xMin/xMax 兩端做 3 格的 smoothstep 收邊（見
 * FDTDWaveField.js 的說明），收窄範圍之後這個既有機制自動套用在新的、
 * 更安全的端點上，不用重複實作。
 */
function _rayReentersVisibleTank(sourceX, sourceY, geo, mode, speedRatio) {
  const { anchor, normal } = geo;
  const tangent = { x: normal.y, y: -normal.x };

  // 界面直線 anchor + s*tangent，求它跟 x = sourceX 的交點（射線沿
  // +y 方向前進，x 座標在撞到界面之前不會變，所以交點 x 一定等於
  // sourceX，只需要解交點 y）。
  if (Math.abs(tangent.x) < 1e-6) return false; // 界面幾乎垂直，這輪允許的角度範圍(0~60°)不會發生，防呆
  const s = (sourceX - anchor.x) / tangent.x;
  const iy = anchor.y + s * tangent.y;

  const dir = { x: 0, y: 1 };
  const dot = dir.x * normal.x + dir.y * normal.y;
  let newDir;
  if (mode === 'refract') {
    const sinI = dir.x * tangent.x + dir.y * tangent.y;
    const sinT = sinI * speedRatio;
    if (Math.abs(sinT) <= 1) {
      const cosT = Math.sqrt(Math.max(0, 1 - sinT * sinT)) * (dot >= 0 ? 1 : -1);
      newDir = { x: normal.x * cosT + tangent.x * sinT, y: normal.y * cosT + tangent.y * sinT };
    } else {
      // 全反射（sinT 超出範圍），保守起見當反射處理，不是直接放行
      newDir = { x: dir.x - 2 * dot * normal.x, y: dir.y - 2 * dot * normal.y };
    }
  } else {
    newDir = { x: dir.x - 2 * dot * normal.x, y: dir.y - 2 * dot * normal.y };
  }

  // 沿新方向 P(t) = (sourceX, iy) + t*newDir，t>=0，檢查會不會經過
  // 可視水槽矩形 [-halfW,halfW] x [-halfH,halfH]。邊界用嚴格不等式，
  // 避免掃描起點剛好卡在可視邊界上時，被誤判成「本來就在裡面」。
  const half = DOMAIN_SIZE / 2;
  function boundInterval(p0, d) {
    if (Math.abs(d) < 1e-9) return (p0 > -half && p0 < half) ? [0, Infinity] : null;
    let t1 = (-half - p0) / d, t2 = (half - p0) / d;
    if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
    return [t1, t2];
  }
  const xi = boundInterval(sourceX, newDir.x);
  const yi = boundInterval(iy, newDir.y);
  if (!xi || !yi) return false;
  const lo = Math.max(xi[0], yi[0], 0);
  const hi = Math.min(xi[1], yi[1]);
  return lo < hi; // 嚴格小於，只是「擦到邊界」不算重新進入
}

/**
 * 掃描可視邊緣往外到 padding 極限，找出線波源左右兩側各自的安全延伸
 * 上限（超過這個距離就會發生「反射/折射後重新進入可視水槽」的異常）。
 * 不用逐格開關波源，只求一段連續的安全範圍，見上方完整說明。
 */
function _computeSafeLineHalfExtent(sourceY, geo, mode, speedRatio) {
  const half = DOMAIN_SIZE / 2;
  const paddingLimit = field.simDomainWidth / 2 - 2 * field.dx;
  const step = field.dx;

  let leftSafe = half, rightSafe = half;
  // 從可視邊緣「往外一步」開始掃，避開邊界本身的歧異點（見
  // boundInterval 的說明——掃描起點剛好貼在邊界上時，方向不變的
  // 那一軸會被判定成「一直在裡面」，第一步就誤判成不安全）。
  for (let x = half + step; x <= paddingLimit; x += step) {
    if (_rayReentersVisibleTank(-x, sourceY, geo, mode, speedRatio)) break;
    leftSafe = x;
  }
  for (let x = half + step; x <= paddingLimit; x += step) {
    if (_rayReentersVisibleTank(x, sourceY, geo, mode, speedRatio)) break;
    rightSafe = x;
  }
  return { leftSafe, rightSafe };
}

function _computeLineXRange() {
  let safeLeft, safeRight;

  const inReflection = _teachingMode === 'reflection' && _reflectionAngle != null;
  const inRefraction  = _teachingMode === 'refraction'  && _refractionAngle != null;

  if ((inReflection || inRefraction) && field) {
    const angleDeg = inReflection ? _reflectionAngle : _refractionAngle;
    const anchorY  = inReflection ? _reflectionAnchorY : _refractionAnchorY;
    const rad = (angleDeg * Math.PI) / 180;
    const geo = {
      anchor: { x: 0, y: anchorY },
      normal: { x: -Math.sin(rad), y: Math.cos(rad) },
    };
    const mode = inReflection ? 'reflect' : 'refract';
    const speedRatio = inRefraction ? _refractionSpeedRatio : null;
    const sourceY = _sourceParams.line.y;
    const extent = _computeSafeLineHalfExtent(sourceY, geo, mode, speedRatio);
    safeLeft = extent.leftSafe;
    safeRight = extent.rightSafe;
  } else {
    const safeHalf = field.simDomainWidth / 2 - 2 * field.dx;
    safeLeft = safeRight = safeHalf;
  }

  let xMin = _lineXOffset - _lineLength / 2;
  let xMax = _lineXOffset + _lineLength / 2;
  xMin = Math.max(xMin, -safeLeft);
  xMax = Math.min(xMax, safeRight);
  return { xMin, xMax };
}

/**
 * Render 專用範圍：跟 _computeLineXRange() 算出來的物理端點是兩回事——
 * 物理端點可能延伸進看不見的 padding，但造波板的視覺模型不應該畫出
 * 水槽外面（會穿出玻璃壁，看起來很怪）。這裡把 physics 的 xMin/xMax
 * 裁切到可視水槽範圍（留 0.012m 邊距，跟 WaterTank.js 原本的裙邊margin
 * 一致），純粹給 LineVibrator.setSpan() 用，不影響 field.setSourceConfig()
 * 傳的 physics 端點。
 */
function _computeLineRenderRange() {
  const { xMin, xMax } = _computeLineXRange();
  const visHalf = DOMAIN_SIZE / 2 - 0.012;
  return {
    renderXMin: Math.max(xMin, -visHalf),
    renderXMax: Math.min(xMax, visHalf),
  };
}

// 俯視三段距離
const TOP_DISTANCES = { far: 0.80, mid: 0.45, near: 0.15 };
let _topDist = 'mid';

// ─── ① SOURCE：各波源的預設與記憶狀態 ───────────────────────────────────────
// 每個 source 記住自己的 last-used 參數，切換來回時保留各自設定。
// damping 欄位保留在資料結構裡（避免動到其他儲存/還原邏輯的形狀），
// 但 UI 已隱藏、FDTD 不會讀取這個值（見下方「Damping」說明）。
const _sourceParams = {
  point: {
    frequency: 1.5, waveSpeed: 0.075, amplitude: 0.002, damping: 0.30,
    x: 0, y: -0.13,
  },
  line: {
    frequency: 2.5, waveSpeed: 0.060, amplitude: 0.002, damping: 0,
    x: 0, y: -0.13,
  },
  double: {
    frequency: 2.5, waveSpeed: 0.060, amplitude: 0.002, damping: 0.25,
    x: 0, y: -0.13,
    n: 14, reversed: false,
  },
};
let _sourceType = 'point';

// Double Source 格點計算
const DOUBLE_N_DEFAULT = 14;
let _doubleN            = DOUBLE_N_DEFAULT;
let _doublePhaseReversed = false;

// _doubleXR 純粹用於「分隔距離」的 UI 顯示計算（例如 sep-lambda-ratio），
// 跟 FDTD 實際內部怎麼放置兩個波源無關——FDTD 自己的格線對稱定位邏輯在
// FDTDWaveField._buildDoubleKernel() 裡，兩者算出來的座標理論上一致
// （都是格點對稱），但視覺震動器的實際位置一律以 field.doubleSourcePositions
// 回報的座標為準（見 _updateDoublePositions()），不是這個公式，避免兩邊
// 算法萬一有微小差異時視覺跟物理對不上。
function _doubleXR(n) {
  return -DOMAIN_SIZE / 2 + (64 + n) * GRID_DX;
}

// ─── 物理核心：FDTD（唯一引擎） ────────────────────────────────────────────────
const p0 = _sourceParams.point;

// WaveSource / LinePlaneSource：只作為震動器動畫的參數容器，不參與物理計算。
const pointSource = new WaveSource({
  x: p0.x, y: p0.y,
  frequency: p0.frequency, waveSpeed: p0.waveSpeed,
  amplitude:  p0.amplitude, damping: p0.damping,
});

const doubleSourceL = new WaveSource({
  x: -_doubleXR(DOUBLE_N_DEFAULT), y: -0.13,
  frequency: 2.5, waveSpeed: 0.060, amplitude: 0.002, damping: 0.25,
});
const doubleSourceR = new WaveSource({
  x:  _doubleXR(DOUBLE_N_DEFAULT), y: -0.13,
  frequency: 2.5, waveSpeed: 0.060, amplitude: 0.002, damping: 0.25,
});

const linePlaneSource = new LinePlaneSource({
  // xMin/xMax 這裡只是建構參數，這個物件之後只有 frequency/waveSpeed/
  // amplitude 會被讀取（純粹是震動器動畫的參數容器，不參與物理計算），
  // 所以直接給預設長度的靜態值即可，不需要呼叫 _computeLineXRange()
  // ——這行執行時 field 都還沒建構，呼叫會出錯。
  y: -0.13, xMin: -_lineLength / 2, xMax: _lineLength / 2,
  frequency: 2.5, waveSpeed: 0.060, amplitude: 0.002, damping: 0,
});

// ─── fdtd-150: Reflection / Refraction / Line Injection 三個獨立 Debug
// 開關（不開放教師 UI，只能網址參數或改常數）─────────────────────────
//
//   Line Source Injection（沿用 fdtd-149，這輪新增 lineInjection 當
//   lineSourceMode 的別名，跟人工那邊已經用慣的名字對齊，兩個名字都
//   收）：
//     ?lineInjection=velocity 或 ?lineSourceMode=velocity
//     預設 hard——這輪正式驗收全部用 hard，velocity 只留 debug 選項，
//     不再繼續校正它的 gain（見 CHANGELOG-150.md）。
//
//   Reflection 邊界條件（fdtd-150 新增）：
//     ?reflectionBoundary=neumannGhost
//     預設 legacy（現行 Dirichlet），跟修改前逐位元一致。
//
//   Refraction 求解器（fdtd-150 新增）：
//     ?refractionSolver=fluxHarmonic 或 ?refractionSolver=fluxArithmetic
//     預設 legacy（現行非守恆形式），跟修改前逐位元一致。
//
// 三者互相獨立，可以任意組合（例如同時開 neumannGhost + fluxHarmonic），
// 正式預設全部維持 legacy／hard，等老師完成肉眼 A/B 驗收後再決定要不要
// 正式切換，這裡不預先幫忙下決定。
// 2026-11-07：線波源預設改成 'analytic'（解析平面波＋只算散射場，見
// FDTDWaveField.js 檔案開頭說明）——入射平面波在側邊不再被吸收帶拉彎，
// 老師看到的「邊緣反射干擾」就是這個。?lineInjection=hard 可切回舊行為比較。
const DEBUG_LINE_SOURCE_MODE = 'analytic'; // 'analytic' | 'hard' | 'velocity'
const DEBUG_REFLECTION_BOUNDARY_MODE = 'legacy'; // 'legacy' | 'neumannGhost'
const DEBUG_REFRACTION_SOLVER_MODE = 'legacy'; // 'legacy' | 'fluxHarmonic' | 'fluxArithmetic'

const _debugParams = new URLSearchParams(window.location.search);

const LINE_SOURCE_MODE_RAW = (_debugParams.get('lineInjection') || _debugParams.get('lineSourceMode') || DEBUG_LINE_SOURCE_MODE).toLowerCase();
const LINE_SOURCE_MODE =
  LINE_SOURCE_MODE_RAW === 'velocity' ? 'velocity' :
  LINE_SOURCE_MODE_RAW === 'hard' ? 'hard' :
  'analytic';

const REFLECTION_BOUNDARY_MODE =
  (_debugParams.get('reflectionBoundary') || DEBUG_REFLECTION_BOUNDARY_MODE).toLowerCase() === 'neumannghost'
    ? 'neumannGhost'
    : 'legacy';

const REFRACTION_SOLVER_MODE_RAW = (_debugParams.get('refractionSolver') || DEBUG_REFRACTION_SOLVER_MODE).toLowerCase();
const REFRACTION_SOLVER_MODE =
  REFRACTION_SOLVER_MODE_RAW === 'fluxharmonic' ? 'fluxHarmonic' :
  REFRACTION_SOLVER_MODE_RAW === 'fluxarithmetic' ? 'fluxArithmetic' :
  'legacy';

// fdtd-151 Phase A：水面顏色 debug 顯示模式，見 WaterSurfaceMesh.js 的
// setSurfaceColorMode() 說明。跟上面三個一樣：只能網址參數，不開放
// 教師 UI，正式預設 'normal'（沿用 fdtd-150 的顏色，逐位元不變）。
const DEBUG_SURFACE_COLOR_MODE = 'normal'; // 'normal' | 'symmetricGray' | 'heightOnly'
const SURFACE_COLOR_MODE_RAW = (_debugParams.get('surfaceColorMode') || DEBUG_SURFACE_COLOR_MODE).toLowerCase();
const SURFACE_COLOR_MODE =
  SURFACE_COLOR_MODE_RAW === 'symmetricgray' ? 'symmetricGray' :
  SURFACE_COLOR_MODE_RAW === 'heightonly' ? 'heightOnly' :
  'normal';

// FDTD 是唯一 Physics Engine（D011/D012）。field.heights 的介面跟舊
// analytic WaveField 完全相容，render 層不需要知道底下換了引擎。
const field = new FDTDWaveField({
  gridSizeX: GRID_SIZE, gridSizeY: GRID_SIZE,
  domainWidth: DOMAIN_SIZE, domainHeight: DOMAIN_SIZE,
  waveSpeed: p0.waveSpeed,
});

field.setLineSourceInjectionMode(LINE_SOURCE_MODE);
field.setReflectionBoundaryMode(REFLECTION_BOUNDARY_MODE);
field.setRefractionSolverMode(REFRACTION_SOLVER_MODE);

field.setSourceConfig({
  type: 'point', x: p0.x, y: p0.y,
  frequency: p0.frequency, waveSpeed: p0.waveSpeed, amplitude: p0.amplitude,
});


let cpuMs = 0;
const clock = new SimulationClock({
  onTick:  (dt) => { const t0 = performance.now(); field.update(dt); cpuMs = performance.now() - t0; },
  onReset: () => { field.reset(); cpuMs = 0; },
});
clock.play();

/**
 * 任何會影響 Physics 的設定改變，一律呼叫這個——清空波場、時間歸零，
 * 重新從頭開始這個實驗，不讓上一個實驗的殘留波形污染新設定。
 * clock.reset() 內部已經會透過 onReset callback 呼叫 field.reset()
 * （見上面 new SimulationClock() 的建構參數），這裡不用再呼叫一次。
 * 範圍是「所有 Physics Parameter」：波源類型/頻率/波速/邊界寬度、
 * 反射/折射/繞射的開關與各項參數、脈衝模式設定——不是只有波源本身。
 */
// fdtd-162：連續模式「隨時停止/恢復波源」的狀態。field.setSourceConfig()
// 每次都是整個物件換新（見 setSourceType() 等處），不會保留舊物件上的
// enabled 旗標，所以「停止」這個狀態要在 UI 層自己記住，每次 reset
// 之後都重新套用一次，不然只要中間有任何其他操作觸發
// _resetPhysicsAndReplay()（調頻率、切分頁……），停止狀態就會被悄悄
// 復原，教學上會很困惑。
let _sourceEnabled = true;

function _resetPhysicsAndReplay() {
  clock.reset();
  field.setSourceEnabled(_sourceEnabled); // 讓「已停止」狀態撐過這次 reset
  // 這輪對話定案：脈衝模式切換過去（或任何在脈衝模式下觸發的reset，
  // 例如調頻率、調波速……）不應該自動發射第一發，要等老師按「點發」
  // 才會有波動。問題出在 field.reset() 每次都會把
  // sourceConfig.startTime 設回 0，而 reset 後 field.time 也是 0，
  // 兩個相減 dtSinceStart=0，剛好落在 [0, burstDuration) 這個
  // active window 裡面，變成「reset完當下就自動算一次觸發」，跟
  // 「停止」狀態被悄悄復原是同一類問題（見上面 _sourceEnabled 那段
  // 註解）。修法一樣：reset 完之後，如果目前是脈衝模式，把
  // startTime 主動推到很久以前，讓這一刻已經確定過了 active window，
  // 回到「等待點發」的靜默狀態。
  if (field._sourceMode === 'pulse' && field.sourceConfig) {
    field.sourceConfig.startTime = -1e6;
  }
  clock.play();
  _syncPlayPauseButtons();
}

// ─── 渲染層 ──────────────────────────────────────────────────────────────────
const canvas   = document.getElementById('three-canvas');
const sceneMgr = new SceneManager({ canvas });

const waterMesh = new WaterSurfaceMesh({
  scene: sceneMgr.scene,
  gridSizeX: GRID_SIZE, gridSizeY: GRID_SIZE,
  domainWidth: DOMAIN_SIZE, domainHeight: DOMAIN_SIZE,
  heightScale: 1, waterMode: 'transparent',
  surfaceColorMode: SURFACE_COLOR_MODE,
});

const waterTank = new WaterTank({
  scene: sceneMgr.scene,
  domainWidth: DOMAIN_SIZE, domainHeight: DOMAIN_SIZE,
});
waterTank.setSourcePosition(pointSource.x, pointSource.y);

// 俯視教學視角：獨立於 Three.js 場景的黑底白線疊層，見
// src/render/TopTeachingOverlay.js 開頭說明。目前只支援 Point/Line
// Source（free 情境），可用性判斷見 _topTeachAvailable()。
const topTeachCanvasEl = document.getElementById('top-teach-canvas');
const topTeachOverlay = topTeachCanvasEl
  ? new TopTeachingOverlay({ canvas: topTeachCanvasEl, domainWidth: DOMAIN_SIZE, domainHeight: DOMAIN_SIZE })
  : null;
let _topTeachActive = false;

// ─── ① SOURCE 管理 ────────────────────────────────────────────────────────────

// 儲存目前 source 的參數到 _sourceParams
function _saveSourceParams() {
  const p = _sourceParams[_sourceType];
  p.frequency = pointSource.frequency;
  p.waveSpeed = pointSource.waveSpeed;
  p.amplitude = pointSource.amplitude;
  p.damping   = _sourceType === 'line' ? 0 : pointSource.damping;
  if (_sourceType === 'double') {
    p.n        = _doubleN;
    p.reversed = _doublePhaseReversed;
  }
}

// 從 _sourceParams 恢復 source 的參數到 UI 和物件
function _restoreSourceParams(type) {
  const p = _sourceParams[type];

  // 更新主要 UI 滑桿
  const cfEl = document.getElementById('c-f');
  const cvEl = document.getElementById('c-v');
  const cdEl = document.getElementById('c-d');
  if (cfEl) { cfEl.value = p.frequency; document.getElementById('v-f').textContent = `${p.frequency.toFixed(1)} Hz`; }
  if (cvEl) { cvEl.value = p.waveSpeed; document.getElementById('v-v').textContent = `${p.waveSpeed.toFixed(3)} m/s`; }
  if (cdEl) { cdEl.value = p.damping;   document.getElementById('v-d').textContent = p.damping.toFixed(2); }

  // 套用到波源物件
  pointSource.frequency = p.frequency;
  pointSource.waveSpeed = p.waveSpeed;
  pointSource.amplitude = p.amplitude;
  pointSource.damping   = p.damping;

  if (type === 'double') {
    _doubleN            = p.n;
    _doublePhaseReversed = p.reversed;
    const sepEl = document.getElementById('c-sep');
    if (sepEl) sepEl.value = _doubleN;
    document.querySelectorAll('.phase-btn').forEach(b =>
      b.classList.toggle('active', b.dataset.phase === (p.reversed ? 'anti' : 'sync'))
    );
  }
}

function setSourceType(type) {
  // 儲存目前 source 的參數
  _saveSourceParams();

  _sourceType = type;

  // 恢復新 source 的上次設定（UI 滑桿 + WaveSource 動畫參數容器）
  _restoreSourceParams(type);

  if (type === 'point') {
    const p = _sourceParams.point;
    field.setSourceConfig({
      type: 'point', x: p.x, y: p.y,
      frequency: p.frequency, waveSpeed: p.waveSpeed, amplitude: p.amplitude,
    });
    waterTank.vibrator._group.visible  = true;
    waterTank.vibrator2._group.visible = false;
    waterTank.lineVibrator.visible     = false;
    waterTank.setSourcePosition(pointSource.x, pointSource.y);

  } else if (type === 'line') {
    const p = _sourceParams.line;
    linePlaneSource.frequency = p.frequency;
    linePlaneSource.waveSpeed = p.waveSpeed;
    linePlaneSource.amplitude = p.amplitude;
    const { xMin, xMax } = _computeLineXRange();
    field.setSourceConfig({
      type: 'line', y: p.y, xMin, xMax,
      frequency: p.frequency, waveSpeed: p.waveSpeed, amplitude: p.amplitude,
    });
    const { renderXMin, renderXMax } = _computeLineRenderRange();
    waterTank.lineVibrator.setSpan(renderXMin, renderXMax);
    // 導波側壁（隱形通道）已放棄——實測發現反射波會被通道卡住，學生看不到
    // 乾淨的反射效果，改成加強水槽本身的緩衝帶吸收（見 field 建構參數）。
    waterTank.vibrator._group.visible  = false;
    waterTank.vibrator2._group.visible = false;
    waterTank.lineVibrator.visible     = true;
    // 線波源不進 Teaching View
    _exitTeachView();

  } else if (type === 'double') {
    const pd = _sourceParams.double;
    for (const s of [doubleSourceL, doubleSourceR]) {
      s.frequency = pd.frequency;
      s.waveSpeed = pd.waveSpeed;
    }
    doubleSourceL.phase    = 0;
    doubleSourceR.phase    = 0;
    doubleSourceL.amplitude =  Math.abs(pd.amplitude);
    doubleSourceR.amplitude = _doublePhaseReversed
      ? -Math.abs(pd.amplitude) : Math.abs(pd.amplitude);

    field.setSourceConfig({
      type: 'double', y: pd.y, n: _doubleN,
      frequency: pd.frequency, waveSpeed: pd.waveSpeed, amplitude: pd.amplitude,
      reversed: _doublePhaseReversed,
    });
    _updateDoublePositions();

    waterTank.vibrator._group.visible  = true;
    waterTank.vibrator2._group.visible = true;
    waterTank.lineVibrator.visible     = false;
  }

  // UI 狀態
  document.querySelectorAll('.source-tab').forEach(b =>
    b.classList.toggle('active', b.dataset.source === type)
  );
  const phaseCtrl = document.getElementById('phase-ctrl');
  if (phaseCtrl) phaseCtrl.hidden = (type !== 'double');
  _syncNodalCtrlVisibility();
  // 線波源長度/位移控制已搬到左側「進階設定」（#adv-line-ctrl），
  // 顯示與否由 _updateModeUI() 統一處理，這裡不用再管。

  // 提示文字（damping 已從 UI 移除，點波源提示不再提「阻尼」）
  const hints = {
    point:  '觀察點波源向外傳播的圓形水波。',
    line:   '線波源產生平面波（等間距波前）。\n切換 3× 或 6× 可清楚看到波前。',
    double: '兩個同相點波源形成干涉圖樣。\n腹線 = 建設性干涉；節線 = 破壞性干涉。',
  };
  const hintEl = document.getElementById('preset-hint');
  if (hintEl) hintEl.textContent = hints[type] ?? '';

  // Plane Reflection / Refraction / Diffraction 本 Sprint 不支援 Double
  // Source：切到 double 時自動停用場內效果，UI 維持在該分頁但顯示提示
  // 文字、滑桿禁用；切回 point/line 時，如果該分頁還是選中的，會自動恢復。
  if (typeof _updateReflectionUI === 'function') _updateReflectionUI();
  if (typeof _applyReflectionState === 'function') _applyReflectionState();
  if (typeof _updateRefractionUI === 'function') _updateRefractionUI();
  if (typeof _applyRefractionState === 'function') _applyRefractionState();
  if (typeof _updateSlitUI === 'function') _updateSlitUI();
  if (typeof _applySlitState === 'function') _applySlitState();
  if (typeof _updateTopTeachUI === 'function') _updateTopTeachUI();
  if (typeof _updateModeUI === 'function') _updateModeUI();

  _resetPhysicsAndReplay();
}

document.querySelectorAll('.source-tab').forEach(btn =>
  btn.addEventListener('click', () => setSourceType(btn.dataset.source))
);

// ─── Double Source：相位與間距 ────────────────────────────────────────────────
function setDoublePhase(reversed) {
  _doublePhaseReversed = reversed;
  _sourceParams.double.reversed = reversed;
  const amp = Math.abs(_sourceParams.double.amplitude);
  doubleSourceL.amplitude =  amp;
  doubleSourceR.amplitude = reversed ? -amp : amp;
  doubleSourceL.phase = doubleSourceR.phase = 0;
  if (_sourceType === 'double') {
    field.setDoubleReversed(reversed);
    _resetPhysicsAndReplay();
  }
  document.querySelectorAll('.phase-btn').forEach(b =>
    b.classList.toggle('active', b.dataset.phase === (reversed ? 'anti' : 'sync'))
  );
}
// ── 線波源長度／位移滑桿 ─────────────────────────────────────────────────

function _applyLineXRangeIfActive() {
  if (_sourceType !== 'line') return;
  const p = _sourceParams.line;
  const { xMin, xMax } = _computeLineXRange();
  field.setSourceConfig({
    type: 'line', y: p.y, xMin, xMax,
    frequency: p.frequency, waveSpeed: p.waveSpeed, amplitude: p.amplitude,
  });
  const { renderXMin, renderXMax } = _computeLineRenderRange();
  waterTank.lineVibrator.setSpan(renderXMin, renderXMax);
}

document.getElementById('c-line-length')?.addEventListener('input', (e) => {
  _lineLength = parseFloat(e.target.value);
  const v = document.getElementById('v-line-length');
  if (v) v.textContent = `${_lineLength.toFixed(2)} m`;
  _applyLineXRangeIfActive();
  _resetPhysicsAndReplay();
});

document.getElementById('c-line-offset')?.addEventListener('input', (e) => {
  _lineXOffset = parseFloat(e.target.value);
  const v = document.getElementById('v-line-offset');
  if (v) v.textContent = `${_lineXOffset >= 0 ? '+' : ''}${_lineXOffset.toFixed(2)} m`;
  _applyLineXRangeIfActive();
  _resetPhysicsAndReplay();
});

document.querySelectorAll('.phase-btn').forEach(btn =>
  btn.addEventListener('click', () => setDoublePhase(btn.dataset.phase === 'anti'))
);

// ── 波源時間模式：連續 / 脈衝 ──────────────────────────────────────────
// fdtd-164：脈衝模式改成單次觸發——每次按「⚡ 點發」燒一次
// burst（pulseCount 個週期，實際秒數由 FDTDWaveField 內部用「目前
// frequency」即時換算），不會自動重複、也不需要「靜默間隔」這個概念，
// 使用者直接定案「不需要停滯時間，全部改成觸發式」。原本的
// pulseGap／「靜默間隔」滑桿已經拿掉（見 index.html #adv-pulse-ctrl
// 的說明），這裡對應不再需要 `_pulseGap` 這個變數。
let _pulseCount = 3;
const elPulseCtrl = document.getElementById('adv-pulse-ctrl');

function _applySourceMode(mode) {
  if (mode === 'pulse') {
    field.setSourceMode({ mode: 'pulse', pulseCount: _pulseCount });
  } else {
    field.setSourceMode({ mode: 'continuous' });
  }
  if (elPulseCtrl) elPulseCtrl.hidden = (mode !== 'pulse');

  // fdtd-162：切換連續/脈衝模式視為該模式的一次全新開始，「停止波源」
  // 狀態重設回「啟動中」，不要讓上次在連續模式按的「停止」殘留到這次。
  _sourceEnabled = true;
  const toggleBtn = document.getElementById('btn-source-toggle');
  if (toggleBtn) toggleBtn.textContent = '⏸ 停止波源';
  // 這輪對話定案：「停止波源」視為 debug 功能，不需要出現在教師 UI。
  // 底下 _sourceEnabled/setSourceEnabled() 的邏輯完全沒有刪，只是
  // 沒有 UI 入口可以點了，永遠停在「啟動中」的狀態——跟光源切換
  // 取消是同一個做法。
  document.getElementById('btn-source-toggle')?.toggleAttribute('hidden', true);
  document.getElementById('btn-pulse-fire')?.toggleAttribute('hidden', mode !== 'pulse');
}

document.querySelectorAll('.source-mode-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.source-mode-btn').forEach(b => b.classList.toggle('active', b === btn));
    _applySourceMode(btn.dataset.mode);
    _resetPhysicsAndReplay();
  });
});

// fdtd-162：連續模式「隨時停止/恢復波源」——只切換 sourceConfig.enabled，
// 不呼叫 _resetPhysicsAndReplay()（那會把 clock/field 全部重設，等於
// 把已經在槽裡的波清空，跟「暫停波源、看現有的波怎麼繼續傳播」的教學
// 目的相反）。
document.getElementById('btn-source-toggle')?.addEventListener('click', (e) => {
  _sourceEnabled = !_sourceEnabled;
  field.setSourceEnabled(_sourceEnabled);
  e.target.textContent = _sourceEnabled ? '⏸ 停止波源' : '▶ 恢復波源';
});

// fdtd-162：脈衝模式「點發」——立刻觸發新的一次 burst，一樣不呼叫
// _resetPhysicsAndReplay()（不清空現有波場，只是讓波源從現在開始重新
// 發射）。fdtd-164：單次觸發之後，這顆按鈕變成脈衝模式下唯一會產生
// 新波前的方式（不再有自動週期）。
document.getElementById('btn-pulse-fire')?.addEventListener('click', () => {
  field.triggerPulse();
});

document.getElementById('c-pulse-count')?.addEventListener('input', (e) => {
  _pulseCount = parseInt(e.target.value, 10);
  const v = document.getElementById('v-pulse-count');
  if (v) v.textContent = String(_pulseCount);
  field.setSourceMode({ mode: 'pulse', pulseCount: _pulseCount });
  _resetPhysicsAndReplay();
});


// 舊的「進入折射模式時套用脈衝預設」邏輯（5 週期／2.5 秒間隔）已被
// 新版教學模式系統取代——見 _applyModePresets('refraction')，套用的是
// 這輪教學 UI 規格給的 3 週期／2.5 秒間隔，數字不一樣，不要誤用這個
// 舊函式（已移除，避免兩套預設打架）。


// _updateDoublePositions：震動器視覺位置一律以 field.doubleSourcePositions
// 回報的座標為準（FDTD 內部格線對稱定位的實際結果），不是重新計算
// _doubleXR，避免視覺跟物理座標萬一有微小落差時對不上。
// field.doubleSourcePositions 只有在呼叫過 setSourceConfig({type:'double',...})
// 之後才會存在，所以這個函式預期在 setSourceConfig 之後呼叫。
function _updateDoublePositions() {
  const pos = field.doubleSourcePositions;
  if (!pos) return;
  const { leftX, rightX } = pos;
  doubleSourceL.x = leftX; doubleSourceL.y = -0.13;
  doubleSourceR.x = rightX; doubleSourceR.y = -0.13;
  if (_sourceType === 'double') {
    waterTank.setSourcePosition(leftX, -0.13);
    waterTank.setSourcePosition2(rightX, -0.13);
  }
}

// ─── ② EXPERIMENT：Plane Reflection ─────────────────────────────────────────
// 反射板視覺：純粹用 Three.js 畫一條線，座標直接來自 field.planeReflectorEndpoints
// （FDTDWaveField 算好的可視水槽座標），這裡只是「WaveField.y → Three.js.z」
// 的渲染轉換，不是用 Three.js 算物理幾何。不修改 WaterSurfaceMesh/
// SceneManager/WaterTank，這個線段是獨立加到 scene 裡的。
let _experiment = 'free';
const REFLECTION_SNAP_ANGLES = [0, 30, 37, 45, 53, 60];
const REFLECTION_SNAP_TOLERANCE = 2; // 度
let _reflectionAngle = 45;
let _reflectionAnchorY = 0.055; // 預設＝可視水槽下方 1/3，跟 FDTDWaveField 的預設值一致（domainHeight/6）

// 反射板視覺：改成有厚度的板子（THREE.BoxGeometry），純粹渲染層的呈現，
// 物理端仍然是同一條線 mask，完全沒變。厚度/高度/顏色都是裝飾性的視覺
// 參數，跟 field.planeReflectorEndpoints 這兩個端點算出來的位置/角度
// 無關——這裡只是照物理算好的端點，用 Math.atan2 決定視覺板子要轉幾度，
// 不是拿 Three.js 的旋轉去反推或決定物理幾何。
//
// 明確分離：這個 box mesh 的任何視覺參數（厚度、高度、顏色、材質）都
// 不會、也不能反過來影響 FDTDWaveField 的 obstacleMask——mask 完全是
// 由 field.planeReflectorEndpoints 決定，跟這裡的視覺呈現是單向依賴
// （視覺讀物理，物理不讀視覺），改這個 mesh 的任何外觀參數都不會讓
// 反射計算跟著變粗或改變。
//
// 外觀改成薄金屬灰板（比細線明顯，但不會像厚牆）：厚度從 0.006 降到
// 0.003，高度也稍微降低，顏色從搶眼的黃橘色改成低調的灰藍色調，
// 加一點點金屬感的 emissive，不透明度降到看起來有質感但不突兀。
const REFLECTOR_BOARD_HEIGHT = 0.018; // 板子露出水面的視覺高度
const REFLECTOR_BOARD_THICKNESS = 0.003;
const reflectorBoardGeo = new THREE.BoxGeometry(1, REFLECTOR_BOARD_HEIGHT, REFLECTOR_BOARD_THICKNESS);
const reflectorBoardMat = new THREE.MeshPhongMaterial({
  color: 0x9aa7b4,           // 低調灰藍，薄金屬板的感覺
  emissive: 0x2a3038,
  emissiveIntensity: 0.25,
  shininess: 45,
  transparent: true,
  opacity: 0.72,
});
const reflectorBoard = new THREE.Mesh(reflectorBoardGeo, reflectorBoardMat);
reflectorBoard.visible = false;
sceneMgr.scene.add(reflectorBoard);

function _updateReflectorVisual() {
  const ep = field.planeReflectorEndpoints;
  if (!ep) { reflectorBoard.visible = false; return; }
  // WaveField (x,y) → Three.js (x,z)，跟專案其他地方的座標映射慣例一致。
  const x1 = ep.p1.x, z1 = ep.p1.y;
  const x2 = ep.p2.x, z2 = ep.p2.y;
  const length = Math.hypot(x2 - x1, z2 - z1);
  const midX = (x1 + x2) / 2;
  const midZ = (z1 + z2) / 2;
  const angle = Math.atan2(z2 - z1, x2 - x1); // 純渲染用，照物理端點算出來的方向擺放板子

  reflectorBoard.scale.set(length, 1, 1);
  reflectorBoard.position.set(midX, REFLECTOR_BOARD_HEIGHT / 2, midZ);
  reflectorBoard.rotation.set(0, -angle, 0);
  reflectorBoard.visible = true;
}

function _snapReflectionAngle(deg) {
  for (const snap of REFLECTION_SNAP_ANGLES) {
    if (Math.abs(deg - snap) <= REFLECTION_SNAP_TOLERANCE) return snap;
  }
  return deg;
}

function _applyReflectionState() {
  const active = _experiment === 'reflection' && _sourceType !== 'double';
  field.setPlaneReflector({ enabled: active, angleDeg: _reflectionAngle, anchorY: _reflectionAnchorY });
  _updateReflectorVisual();
  // 角度/位置變了，線波源的安全延伸範圍要跟著重算（見 _computeLineXRange()
  // 開頭的完整說明），不然改角度之後線波源還是用舊的（可能不安全的）端點。
  _applyLineXRangeIfActive();
}

const elReflCtrl = document.getElementById('reflection-ctrl');
const elReflAngleSlider = document.getElementById('c-refl-angle');
const elReflAngleValue = document.getElementById('v-refl-angle');
const elReflPosYSlider = document.getElementById('c-refl-posy');
const elReflPosYValue = document.getElementById('v-refl-posy');
const elReflDoubleWarning = document.getElementById('refl-double-warning');

function _formatReflPosLabel(y) {
  // 純粹描述性文字，不影響實際數值——中央、下方1/3、上方1/3 只是給老師
  // 一個方位感，實際位置還是看滑桿的連續數值。
  if (Math.abs(y) < 0.01) return '正中央';
  return y > 0 ? `下方 ${(y * 100).toFixed(1)}cm` : `上方 ${(-y * 100).toFixed(1)}cm`;
}

function _updateReflectionUI() {
  if (!elReflCtrl) return;
  const showPanel = _experiment === 'reflection';
  elReflCtrl.hidden = !showPanel;
  if (!showPanel) return;
  const isDouble = _sourceType === 'double';
  if (elReflDoubleWarning) elReflDoubleWarning.hidden = !isDouble;
  if (elReflAngleSlider) elReflAngleSlider.disabled = isDouble;
  if (elReflPosYSlider) elReflPosYSlider.disabled = isDouble;
}

// ─── 教學模式（Teaching Mode）：五個固定模式取代原本的自由情境概念 ──────────
// 每個模式決定：_experiment、允許哪些波源分頁、水面/光源是否固定、
// 時間模式（連續/脈衝）要不要顯示、以及視角按鈕要顯示哪些。
// 「不用的按鈕直接隱藏，不要 disabled/灰階」是這輪的核心原則。
const MODE_CONFIG = {
  basic: {
    experiment: 'free', sourceTabs: ['point', 'line'], forceSource: null,
    water: 'toggle', light: 'toggle',
    // ⚠️ 臨時測試用（fdtd-153）：暫時把基礎模式的時間模式從
    // 'visible-forced-continuous' 改成 'visible'，讓「連續/脈衝」按鈕
    // 在基礎模式也會出現，方便直接測 Point/Line/Double 的完美線圖脈衝
    // 修正（不用繞去反射/折射分頁）。正式版這裡要改回
    // 'visible-forced-continuous'，把這個按鈕群重新藏起來——基礎模式
    // 原本设计就是固定連續，這不是要正式開放的功能，純粹除錯用，
    // 上線前記得改回去。
    timeMode: 'visible',
    // 這輪沒有要動基礎模式的視角配置（五選一扁平化留到之後一個一個
    // 進行），這裡補上 'projection' 只是為了維持它原本「投影視角一直
    // 都看得到」的現況——'projection' 這個 gating 是這輪為了反射/折射
    // /干涉/繞射新加的，basic 原本沒有被這個開關管過，補上避免不小心
    // 讓基礎模式的投影視角消失。
    views: ['perspective', 'top', 'side', 'projection'],
  },
  reflection: {
    // 反射這輪改成點/線波源都允許（不再強制線波源），跟舊版
    // 「forcesLineSource」的行為不同——這是這輪教學 UI 規格明確要的
    // （見七、反射模式：波源只有點波源/線波源，雙點波源隱藏）。
    experiment: 'reflection', sourceTabs: ['point', 'line'], forceSource: null,
    water: 'blue-fixed', light: 'area-fixed', timeMode: 'visible',
    // 這輪對話：反射模式視角改成扁平化三選一——自由、俯視、教學視角
    // -完美線圖（原本只有俯視一個選項，這裡新增自由；不需要投影
    // 視角、也不需要側視）。'topteach' 是新的扁平化選項，見
    // btn-view-topteach-flat 的說明。
    // 2026-11-08 老師：反射／折射也要有投影視角（入射波改解析平面波後，
    // 投影面上的反射／折射圖樣乾淨了，值得放上去）。
    views: ['perspective', 'top', 'projection', 'topteach'],
  },
  refraction: {
    experiment: 'refraction', sourceTabs: ['line'], forceSource: 'line',
    water: 'blue-fixed', light: 'area-fixed', timeMode: 'visible',
    // 同反射模式的理由：自由、俯視、投影、教學視角-完美線圖。
    views: ['perspective', 'top', 'projection', 'topteach'],
  },
  interference: {
    // 干涉模式：free 情境 + 強制雙點波源（不是獨立的 _experiment 值，
    // 沿用 free，跟 Reflection/Refraction/Diffraction 的物理停用判斷式
    // 一致，見 _applyReflectionState() 等函式的 sourceType!=='double' 檢查
    // ——干涉模式選雙點波源，這些效果本來就會是停用狀態，不用另外處理）。
    experiment: 'free', sourceTabs: ['double'], forceSource: 'double',
    water: 'blue-fixed', light: 'area-fixed',
    // 這輪對話：干涉模式不需要脈衝，強制連續、整組「連續/脈衝」按鈕
    // 隱藏——跟基礎模式原本設計的 'visible-forced-continuous' 是同一個
    // timeMode 值，只是這裡是這輪新決定要用，不是延續舊行為。
    timeMode: 'visible-forced-continuous',
    // 五個扁平化視角：自由、俯視、教學側視(從波源方向看)、投影、
    // 教學視角-完美線圖。雙色（左右波源分別上色）是完美線圖之後才
    // 要做的功能，這輪只先把視角本身扁平化，完美線圖目前還是單色。
    views: ['perspective', 'top', 'sideteach', 'projection', 'topteach'],
  },
  diffraction: {
    experiment: 'slit', sourceTabs: ['line'], forceSource: 'line',
    water: 'blue-fixed', light: 'area-fixed',
    // 這輪對話：繞射模式不需要脈衝，強制連續、整組「連續/脈衝」按鈕
    // 隱藏——跟干涉模式同樣的理由跟做法。
    timeMode: 'visible-forced-continuous',
    // 這輪對話：自由、俯視、投影——不需要教學側視、不需要完美線圖
    // （完美線圖繞射情境本來就已經停用，見 _topTeachAvailable()）。
    views: ['perspective', 'top', 'projection'],
  },
};
let _teachingMode = 'basic';

/** 設定 id 的 slider 值並觸發 input 事件，重用滑桿既有的 change handler
 *  （更新標籤文字、寫回 _sourceParams/_reflectionAngle 等狀態、套用物理、
 *  reset），不用另外重寫一份套用邏輯。 */
function _setSliderValue(id, value) {
  const el = document.getElementById(id);
  if (!el) return;
  el.value = String(value);
  el.dispatchEvent(new Event('input'));
}

/** 把目前 _sourceParams[_sourceType] 的頻率/波速透過滑桿事件重新套用一次。 */
function _applyActiveSourceFreqSpeed() {
  const p = _sourceParams[_sourceType];
  if (!p) return;
  _setSliderValue('c-f', p.frequency);
  _setSliderValue('c-v', p.waveSpeed);
}

/**
 * 套用每個模式的 Teaching Preset（目前先用規格文件給的預設值，之後
 * 逐步調整）。只在「切進」這個模式時套用一次，不是每一幀都覆蓋。
 */
function _applyModePresets(mode) {
  if (mode === 'reflection') {
    _sourceParams.point.frequency = 1.5; _sourceParams.point.waveSpeed = 0.075;
    _sourceParams.line.frequency  = 2.5; _sourceParams.line.waveSpeed  = 0.060;
    _applyActiveSourceFreqSpeed();
    _setSliderValue('c-refl-angle', 30);
    _setSliderValue('c-refl-posy', 0);
    _setSliderValue('c-pulse-count', 3);
    document.querySelector('.source-mode-btn[data-mode="pulse"]')?.click();
  } else if (mode === 'refraction') {
    _sourceParams.line.frequency = 2.5; _sourceParams.line.waveSpeed = 0.060;
    _applyActiveSourceFreqSpeed();
    _setSliderValue('c-refr-angle', 30);
    _setSliderValue('c-refr-posy', 0);
    _setSliderValue('c-pulse-count', 3);
    document.querySelector('.source-mode-btn[data-mode="pulse"]')?.click();
  } else if (mode === 'diffraction') {
    _sourceParams.line.frequency = 2.5; _sourceParams.line.waveSpeed = 0.060;
    _applyActiveSourceFreqSpeed();
    document.querySelector('.source-mode-btn[data-mode="continuous"]')?.click();
  } else if (mode === 'basic') {
    document.querySelector('.source-mode-btn[data-mode="continuous"]')?.click();
  } else if (mode === 'interference') {
    // 頻率 1.5Hz、波速 0.060m/s（λ=0.04m）、間距 n=16（≈85.7mm，
    // d≈2.14λ）、同相、連續——照這輪給的初始設定畫面調整。
    _sourceParams.double.frequency = 1.5; _sourceParams.double.waveSpeed = 0.060;
    _applyActiveSourceFreqSpeed();
    _setSliderValue('c-sep', 16);
    document.querySelector('.phase-btn[data-phase="sync"]')?.click();
    document.querySelector('.source-mode-btn[data-mode="continuous"]')?.click();
    // 這輪對話定案：任何模式一律 1x 真實比例，干涉模式原本用 3x
    // 讓花紋更清楚可見，現在改成跟其他模式一致。
    setZScale('1');
  }
}

function _updateModeUI() {
  const cfg = MODE_CONFIG[_teachingMode];
  if (!cfg) return;
  const setHidden = (id, hide) => { const el = document.getElementById(id); if (el) el.hidden = hide; };

  document.querySelectorAll('.mode-tab').forEach(b =>
    b.classList.toggle('active', b.dataset.mode === _teachingMode)
  );

  // 波源分頁：只顯示這個模式允許的
  document.querySelectorAll('.source-tab').forEach(b => {
    b.hidden = !cfg.sourceTabs.includes(b.dataset.source);
  });

  // 水面 / 光源：非基礎模式固定，按鈕群整個隱藏
  setHidden('water-mode-group', cfg.water !== 'toggle');
  // Debug（±色，開發時用來核對波峰/波谷顏色方向對不對）不是教學按鈕，
  // 任何模式都不該出現在老師面前，直接隱藏，不受 cfg.water 控制。
  const debugWaterBtn = document.querySelector('.water-btn[data-water="debug_displacement"]');
  if (debugWaterBtn) debugWaterBtn.hidden = true;
  // 這輪對話定案：點光源/面光源切換整個從教師 UI 拿掉，只保留面光源
  // ——不是「基礎模式才顯示」了，是不管哪個模式都不顯示。底下
  // setLightMode()／點光源相關程式碼原封不動留著，只是沒有 UI
  // 入口可以切過去，永遠停在初始化時設的 area。
  setHidden('light-mode-group', true);
  if (cfg.water === 'blue-fixed') setWaterMode('blue');
  // 這輪對話定案：基礎模式預設透明水波（老師仍可用按鈕手動切藍色）。
  // 修正前這裡沒有對應的分支——只有 blue-fixed 模式會強制設色，
  // 'toggle'（基礎模式）完全沒處理，導致「反射/折射(blue-fixed)
  // 切回基礎模式」時，水面顏色是上一個分頁留下的藍色，不是預期的
  // 透明，跟切換分頁應該回到「基礎模式=透明」的預期不符。
  if (cfg.water === 'toggle') setWaterMode('transparent');
  if (cfg.light === 'area-fixed') setLightMode('area');

  // 時間模式（連續/脈衝）：基礎模式強制連續、整組隱藏
  setHidden('source-mode-section', cfg.timeMode === 'visible-forced-continuous');

  // 進階設定裡的線波源長度/位置、反射/折射位置
  setHidden('adv-line-ctrl', _sourceType !== 'line');
  setHidden('adv-refl-pos', _teachingMode !== 'reflection');
  setHidden('adv-refr-pos', _teachingMode !== 'refraction');
  // 折射分頁：入射側不畫分界線的反射分量（2026-11-08 老師：投影上的鋸齒就是它），其他分頁照常
  field.setHideSourceSideScatter(_teachingMode === 'refraction');
  _syncNodalCtrlVisibility();

  // 視角按鈕
  setHidden('btn-view-perspective', !cfg.views.includes('perspective'));
  setHidden('btn-view-top',         !cfg.views.includes('top'));
  setHidden('btn-view-side',        !cfg.views.includes('side'));
  setHidden('btn-view-projection',  !cfg.views.includes('projection'));
  // 這輪對話新增的扁平化視角選項——不需要「先進俯視/側視再點子按鈕」
  // 兩步驟，這兩顆一次點擊直接進入對應狀態，供反射/折射/干涉/繞射用。
  setHidden('btn-view-sideteach-flat', !cfg.views.includes('sideteach'));
  setHidden('btn-view-topteach-flat',  !cfg.views.includes('topteach'));

  // 側視教學視角按鈕的副標題依模式而定（干涉模式＝一維駐波）
  if (typeof _updateTeachViewPanelLabel === 'function') {
    _updateTeachViewPanelLabel(_sideLocked || _lineSideLocked);
  }
}

function setTeachingMode(mode) {
  const cfg = MODE_CONFIG[mode];
  if (!cfg) return;
  _teachingMode = mode;
  _experiment = cfg.experiment;

  // 這輪對話決定：切換教學分頁一律把投影面關閉（不管原本開著還是
  // 關著），投影面按鈕本身在每個分頁都還是看得到、點得動，只是
  // 「切分頁」這個動作會重設它，避免老師換頁後忘記投影面還開著。
  if (typeof waterTank !== 'undefined' && waterTank.projBoard?.setActive) {
    waterTank.projBoard.setActive(false);
    if (typeof _syncProjectionButtonUI === 'function') _syncProjectionButtonUI(false);
  }

  // 這輪對話修正的 bug：舊的兩步驟子按鈕列（側視/俯視底下的
  // side-sub-btns/top-sub-btns）之前只在「按鈕被點擊」或「相機 snap
  // 完成」時才會被隱藏/顯示，「切分頁」這個動作本身完全沒有處理過
  // ——如果從基礎模式（子按鈕列可能正顯示著）切到反射/折射/干涉/
  // 繞射，舊的子按鈕會原封不動留在畫面上，跟新的扁平化按鈕同時
  // 出現，變成看起來「重複」。
  //
  // 光隱藏按鈕還不夠：_sideLocked/_lineSideLocked/_topTeachActive/
  // _topLocked 這幾個底層狀態旗標，本來就只有 enter/exit 函式會
  // 動它們，切分頁完全沒有處理過——如果切分頁前這些狀態是 true
  // （老師停在教學側視/教學視角/俯視鎖定），沒有真的呼叫對應的
  // exit，水面渲染（例如側視鎖定會讓 WaterSurfaceMesh 只畫切面）
  // 會帶著上一頁的殘留狀態進到新分頁，不是單純按鈕顯示的問題。
  // 這裡改成明確呼叫每一個 exit 函式，不管目前是不是真的處於那個
  // 狀態——這些函式本身對「本來就沒 active」的情況都是安全的
  // no-op（見各自實作內的 if 判斷），不用自己先判斷再呼叫。
  if (typeof _exitTeachView === 'function') _exitTeachView();
  if (typeof _exitTopTeachView === 'function') _exitTopTeachView();
  if (typeof _exitTopLock === 'function') _exitTopLock();
  if (typeof _exitProjectionView === 'function') _exitProjectionView();
  if (typeof elSideSubBtns !== 'undefined' && elSideSubBtns) elSideSubBtns.hidden = true;
  if (typeof elTopSubBtns !== 'undefined' && elTopSubBtns) elTopSubBtns.hidden = true;

  if (cfg.forceSource) {
    if (_sourceType !== cfg.forceSource) setSourceType(cfg.forceSource);
  } else if (!cfg.sourceTabs.includes(_sourceType)) {
    setSourceType(cfg.sourceTabs[0]);
  }

  _applyModePresets(mode);
  _updateModeUI();

  _updateReflectionUI();
  _applyReflectionState();
  _updateRefractionUI();
  _applyRefractionState();
  if (typeof _updateSlitUI === 'function') _updateSlitUI();
  if (typeof _applySlitState === 'function') _applySlitState();
  if (typeof _updateTopTeachUI === 'function') _updateTopTeachUI();
  _resetPhysicsAndReplay();
}

document.querySelectorAll('.mode-tab').forEach(btn =>
  btn.addEventListener('click', () => setTeachingMode(btn.dataset.mode))
);

// 干涉模式的側視改共用通用的「側視」按鈕（btn-view-side）——雙點波源
// 選中時，該按鈕本來就是在前/後兩個固定角度之間切換（見下方
// #btn-view-side 的 click handler），跟「頂部/底部」是同一件事，
// 不需要另外做兩顆專用按鈕。


elReflAngleSlider?.addEventListener('input', () => {
  const raw = parseFloat(elReflAngleSlider.value);
  _reflectionAngle = _snapReflectionAngle(raw);
  if (elReflAngleValue) elReflAngleValue.textContent = `${_reflectionAngle.toFixed(0)}°`;
  _applyReflectionState();
  _resetPhysicsAndReplay();
});
// 初始化顯示文字
if (elReflAngleValue) elReflAngleValue.textContent = `${_reflectionAngle.toFixed(0)}°`;

// ─── ② EXPERIMENT：Refraction (Wave Speed Zone) ─────────────────────────────
// 幾何完全比照 Plane Reflection（角度 + Y 位置，跟 Expanded Domain 邊界
// 求交）。修正版：這不是一條有限寬度的帶狀區域，是一條無限長分界線，
// 把整個模擬網格分成兩個半平面，一側 waveSpeed，另一側
// waveSpeed*speedRatio——對應「一整片墊高透明板」的教具，不是窄帶。
//
// Render 分兩層：
//   1. 一大片透明板，用 THREE.Plane clipping 裁出「分界線的其中一側」
//      （clip plane 的法向量/錨點直接讀 field.refractionZoneNormal/
//      refractionZoneAnchor，物理跟 render 用同一組數字，不是另外算）。
//   2. 一條黃色輔助線，標示分界線本身，純粹視覺、不參與物理，可以
//      單獨開關，只畫在可視水槽範圍內（讀 field.refractionZoneEndpoints，
//      跟可視水槽邊界求交過的版本）。
let _refractionAngle = 0;
let _refractionAnchorY = 0;
let _refractionSpeedRatio = 0.6;
let _refractionGuideLineVisible = true; // 預設顯示
// 2026-11-08 老師：折射「漸淺（海岸坡）」——分界線到岸線之間水深線性變淺、波速 c ∝ √h 遞減到
// 「波速倍率」那個最淺值，岸線後面是吸波的海灘（見 FDTDWaveField.setRefractionZone 的 profile 說明）
let _refractionProfile = 'step';   // 'step' | 'beach'
let _refractionRampWidth = 0.16;   // 坡寬（公尺）
document.querySelectorAll('.refr-profile-btn').forEach(b => b.addEventListener('click', () => {
  _refractionProfile = b.dataset.profile === 'beach' ? 'beach' : 'step';
  document.querySelectorAll('.refr-profile-btn').forEach(x => x.classList.toggle('active', x.dataset.profile === _refractionProfile));
  const ramp = document.getElementById('refr-ramp-ctrl'); if (ramp) ramp.hidden = _refractionProfile !== 'beach';
  // 老師 2026-11-08：這個實驗是「設計好的」，按下漸淺就是一組調好的參數，上課直接呈現、不用再調：
  // 分界線 45°、位置 −0.02、最淺波速比 0.4、坡寬 0.16 m、頻率 1.5 Hz（波長夠長轉向才明顯）、連續波。
  // 切回階梯：倍率回 0.6、角度回 30°（其他不動）。
  if (_refractionProfile === 'beach') {
    _setSliderValue('c-refr-angle', 45); _setSliderValue('c-refr-posy', -0.02); _setSliderValue('c-refr-ratio', 0.4);
    _setSliderValue('c-refr-ramp', 0.16); _setSliderValue('c-f', 1.5);
    document.querySelector('.source-mode-btn[data-mode="continuous"]')?.click();
  } else { _setSliderValue('c-refr-ratio', 0.6); _setSliderValue('c-refr-angle', 30); }
  _applyRefractionState(); _resetPhysicsAndReplay();
}));
document.getElementById('c-refr-ramp')?.addEventListener('input', e => {
  _refractionRampWidth = parseFloat(e.target.value);
  const v = document.getElementById('v-refr-ramp'); if (v) v.textContent = `${_refractionRampWidth.toFixed(2)} m`;
  _applyRefractionState(); _resetPhysicsAndReplay();
});

// 透明波速區板：覆蓋整片可視水槽的大四邊形，靠 clipping plane 裁出
// 「分界線哪一側」，不是照角度/端點另外算多邊形頂點——這樣不管角度
// 怎麼調，永遠是同一片幾何，只是裁切平面跟著轉，維持最簡單穩定。
const REFRACTION_ZONE_Y = -0.001; // 板子略低於水面，暗示「水底地形」的視覺聯想
const refractionZoneGeo = new THREE.PlaneGeometry(DOMAIN_SIZE * 1.05, DOMAIN_SIZE * 1.05);
const refractionZoneMat = new THREE.MeshBasicMaterial({
  color: 0xbfd8e8,       // 淡灰藍
  transparent: true,
  opacity: 0.22,         // 夠淡，水紋清楚透出來
  side: THREE.DoubleSide,
  depthWrite: false,     // 避免跟水面互相搶深度排序，導致忽隱忽現
});
const refractionZone = new THREE.Mesh(refractionZoneGeo, refractionZoneMat);
refractionZone.rotation.x = -Math.PI / 2; // 躺平，跟水面同一個水平面
refractionZone.position.set(0, REFRACTION_ZONE_Y, 0);
refractionZone.visible = false;
sceneMgr.scene.add(refractionZone);

const refractionClipPlane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
refractionZoneMat.clippingPlanes = [refractionClipPlane];

// 黃色→改成紅色分界線，純視覺，不參與 FDTD physics，只在可視水槽範圍內畫
// （field.refractionZoneEndpoints 已經是跟可視水槽邊界求交過的版本）。
//
// 這裡不用 THREE.Line：Three.js 的 LineBasicMaterial.linewidth 在多數
// 瀏覽器根本不會生效（跟反射板那輪踩過的坑一樣），要「真的變粗」只能
// 用有實際厚度的幾何，所以改成跟反射板同樣手法的薄長方體
// （BoxGeometry），厚度可以直接控制，不是靠瀏覽器不可靠的線寬支援。
const REFRACTION_GUIDE_HEIGHT = 0.012;    // 露出水面的視覺高度
const REFRACTION_GUIDE_THICKNESS = 0.003; // 依回饋從 0.006 調回 0.003
const refractionGuideLineGeo = new THREE.BoxGeometry(1, REFRACTION_GUIDE_HEIGHT, REFRACTION_GUIDE_THICKNESS);
const refractionGuideLineMat = new THREE.MeshBasicMaterial({
  color: 0xdd3333, // 紅色
  transparent: true,
  opacity: 0.9,
});
const refractionGuideLine = new THREE.Mesh(refractionGuideLineGeo, refractionGuideLineMat);
refractionGuideLine.visible = false;
sceneMgr.scene.add(refractionGuideLine);
// 漸淺模式的「岸線」（坡的盡頭、海灘開始）：沙色細板，跟分界線同一套畫法
const refractionShoreLine = new THREE.Mesh(
  new THREE.BoxGeometry(1, REFRACTION_GUIDE_HEIGHT, REFRACTION_GUIDE_THICKNESS),
  new THREE.MeshBasicMaterial({ color: 0xd9b36a, transparent: true, opacity: 0.9 })
);
refractionShoreLine.visible = false;
sceneMgr.scene.add(refractionShoreLine);
function _placeBoardLine(mesh, ep) {
  const x1 = ep.p1.x, z1 = ep.p1.y, x2 = ep.p2.x, z2 = ep.p2.y;
  mesh.scale.set(Math.hypot(x2 - x1, z2 - z1), 1, 1);
  mesh.position.set((x1 + x2) / 2, REFRACTION_GUIDE_HEIGHT / 2, (z1 + z2) / 2);
  mesh.rotation.set(0, -Math.atan2(z2 - z1, x2 - x1), 0);
  mesh.visible = true;
}

function _updateRefractionZoneVisual() {
  const n = field.refractionZoneNormal;
  const a = field.refractionZoneAnchor;
  const ep = field.refractionZoneEndpoints;

  if (!n || !a) {
    refractionZone.visible = false;
    refractionGuideLine.visible = false;
    refractionShoreLine.visible = false;   // 離開折射分頁時岸線也要收掉
    return;
  }

  // WaveField (x,y) → Three.js (x,z)，跟專案其他地方一致、沒有翻轉。
  // clip plane 跟 physics 的 signedDistance 用同一個法向量／錨點，
  // dot(point,normal)+constant >= 0 的一側會被保留，跟 physics 判斷
  // signedDistance>=0 套用 waveSpeed*speedRatio 的那一側完全對應。
  refractionClipPlane.normal.set(n.x, 0, n.y);
  refractionClipPlane.constant = -(n.x * a.x + n.y * a.y);
  refractionZone.visible = true;

  // 投影視角時分界線／岸線不畫（跟進入投影視角時隱藏的規則一致）。_inProjectionView 是後面才宣告的 let，
  // 初始化時滑桿 bind 會先呼叫到這裡，所以用 try 擋 TDZ。
  let inProj = false; try { inProj = _inProjectionView; } catch (e) { inProj = false; }
  const linesOk = _refractionGuideLineVisible && !inProj;
  if (ep && linesOk) {
    const x1 = ep.p1.x, z1 = ep.p1.y;
    const x2 = ep.p2.x, z2 = ep.p2.y;
    const length = Math.hypot(x2 - x1, z2 - z1);
    const midX = (x1 + x2) / 2;
    const midZ = (z1 + z2) / 2;
    const angle = Math.atan2(z2 - z1, x2 - x1); // 純渲染用，照物理端點算出來的方向擺放

    refractionGuideLine.scale.set(length, 1, 1);
    refractionGuideLine.position.set(midX, REFRACTION_GUIDE_HEIGHT / 2, midZ);
    refractionGuideLine.rotation.set(0, -angle, 0);
    refractionGuideLine.visible = true;
  } else {
    refractionGuideLine.visible = false;
  }
  // 岸線（只有漸淺模式有）：跟分界線一起顯示／隱藏
  const shore = field.refractionShoreEndpoints;
  if (shore && linesOk) _placeBoardLine(refractionShoreLine, shore);
  else refractionShoreLine.visible = false;
}

function _applyRefractionState() {
  const active = _experiment === 'refraction' && _sourceType !== 'double';
  // 漸淺用守恆的 flux form（∇·(c²∇u)，淺水波的正確形式）：波進淺水會自然「淺化放大」
  // （能量通量守恆，振幅 ∝ h^(-1/4)），岸邊波看起來更明顯；階梯模式維持原本的 solver。
  // Node 實測：legacy 岸邊振幅 2.1→1.3 mm 一路變小，fluxHarmonic 2.0→2.5 mm 變大，跟真水波一致。
  field.setRefractionSolverMode(active && _refractionProfile === 'beach' ? 'fluxHarmonic' : REFRACTION_SOLVER_MODE);
  field.setRefractionZone({
    enabled: active, angleDeg: _refractionAngle, anchorY: _refractionAnchorY,
    speedRatio: _refractionSpeedRatio,
    profile: _refractionProfile, rampWidth: _refractionRampWidth,
  });
  _updateRefractionZoneVisual();
  // 角度/位置/波速倍率變了，線波源的安全延伸範圍要跟著重算，理由同
  // _applyReflectionState()。
  _applyLineXRangeIfActive();
}

const elRefrCtrl = document.getElementById('refraction-ctrl');
const elRefrAngleSlider = document.getElementById('c-refr-angle');
const elRefrAngleValue = document.getElementById('v-refr-angle');
const elRefrPosYSlider = document.getElementById('c-refr-posy');
const elRefrPosYValue = document.getElementById('v-refr-posy');
const elRefrRatioSlider = document.getElementById('c-refr-ratio');
const elRefrRatioValue = document.getElementById('v-refr-ratio');
const elRefrGuideToggle = document.getElementById('btn-refr-guideline-toggle');
const elRefrDoubleWarning = document.getElementById('refr-double-warning');

function _formatRefrPosLabel(y) {
  if (Math.abs(y) < 0.01) return '0.00 m（正中央）';
  return `${y > 0 ? '+' : ''}${y.toFixed(2)} m`;
}

function _formatRefrRatioLabel(r) {
  if (Math.abs(r - 1) < 0.02) return `${r.toFixed(2)}（無變化）`;
  return r < 1 ? `${r.toFixed(2)}（淺水區）` : `${r.toFixed(2)}（深水區）`;
}

function _updateRefrGuideToggleLabel() {
  if (!elRefrGuideToggle) return;
  elRefrGuideToggle.textContent = `分界線：${_refractionGuideLineVisible ? '顯示中' : '已隱藏'}`;
  elRefrGuideToggle.classList.toggle('active', _refractionGuideLineVisible);
}

function _updateRefractionUI() {
  if (!elRefrCtrl) return;
  const showPanel = _experiment === 'refraction';
  elRefrCtrl.hidden = !showPanel;
  if (!showPanel) return;
  const isDouble = _sourceType === 'double';
  if (elRefrDoubleWarning) elRefrDoubleWarning.hidden = !isDouble;
  for (const el of [elRefrAngleSlider, elRefrPosYSlider, elRefrRatioSlider]) {
    if (el) el.disabled = isDouble;
  }
}

elRefrAngleSlider?.addEventListener('input', () => {
  _refractionAngle = parseFloat(elRefrAngleSlider.value);
  if (elRefrAngleValue) elRefrAngleValue.textContent = `${_refractionAngle.toFixed(0)}°`;
  _applyRefractionState();
  _resetPhysicsAndReplay();
});
if (elRefrAngleValue) elRefrAngleValue.textContent = `${_refractionAngle.toFixed(0)}°`;

elRefrPosYSlider?.addEventListener('input', () => {
  _refractionAnchorY = parseFloat(elRefrPosYSlider.value);
  if (elRefrPosYValue) elRefrPosYValue.textContent = _formatRefrPosLabel(_refractionAnchorY);
  _applyRefractionState();
  _resetPhysicsAndReplay();
});
if (elRefrPosYValue) elRefrPosYValue.textContent = _formatRefrPosLabel(_refractionAnchorY);

elRefrRatioSlider?.addEventListener('input', () => {
  _refractionSpeedRatio = parseFloat(elRefrRatioSlider.value);
  if (elRefrRatioValue) elRefrRatioValue.textContent = _formatRefrRatioLabel(_refractionSpeedRatio);
  _applyRefractionState();
  _resetPhysicsAndReplay();
});
if (elRefrRatioValue) elRefrRatioValue.textContent = _formatRefrRatioLabel(_refractionSpeedRatio);

elRefrGuideToggle?.addEventListener('click', () => {
  _refractionGuideLineVisible = !_refractionGuideLineVisible;
  _updateRefrGuideToggleLabel();
  _updateRefractionZoneVisual();
});
_updateRefrGuideToggleLabel();

elReflPosYSlider?.addEventListener('input', () => {
  _reflectionAnchorY = parseFloat(elReflPosYSlider.value);
  if (elReflPosYValue) elReflPosYValue.textContent = _formatReflPosLabel(_reflectionAnchorY);
  _applyReflectionState();
  _resetPhysicsAndReplay();
});
if (elReflPosYValue) elReflPosYValue.textContent = _formatReflPosLabel(_reflectionAnchorY);

// ─── ② EXPERIMENT：Diffraction (Obstacle / Single Slit) ─────────────────────
// 目前設計：5 格漸變阻尼（面向波源，強度由弱到強）+ 1 格硬牆（背對波源）。
//   1. 擋板本體是阻尼＋硬牆的組合，不是單純硬牆——波源那一面感受到的
//      介質變化夠平滑，前方反射壓在無擋板基準以下。
//   2/3. 不再有厚度控制，厚度是核心內部固定（見
//      FDTDWaveField.DIFFRACTION_BARRIER_SIGMA_PROFILE 的長度+1），
//      教師不用管，render 端一律呼叫 field.getDiffractionBarrierThickness()
//      拿實際厚度，不要自己猜或讀已經不存在的靜態常數。
//   4. Obstacle 模式是「有限寬度的一塊障礙物」（Obstacle Width），
//      不是「整條擋板挖掉狹縫」的另一面；沒被障礙物覆蓋的地方完全開放。
//   5. 不支援角度，固定水平（沿 X 方向）。
//   6. 不支援 Y 位置調整——固定在水槽正中央（y=0），老師只能調寬度。
//      這是刻意的簡化，繞射教學只需要一種標準情境，不需要老師另外
//      決定擋板放哪裡。
const DIFFRACTION_ANCHOR_Y = -DOMAIN_SIZE / 4; // 從正中央移到 1/4 處，更接近波源（這輪調整），不提供 UI 調整
let _slitMode       = 'slit'; // 'obstacle' | 'slit'
let _slitWidth      = 0.04;
let _obstacleWidth  = 0.06;

const SLIT_BARRIER_HEIGHT = 0.02; // 露出水面的視覺高度
const SLIT_BARRIER_THICKNESS = field.getDiffractionBarrierThickness(); // 跟物理厚度一致，不是另外估的裝飾數字
const slitBarrierMat = new THREE.MeshPhongMaterial({
  color: 0x262b30,        // 深灰，比反射板更不透光、更像「擋波板」
  shininess: 15,
  transparent: true,
  opacity: 0.92,
});
const slitBarrierA = new THREE.Mesh(new THREE.BoxGeometry(1, SLIT_BARRIER_HEIGHT, 1), slitBarrierMat);
const slitBarrierB = new THREE.Mesh(new THREE.BoxGeometry(1, SLIT_BARRIER_HEIGHT, 1), slitBarrierMat);
slitBarrierA.visible = false;
slitBarrierB.visible = false;
sceneMgr.scene.add(slitBarrierA);
sceneMgr.scene.add(slitBarrierB);

/** 把一段擋板（從 pA 到 pB，WaveField (x,y) 座標）擺到畫面上。長度<=0 就隱藏。 */
function _positionSlitSegment(mesh, pA, pB) {
  const length = Math.hypot(pB.x - pA.x, pB.y - pA.y);
  if (length < 1e-4) { mesh.visible = false; return; }
  const midX = (pA.x + pB.x) / 2;
  const midZ = (pA.y + pB.y) / 2;
  const angle = Math.atan2(pB.y - pA.y, pB.x - pA.x);
  mesh.scale.set(length, 1, SLIT_BARRIER_THICKNESS);
  mesh.position.set(midX, SLIT_BARRIER_HEIGHT / 2, midZ);
  mesh.rotation.set(0, -angle, 0);
  mesh.visible = true;
}

function _updateSlitVisual() {
  const ep = field.diffractionSlitEndpoints;
  if (!ep) {
    slitBarrierA.visible = false;
    slitBarrierB.visible = false;
    return;
  }

  const anchor = { x: 0, y: DIFFRACTION_ANCHOR_Y };

  if (_slitMode === 'obstacle') {
    // 障礙物模式：只畫「障礙物本體」那一小段（跟 physics 的
    // obstacleWidth 用同一個數字），不是整條端點到端點的擋板——沒被
    // 障礙物覆蓋的地方本來就是開放的，不該有東西擋在那裡。
    const half = _obstacleWidth / 2;
    const leftEnd  = { x: anchor.x - half, y: anchor.y };
    const rightEnd = { x: anchor.x + half, y: anchor.y };
    _positionSlitSegment(slitBarrierA, leftEnd, rightEnd);
    slitBarrierB.visible = false;
    return;
  }

  // Single Slit：擋板從可視端點延伸到開口邊緣，中間留空——跟 physics
  // 的 _rasterizeDiffractionBarrier() 用同一個 slitWidth 算出來的同一
  // 段落，不是另外估算。
  const half = _slitWidth / 2;
  const leftEdge  = { x: anchor.x - half, y: anchor.y };
  const rightEdge = { x: anchor.x + half, y: anchor.y };

  _positionSlitSegment(slitBarrierA, ep.p1, leftEdge);
  _positionSlitSegment(slitBarrierB, rightEdge, ep.p2);
}

function _applySlitState() {
  const active = _experiment === 'slit' && _sourceType !== 'double';
  field.setDiffractionSlit({
    enabled: active, mode: _slitMode, anchorY: DIFFRACTION_ANCHOR_Y,
    slitWidth: _slitWidth, obstacleWidth: _obstacleWidth,
  });
  _updateSlitVisual();
}

const elSlitCtrl = document.getElementById('slit-ctrl');
const elSlitWidthLabel = document.getElementById('lbl-slit-width');
const elSlitWidthSlider = document.getElementById('c-slit-width');
const elSlitWidthValue = document.getElementById('v-slit-width');
const elSlitDoubleWarning = document.getElementById('slit-double-warning');

/** 目前模式對應的「寬度」數值——狹縫模式讀 _slitWidth，障礙物模式讀 _obstacleWidth。 */
function _currentSlitWidthValue() {
  return _slitMode === 'slit' ? _slitWidth : _obstacleWidth;
}

function _updateSlitWidthLabel() {
  if (elSlitWidthLabel) elSlitWidthLabel.textContent = _slitMode === 'slit' ? '狹縫寬度' : '障礙物寬度';
  if (elSlitWidthSlider) elSlitWidthSlider.value = String(_currentSlitWidthValue());
  if (elSlitWidthValue) elSlitWidthValue.textContent = `${_currentSlitWidthValue().toFixed(3)} m`;
}

function _updateSlitUI() {
  if (!elSlitCtrl) return;
  const showPanel = _experiment === 'slit';
  elSlitCtrl.hidden = !showPanel;
  if (!showPanel) return;
  const isDouble = _sourceType === 'double';
  if (elSlitDoubleWarning) elSlitDoubleWarning.hidden = !isDouble;
  if (elSlitWidthSlider) elSlitWidthSlider.disabled = isDouble;
  _updateSlitWidthLabel();
}

document.querySelectorAll('.slit-mode-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    _slitMode = btn.dataset.mode;
    document.querySelectorAll('.slit-mode-btn').forEach(b => b.classList.toggle('active', b === btn));
    _updateSlitWidthLabel();
    _applySlitState();
    _resetPhysicsAndReplay();
  });
});

elSlitWidthSlider?.addEventListener('input', () => {
  const v = parseFloat(elSlitWidthSlider.value);
  if (_slitMode === 'slit') _slitWidth = v; else _obstacleWidth = v;
  if (elSlitWidthValue) elSlitWidthValue.textContent = `${v.toFixed(3)} m`;
  _applySlitState();
  _resetPhysicsAndReplay();
});
_updateSlitWidthLabel();

// ─── ③ VIEW 管理 ─────────────────────────────────────────────────────────────
let _sideLocked     = false;
let _lineSideLocked = false;
let _topLocked      = false;
let _sideAzimuth    = 0;

const elSideSubBtns = document.getElementById('side-sub-btns');
const elTopSubBtns  = document.getElementById('top-sub-btns');
// 舊的浮動按鈕不再使用
const elTeachBtn = document.getElementById('teach-view-btn');
const elTopBtn   = document.getElementById('top-view-btn');
if (elTeachBtn) elTeachBtn.hidden = true;
if (elTopBtn)   elTopBtn.hidden   = true;

function getSourceJ() {
  const H = DOMAIN_SIZE;
  return Math.max(0, Math.min(GRID_SIZE - 1,
    Math.round((pointSource.y + H / 2) / (H / (GRID_SIZE - 1)))
  ));
}

/**
 * 繞射教學視角專用：裙邊切面位置固定在「可視水槽底部，與正中央
 * 擋板之間的中點」——擋板現在固定在 y=0（見這輪 UI 簡化：Y 位置
 * 不再開放調整），所以切面就是 y = (+H/2 + 0)/2 = H/4，等同「離波源
 * 3/4 水槽長度的地方」（波源在 -H/2 附近，H/4 距離波源的長度是
 * H/4-(-H/2) = 3H/4，剛好是水槽全長 H 的 3/4）。
 */
function getDiffractionCutJ() {
  const H = DOMAIN_SIZE;
  const y = H / 4;
  return Math.max(0, Math.min(GRID_SIZE - 1,
    Math.round((y + H / 2) / (H / (GRID_SIZE - 1)))
  ));
}

// ── Teaching View 進入/離開 ───────────────────────────────────────────
let _lineSurfaceVisible = true; // 線波源教學模式下，水面本體目前是否顯示

/**
 * 側視教學視角按鈕的副標題依模式而定：干涉模式看的是雙波源疊加出來的
 * 一維駐波，跟點/線波源側視教學（單純切面顯示波形）教學重點不一樣，
 * 副標題分開講清楚一點；其他模式維持原本的通用說法。
 */
function _teachViewPanelSubtitle() {
  return _teachingMode === 'interference' ? '一維駐波' : '切面顯示';
}

function _updateTeachViewPanelLabel(active) {
  const mark = active ? ' ✓' : '';
  const subtitle = _teachViewPanelSubtitle();
  // 這輪對話：同時更新舊的子按鈕（基礎模式還在用）跟新的扁平化按鈕
  // （反射/折射/干涉/繞射用）——兩個按鈕不會同時存在於畫面上（依
  // MODE_CONFIG.views 決定顯示哪一個），但共用同一份狀態，這裡兩個
  //都更新，存在的那個自然就會生效，不存在的 querySelector 拿到
  // null，下面的 if 直接跳過。
  const panelBtn = document.getElementById('btn-teach-view-panel');
  if (panelBtn) {
    panelBtn.innerHTML = `◈ 教學視角${mark}<br><span style="font-size:0.82em;font-weight:400">${subtitle}</span>`;
    panelBtn.classList.toggle('active', active);
  }
  const flatBtn = document.getElementById('btn-view-sideteach-flat');
  if (flatBtn) {
    flatBtn.innerHTML = `◈ 教學側視${mark}<br><span style="font-size:0.82em;font-weight:400">從波源方向看</span>`;
    flatBtn.classList.toggle('active', active);
  }
}

function _enterTeachView() {
  if (_experiment === 'slit') {
    // 繞射教學視角：從可視水槽底部（擋板後方、扇形已展開的區域）
    // 朝波源方向側視，裙邊切在接近底部的位置——重用點波源那一套
    // 「單一裙邊」機制（enterSideLock），只是切面位置固定在底部，
    // 不是波源本身的 Y 位置。
    _sideLocked = true;
    waterMesh.enterSideLock(getDiffractionCutJ());
    // 自動把相機轉到側視、面向波源方向，不需要老師另外按側視鍵。
    // 只有目前角度還不是「繞射視角合法的兩個角度之一」（0 或 π）時才
    // 給預設值——這樣「翻轉」鍵按下去、離開再重新進入教學視角時，
    // 剛翻轉好的角度不會被這裡蓋回預設值。azimuth=0 是「哪一側看
    // 過去」的猜測值，如果方向反過來，「翻轉」鍵可以直接切到對面，
    // 不影響裙邊本身的正確性。
    if (_sideAzimuth !== 0 && _sideAzimuth !== Math.PI) {
      _sideAzimuth = 0;
    }
    sceneMgr.snapTo('side', Math.PI / 2, _sideAzimuth);
  } else if (_sourceType === 'point' || _sourceType === 'double') {
    _sideLocked = true;
    waterMesh.enterSideLock(getSourceJ());
  } else {
    _lineSideLocked = true;
    waterMesh.enterLineSideLock();
    _lineSurfaceVisible = true; // 每次進入都重設為顯示，不記上次的隱藏狀態
    waterMesh.setLineSurfaceVisible(true);
    _updateLineSurfaceToggleBtn();
  }
  // 光源模型（點光源球／面光源板）只在基礎模式顯示——基礎模式才有
  // 點/面光源可以切換比較，其他固有教學模式光源固定，秀出這個模型
  // 沒有教學意義，只會分散注意力。
  waterTank.lightBar.setVisible(_teachingMode === 'basic');
  _updateTeachViewPanelLabel(true);

  const surfBtn = document.getElementById('btn-line-surface-toggle');
  if (surfBtn) surfBtn.hidden = (_sourceType !== 'line' || _experiment === 'slit');
}

function _exitTeachView() {
  if (_sideLocked)     { _sideLocked = false;    waterMesh.exitSideLock(); }
  if (_lineSideLocked) { _lineSideLocked = false; waterMesh.exitLineSideLock(); }
  waterTank.lightBar.setVisible(false);
  _updateTeachViewPanelLabel(false);

  const surfBtn = document.getElementById('btn-line-surface-toggle');
  if (surfBtn) surfBtn.hidden = true;
}

// ── 俯視教學視角（Top Teaching View）進入/離開 ─────────────────────────
// 支援 Point / Line / Double / Reflection / Refraction。Diffraction
// 這輪決定取消（近場包絡線+遠場強度調變的組合在畫面上不夠乾淨，多輪
// 調整後老師決定先不要），_topTeachAvailable() 在 Diffraction 情境下
// 回傳 false，直接停用按鈕。TopTeachingOverlay.js 裡繞射相關的程式碼
// 保留（不刪），只是這裡不會呼叫到，之後如果要重新開放，只要把這裡的
// 條件拿掉即可，不用重寫繪製邏輯。
function _topTeachAvailable() {
  return _experiment !== 'slit';
}

/**
 * 目前應該畫哪一種理想線圖情境，跟「哪個 exp-tab 被選中」不完全一樣：
 * Double Source 選中時，Reflection/Refraction 的物理效果本來就會被
 * 停用（見 _applyReflectionState() 等函式的 active 判斷式），這裡的
 * 線圖情境也要照實際物理狀態走，不能照 exp-tab 的表面選取狀態，不然
 * 會畫出「看起來有反射板，但物理其實沒有」的誤導畫面。
 *
 * Refraction 這輪只支援線波源（見 TopTeachingOverlay.js 說明），點波源
 * 選中時退化成忽略波速區，直接顯示原本的點波源理想波前，不會顯示
 * 錯誤的折射線。
 *
 * Diffraction 情境不會呼叫到這裡（_topTeachAvailable() 已經擋掉按鈕），
 * 這裡刻意不寫 'slit' 的分支，讓它自然落到最後一行的 fallback。
 */
function _topTeachSceneMode() {
  if (_sourceType === 'double') return 'double';
  if (_experiment === 'reflection') return 'reflection';
  if (_experiment === 'refraction') return _sourceType === 'line' ? 'refraction' : _sourceType;
  return _sourceType; // 'point' | 'line'
}

function _updateTopTeachUI() {
  const btn = document.getElementById('btn-top-teach-view');
  const flatBtn = document.getElementById('btn-view-topteach-flat');
  const available = _topTeachAvailable();
  if (btn) btn.disabled = !available;
  if (flatBtn) flatBtn.disabled = !available;
  if (!available && _topTeachActive) _exitTopTeachView();

  // 折射反射分量按鈕：只在目前實際情境是折射時才顯示（跟
  // _topTeachSceneMode() 一致，不是單看 exp-tab 表面選取狀態）。
  const refrBtn = document.getElementById('btn-top-teach-refr-reflection');
  if (refrBtn) refrBtn.hidden = (_topTeachSceneMode() !== 'refraction');

  // 這輪對話新增：波谷虛線按鈕只在干涉情境（double）才顯示——同一個
  // 判斷式邏輯，跟折射反射分量按鈕一致。
  const troughBtn = document.getElementById('btn-top-teach-trough');
  if (troughBtn) troughBtn.hidden = (_topTeachSceneMode() !== 'double');
}

function _enterTopTeachView() {
  if (!topTeachOverlay || !_topTeachAvailable()) return;
  _topTeachActive = true;
  // 擺正：azimuth 歸零，跟按「俯視」第二次的擺正邏輯一致。
  sceneMgr.snapTo('top', 0.001, 0);
  topTeachOverlay.setRotation(0);
  topTeachOverlay.show();

  // 這輪對話：同時更新舊子按鈕（基礎模式）跟新扁平化按鈕（反射/折射/
  // 干涉），道理跟 _updateTeachViewPanelLabel() 一樣，兩者不會同時
  // 出現在畫面上，各自存在才更新，不存在就跳過。
  const subBtn = document.getElementById('btn-top-teach-view');
  if (subBtn) { subBtn.innerHTML = '📐 教學視角 ✓<br><span style="font-size:0.82em;font-weight:400">完美線圖</span>'; subBtn.classList.add('active'); }
  const flatBtn = document.getElementById('btn-view-topteach-flat');
  if (flatBtn) { flatBtn.innerHTML = '📐 教學視角 ✓<br><span style="font-size:0.82em;font-weight:400">完美線圖</span>'; flatBtn.classList.add('active'); }
  const floatBar = document.getElementById('top-teach-floating-controls');
  if (floatBar) floatBar.hidden = false;
  _updateTopTeachUI();
}

function _exitTopTeachView() {
  if (!topTeachOverlay) return;
  _topTeachActive = false;
  topTeachOverlay.hide();

  const subBtn = document.getElementById('btn-top-teach-view');
  if (subBtn) { subBtn.innerHTML = '📐 教學視角<br><span style="font-size:0.82em;font-weight:400">完美線圖</span>'; subBtn.classList.remove('active'); }
  const flatBtn = document.getElementById('btn-view-topteach-flat');
  if (flatBtn) { flatBtn.innerHTML = '📐 教學視角<br><span style="font-size:0.82em;font-weight:400">完美線圖</span>'; flatBtn.classList.remove('active'); }
  const floatBar = document.getElementById('top-teach-floating-controls');
  if (floatBar) floatBar.hidden = true;
}

document.getElementById('btn-top-teach-view')?.addEventListener('click', () => {
  if (_topTeachActive) _exitTopTeachView();
  else _enterTopTeachView();
});
document.getElementById('btn-top-teach-rotate-left')?.addEventListener('click', () => {
  topTeachOverlay?.rotateLeft();
});
document.getElementById('btn-top-teach-rotate-right')?.addEventListener('click', () => {
  topTeachOverlay?.rotateRight();
});
// 反色：黑底白線 ↔ 白底黑線。純視覺偏好，跨情境／跨進出教學視角持續
// 保留（不像旋轉角度那樣每次進入都重設回 0），因為這是老師對這台
// 電子白板/投影環境的固定偏好，不是跟某一次觀察相關的暫時狀態。
document.getElementById('btn-top-teach-invert')?.addEventListener('click', () => {
  topTeachOverlay?.toggleColorScheme();
  const label = document.getElementById('v-top-teach-color');
  if (label && topTeachOverlay) {
    label.textContent = topTeachOverlay.colorScheme === 'light' ? '白底黑線' : '黑底白線';
  }
});
// 雙色標示：入射（主色）跟反射／折射／繞射次波源（橘色）分開上色，
// 目前套用在 Reflection / Refraction / Diffraction 三種情境，Point/
// Line/Double 只有單一波前族，開這個開關沒有視覺差異（但不會報錯，
// 單純沒有第二個顏色可畫）。同樣是跨情境持續保留的偏好，不隨進出
// 教學視角重設。
document.getElementById('btn-top-teach-dualcolor')?.addEventListener('click', () => {
  topTeachOverlay?.toggleDualColorMode();
  const btn = document.getElementById('btn-top-teach-dualcolor');
  const label = document.getElementById('v-top-teach-dualcolor');
  if (topTeachOverlay) {
    const on = topTeachOverlay.dualColorMode;
    if (label) label.textContent = on ? '開啟' : '關閉';
    if (btn) btn.classList.toggle('active', on);
  }
});
// 這輪對話新增：干涉情境波谷虛線顯示/隱藏，只在干涉情境才會出現
// （見 _updateTopTeachUI() 對 _topTeachSceneMode()==='double' 的判斷），
// 跟套色標示同樣的按鈕/狀態更新模式。
document.getElementById('btn-top-teach-trough')?.addEventListener('click', () => {
  topTeachOverlay?.toggleShowTrough();
  const btn = document.getElementById('btn-top-teach-trough');
  const label = document.getElementById('v-top-teach-trough');
  if (topTeachOverlay) {
    const on = topTeachOverlay.showTrough;
    if (label) label.textContent = on ? '開啟' : '關閉';
    if (btn) btn.classList.toggle('active', on);
  }
});
// 折射情境的反射分量：預設不畫（折射的教學重點是透射角變化，反射是
// 次要資訊），這顆按鈕只在折射情境才會出現，見 _updateTopTeachUI()
// 裡對 v-topTeachSceneMode()==='refraction' 的判斷。
document.getElementById('btn-top-teach-refr-reflection')?.addEventListener('click', () => {
  topTeachOverlay?.toggleRefractionReflection();
  const btn = document.getElementById('btn-top-teach-refr-reflection');
  const label = document.getElementById('v-top-teach-refr-reflection');
  if (topTeachOverlay) {
    const on = topTeachOverlay.showRefractionReflection;
    if (label) label.textContent = on ? '開啟' : '關閉';
    if (btn) btn.classList.toggle('active', on);
  }
});

function _updateLineSurfaceToggleBtn() {
  const surfBtn = document.getElementById('btn-line-surface-toggle');
  if (!surfBtn) return;
  surfBtn.innerHTML = _lineSurfaceVisible
    ? '〰 表面<br><span style="font-size:0.82em;font-weight:400">顯示中</span>'
    : '〰 表面<br><span style="font-size:0.82em;font-weight:400">已隱藏</span>';
  surfBtn.classList.toggle('active', _lineSurfaceVisible);
}

document.getElementById('btn-line-surface-toggle')?.addEventListener('click', () => {
  _lineSurfaceVisible = !_lineSurfaceVisible;
  waterMesh.setLineSurfaceVisible(_lineSurfaceVisible);
  _updateLineSurfaceToggleBtn();
});

// 面板教學視角按鈕（切換）
document.getElementById('btn-teach-view-panel')?.addEventListener('click', () => {
  if (_sideLocked || _lineSideLocked) _exitTeachView();
  else _enterTeachView();
});

// 翻轉：轉到對面 180°
document.getElementById('btn-side-flip')?.addEventListener('click', () => {
  if (_experiment === 'slit') {
    _sideAzimuth = (_sideAzimuth === 0) ? Math.PI : 0;
  } else if (_sourceType === 'line') {
    _sideAzimuth = (_sideAzimuth === Math.PI/2) ? 3*Math.PI/2 : Math.PI/2;
  } else {
    // 點/雙點波源固定看向波源那一端，翻轉對這個情境沒有教學意義
    // （見這輪對話），按鈕本身也已經隱藏（見 _updateSideFlipVisibility()），
    // 這裡保留固定值只是防呆，避免萬一被直接呼叫時跑掉。
    _sideAzimuth = Math.PI;
  }
  const wasTeaching = _sideLocked || _lineSideLocked;
  if (wasTeaching) _exitTeachView();
  sceneMgr.snapTo('side', Math.PI / 2, _sideAzimuth);
  if (wasTeaching) setTimeout(() => _enterTeachView(), 420);
});

// ── 側視按鈕 ─────────────────────────────────────────────────────────
document.getElementById('btn-view-side')?.addEventListener('click', () => {
  _inPerspective = false;
  _inTopView = false;
  _exitTopTeachView();
  _exitProjectionView();
  if (elTopSubBtns)  elTopSubBtns.hidden  = true;
  if (elSideSubBtns) elSideSubBtns.hidden = true;

  // 點/雙點波源：固定從波源那一端看（azimuth = π），不提供前後切換
  // ——這個方向老師唯一會用到，另一個方向沒有教學意義，直接固定，
  // 不用「已經在前視角就切到後面」那套判斷。
  // 線波源：左右視角（azimuth = π/2 或 3π/2），維持原本的左右切換。
  let targetAz;
  if (_sourceType === 'line') {
    // 已在左右視角則切換到對面，否則從 π/2 開始
    const cur = sceneMgr.controls.getAzimuthalAngle();
    const nearLeft  = Math.abs(((cur - Math.PI/2 + 2*Math.PI) % (2*Math.PI))) < 0.3;
    const nearRight = Math.abs(((cur - 3*Math.PI/2 + 2*Math.PI) % (2*Math.PI))) < 0.3;
    targetAz = nearLeft ? 3*Math.PI/2 : Math.PI/2;
  } else {
    targetAz = Math.PI;
  }
  _sideAzimuth = targetAz;
  sceneMgr.snapTo('side', Math.PI / 2, targetAz, { x: 0, y: -0.01, z: 0 });
  _setViewBtnActive('side');
});

// 這輪對話新增：「教學側視（從波源方向看）」扁平化按鈕——一次點擊
// 直接進入側視+教學鎖定，不用先點側視、等磁吸完成、再點子按鈕。
// 做法：直接重用 btn-view-side 的既有邏輯（觸發同一顆按鈕的 click），
// 讓相機/狀態旗標走原本那一套，再疊加 _enterTeachView()——
// _enterTeachView() 本身不依賴側視 snap 動畫是否已經跑完才能呼叫，
// 兩者背靠背呼叫沒有時序問題。
document.getElementById('btn-view-sideteach-flat')?.addEventListener('click', () => {
  document.getElementById('btn-view-side')?.click();
  _enterTeachView();
});

// ── 俯視按鈕 ─────────────────────────────────────────────────────────
function _enterTopView() {
  if (_sideLocked || _lineSideLocked) _exitTeachView();
  if (elSideSubBtns) elSideSubBtns.hidden = true;
  // 用 snapTo 觸發，完成時才顯示俯視子按鈕
  const az = sceneMgr.controls.getAzimuthalAngle();
  sceneMgr.snapTo('top', 0.001, az, { x: 0, y: -0.01, z: 0 });
  _setViewBtnActive('top');
}

// 注意：_exitTopLock() 本身不退出俯視教學視角——「🔒 俯視鎖定」是縮放/
// 平移鎖定，跟教學視角是兩個獨立開關，_exitTopLock() 也會被「解除鎖定」
// 按鈕呼叫（此時老師可能仍想留在俯視教學視角），不能在這裡一併關掉。
// 真正「離開俯視」的呼叫點（btn-view-perspective / onTopRelease / 拖曳
// 偏移偵測）各自另外呼叫 _exitTopTeachView()，見下方。
function _exitTopLock() {
  _topLocked = false;
  _inTopView = false;
  sceneMgr.unlockTopView();
  if (elTopSubBtns) elTopSubBtns.hidden = true;
  const btn = document.getElementById('btn-top-lock');
  if (btn) { btn.textContent = '🔒 俯視鎖定'; btn.classList.remove('active'); }
}

document.getElementById('btn-view-top')?.addEventListener('click', () => {
  _inPerspective = false;
  _exitTeachView();
  _exitProjectionView();
  if (elSideSubBtns) elSideSubBtns.hidden = true;
  if (_inTopView) {
    // 已在俯視：擺正 azimuth=0
    sceneMgr.snapTo('top', 0.001, 0, { x: 0, y: -0.01, z: 0 });
  } else {
    _enterTopView();
    _inTopView = true;
  }
});

// 這輪對話新增：「教學視角-完美線圖」扁平化按鈕——一次點擊直接進入
// 俯視+完美線圖疊圖，不用先點俯視、等磁吸完成、再點子按鈕。做法
// 跟教學側視扁平化按鈕一樣：重用 btn-view-top 既有邏輯，再疊加
// _enterTopTeachView()（它自己會再 snapTo 一次擺正，兩次呼叫不衝突）。
document.getElementById('btn-view-topteach-flat')?.addEventListener('click', () => {
  document.getElementById('btn-view-top')?.click();
  _enterTopTeachView();
});

document.getElementById('btn-top-lock')?.addEventListener('click', () => {
  if (_topLocked) {
    _exitTopLock();
  } else {
    _topLocked = true;
    sceneMgr.lockTopView();
    const btn = document.getElementById('btn-top-lock');
    if (btn) { btn.textContent = '🔓 解除鎖定'; btn.classList.add('active'); }
  }
});

// ── 投影視角（Projection View）───────────────────────────────────────
// 直接俯視投影板本身，假裝「穿透」水槽看到地面螢幕——做法是把水槽/
// 水面/震動器/反射折射繞射的視覺配件暫時隱藏（不是用透明度或裁切
// 技巧，單純直接關閉可見性，最簡單可靠），相機動畫平移到投影板正
// 上方、擺正（azimuth=0）往下看。「動畫拉過去」用 SceneManager.snapTo()
// 這輪新增的 target/distance 參數，跟俯視/側視共用同一套磁吸機制。
const PROJECTION_VIEW_DISTANCE = 0.55;
let _inProjectionView = false;

/** 投影視角要暫時隱藏的水槽相關視覺元件（不含投影板本身、不含腳架）。 */
function _projectionOccluders() {
  return [
    waterMesh.mesh, waterMesh._bodyMesh,
    waterTank.body._group,
    waterTank.vibrator._group, waterTank.vibrator2._group,
    waterTank.lineVibrator,
    waterTank.lightBar._group,
    reflectorBoard, refractionZone, refractionGuideLine, refractionShoreLine,
    slitBarrierA, slitBarrierB,
  ];
}

function _enterProjectionView() {
  _exitTeachView();
  _exitTopTeachView();
  _exitTopLock();
  _inPerspective = false;
  _inTopView = false;
  _inProjectionView = true;
  if (elSideSubBtns) elSideSubBtns.hidden = true;
  if (elTopSubBtns)  elTopSubBtns.hidden  = true;

  _projectionOccluders().forEach(obj => { if (obj) obj.visible = false; });
  waterMesh._allLines.forEach(l => { l.visible = false; });

  // 確保看得到東西：基礎模式下如果目前是點光源就順手切成面光源
  // （投影這輪只做面光源版本），投影板如果被關掉了也順手打開。
  if (_teachingMode === 'basic' && _currentLightMode !== 'area') setLightMode('area');
  if (!waterTank.projBoard._active) waterTank.projBoard.toggleActive();

  sceneMgr.snapTo('projection', 0.001, 0, { x: 0, y: BOARD_Y, z: 0 }, PROJECTION_VIEW_DISTANCE);
}

/**
 * 離開投影視角，還原水槽視覺元件——水面/水體/裙邊直接復原為可見
 * （進入投影視角前一定是「正常」狀態，不會是教學鎖定中），震動器
 * 依目前的波源類型復原（不呼叫 setSourceType()，那會連帶重置物理，
 * 離開一個視角不該讓模擬重來一次）；反射板/折射區/繞射擋板則重新
 * 呼叫各自既有的「依物理狀態算可見性」函式，不是直接寫死 true——
 * 不然離開時可能會讓不該出現的配件跑出來（例如目前不是反射模式，
 * 卻把反射板點成可見）。
 */
function _exitProjectionView() {
  if (!_inProjectionView) return;
  _inProjectionView = false;

  waterMesh.mesh.visible = true;
  waterMesh._bodyMesh.visible = true;
  waterMesh._allLines.forEach(l => { l.visible = true; });
  waterTank.body._group.visible = true;
  waterTank.lightBar._group.visible = false; // 預設隱藏，教學視角才顯示

  if (_sourceType === 'point') {
    waterTank.vibrator._group.visible = true;
    waterTank.vibrator2._group.visible = false;
    waterTank.lineVibrator.visible = false;
  } else if (_sourceType === 'double') {
    waterTank.vibrator._group.visible = true;
    waterTank.vibrator2._group.visible = true;
    waterTank.lineVibrator.visible = false;
  } else {
    waterTank.vibrator._group.visible = false;
    waterTank.vibrator2._group.visible = false;
    waterTank.lineVibrator.visible = true;
  }

  _updateReflectorVisual();
  _updateRefractionZoneVisual();
  _updateSlitVisual();
}

document.getElementById('btn-view-projection')?.addEventListener('click', () => {
  _enterProjectionView();
});

// ── 立體視角按鈕 ─────────────────────────────────────────────────────
// 已在自由模式時再按一次：回到預設視角
const DEFAULT_CAMERA = { polar: 0.85, azimuth: 0.45, distance: 0.52 };
let _inPerspective = true;
let _inTopView = false;

document.getElementById('btn-view-perspective')?.addEventListener('click', () => {
  _exitTeachView();
  _exitTopTeachView();
  _exitTopLock();
  _exitProjectionView();
  _inTopView = false;
  if (elSideSubBtns) elSideSubBtns.hidden = true;
  if (elTopSubBtns)  elTopSubBtns.hidden  = true;
  if (_inPerspective) {
    // 已在自由模式 → 回到預設視角
    sceneMgr.snapTo('side', DEFAULT_CAMERA.polar, DEFAULT_CAMERA.azimuth, { x: 0, y: -0.01, z: 0 }, DEFAULT_CAMERA.distance);
    sceneMgr._snapType = null;   // 不觸發任何 callback
  }
  _inPerspective = true;
  _setViewBtnActive('perspective');
});

/**
 * 俯視／側視／立體是「定位按鈕」：按下去切換視角，不保持常駐亮起
 * （見這輪教學 UI 規格「五、視角按鈕規則」）。教學視角是獨立的
 * Toggle，維持自己的 .active 狀態（見 _enterTeachView()/_enterTopTeachView()
 * 等函式各自的 classList.add('active')/remove('active')），不受這裡影響。
 * 這個函式保留（不刪）是因為呼叫點還很多，改成 no-op 比逐一刪除呼叫點
 * 風險低——之後如果要清理這些死呼叫點，直接刪這個函式跟所有呼叫即可。
 */
function _setViewBtnActive() {
  // 有意留白：立體/俯視/側視不再常駐高亮。
}
_setViewBtnActive('perspective');

// Snap 完成回調
/**
 * 「↺ 翻轉」按鈕只在還有兩個方向可切的情境才有意義：線波源的左右、
 * 繞射的兩側。點/雙點波源固定看向波源那一端，沒有第二個方向可切，
 * 按鈕直接隱藏（不 disabled、不灰階，見這輪教學 UI 規格的按鈕原則）。
 */
function _updateSideFlipVisibility() {
  const btn = document.getElementById('btn-side-flip');
  if (!btn) return;
  const meaningful = (_sourceType === 'line') || (_experiment === 'slit');
  btn.hidden = !meaningful;
}

sceneMgr.onSnapDone = (azimuth) => {
  // 側視 snap 完成（無論是使用者拖動還是按鈕觸發）
  _sideAzimuth = azimuth;
  // 這輪對話：舊的兩步驟子按鈕列只留給基礎模式用（還沒排進這輪的
  // 扁平化改動），反射/折射/干涉/繞射改用扁平化按鈕，不需要這層
  // 再跳出來，不然會跟新按鈕同時出現，變成兩套控制項疊在一起。
  if (elSideSubBtns) elSideSubBtns.hidden = (_teachingMode !== 'basic');
  if (elTopSubBtns)  elTopSubBtns.hidden  = true;
  _updateSideFlipVisibility();
  _setViewBtnActive('side');
  // 保持旋轉鎖定
};

sceneMgr.onSnapRelease = () => {
  _exitTeachView();
  if (elSideSubBtns) elSideSubBtns.hidden = true;
  _setViewBtnActive('perspective');
};

sceneMgr.onTopSnapDone = () => {
  // 同上，舊的俯視子按鈕列（🔒俯視鎖定／📐教學視角完美線圖）只留給
  // 基礎模式，其他模式的「教學視角-完美線圖」已經是扁平化主按鈕。
  if (elTopSubBtns)  elTopSubBtns.hidden  = (_teachingMode !== 'basic');
  if (elSideSubBtns) elSideSubBtns.hidden = true;
  _setViewBtnActive('top');
};

sceneMgr.onTopRelease = () => {
  _exitTopTeachView();
  _exitTopLock();
  if (elTopSubBtns) elTopSubBtns.hidden = true;
  _setViewBtnActive('perspective');
};

// ─── ④ DISPLAY 管理 ──────────────────────────────────────────────────────────

// Z Scale
const elBadge = document.getElementById('scale-badge');
const Z_DESC = {
  '1': '目前：<strong>1×（真實比例）</strong><br>波形幾乎看不見，用於說明真實尺度。',
  '3': '目前：<strong>3×（輕度放大）</strong><br>波峰波谷清楚可見。',
  '6': '目前：<strong>6×（明顯放大）</strong><br>適合展示干涉、繞射花紋。',
};
function setZScale(key) {
  const scale = parseInt(key);
  waterMesh.heightScale = scale;
  elBadge.hidden = scale <= 1;
  if (scale > 1) elBadge.textContent = `↕ 垂直放大 ${scale}×，教學示意`;
  document.querySelectorAll('.z-btn').forEach(b => b.classList.toggle('active', b.dataset.z === key));
  const el = document.getElementById('z-current-desc');
  if (el) el.innerHTML = Z_DESC[key];
}
document.querySelectorAll('.z-btn').forEach(b => b.addEventListener('click', () => setZScale(b.dataset.z)));

// 水面
function setWaterMode(mode) {
  waterMesh.setWaterMode(mode);
  document.querySelectorAll('.water-btn').forEach(b => b.classList.toggle('active', b.dataset.water === mode));
}
document.querySelectorAll('.water-btn').forEach(b => b.addEventListener('click', () => setWaterMode(b.dataset.water)));

// 光源
let _currentLightMode = 'point';
function setLightMode(mode) {
  _currentLightMode = mode;
  sceneMgr.setLightMode(mode);
  waterTank.setLightMode(mode);
  document.querySelectorAll('.light-btn').forEach(b => b.classList.toggle('active', b.dataset.mode === mode));
}
document.querySelectorAll('.light-btn').forEach(b => b.addEventListener('click', () => setLightMode(b.dataset.mode)));

// 投影面開關（左側面板）。板子本身一直在 scene 裡，關閉只是整片變黑
// （見 ProjectionBoard.setActive() 的說明），不是真的移除/重建。
//
// 這輪對話決定：投影面按鈕在所有教學分頁都看得到、點得動（不是只有
// 基礎模式才能點），但「切換分頁」這個動作本身，一律把投影面關閉
// ——不管原本開著還是關著，切分頁後一定是關閉狀態，避免老師在反射/
// 折射分頁忘記投影面還開著、水面渲染邏輯跟畫面認知對不上。
// ── 節線／腹線（干涉分頁，2026-11-08 老師：標清楚）────────────────────────
// 純渲染：讀 field 算好的雙波源位置、λ＝v/f、同相／反相，畫雙曲線＋標籤，
// 貼水面一份（立體／俯視）、貼投影板一份（投影視角），不碰物理。
const nodalLines = new NodalLines(sceneMgr.scene, {
  waterY: 0.004, boardY: BOARD_Y + 0.002,
  camera: sceneMgr.camera, overlayParent: sceneMgr.renderer.domElement.parentElement,   // 字是 HTML 疊層，跟介面同字級
  canvas: sceneMgr.renderer.domElement,
  avoidSelector: '.tank-transport, .mode-tab, #left-panel, #right-panel',   // 字不壓到播放鈕、分頁列、左右面板（面板是疊在 canvas 上的）
});
let _nodalOn = false;
const elNodalBtn = document.getElementById('btn-nodal-lines');
function _syncNodalBtn() {
  if (!elNodalBtn) return;
  elNodalBtn.classList.toggle('active', _nodalOn);
  const v = document.getElementById('v-nodal-lines');
  if (v) v.textContent = _nodalOn ? '顯示中（點擊關閉）' : '關閉（點擊顯示）';
}
elNodalBtn?.addEventListener('click', () => { _nodalOn = !_nodalOn; _syncNodalBtn(); });
/** 節線／腹線在哪些情況有意義：干涉（雙點波源），或反射分頁的點波源（波源＋鏡像波源＝干涉） */
function _nodalCase() {
  const cfg = field.sourceConfig;
  if (!cfg || cfg.enabled === false) return null;
  if (_sourceType === 'double' && cfg.type === 'double' && field.doubleSourcePositions) {
    const p = field.doubleSourcePositions;
    return { f1: { x: p.leftX, y: cfg.y }, f2: { x: p.rightX, y: cfg.y }, reversed: !!cfg.reversed,
      clip: { nx: 0, ny: 1, ax: 0, ay: cfg.y } };                     // 只畫波源前方
  }
  if (_teachingMode === 'reflection' && _sourceType === 'point' && cfg.type === 'point' && field.planeReflectorEndpoints) {
    const ep = field.planeReflectorEndpoints, p1 = ep.p1, p2 = ep.p2;
    const tx = p2.x - p1.x, ty = p2.y - p1.y, L = Math.hypot(tx, ty); if (!(L > 0)) return null;
    let nx = -ty / L, ny = tx / L;                                     // 反射板法向量
    const sd = (cfg.x - p1.x) * nx + (cfg.y - p1.y) * ny;              // 波源在哪一側
    if (sd < 0) { nx = -nx; ny = -ny; }
    // 反射板在格子上是 2～3 格厚的 u=0 帶，面向波源那一面比幾何線近約 1.25 格——
    // 用 Node 跨 0°～60°、1.5／2.5 Hz 校正過（偏移後節線預測與模擬包絡最小處對齊）
    const dist = Math.abs(sd) - 1.25 * field.dx;
    // 鏡像波源；固定端反射（板子上 u = 0）鏡像反相 → 板子本身是節線
    return { f1: { x: cfg.x, y: cfg.y }, f2: { x: cfg.x - 2 * dist * nx, y: cfg.y - 2 * dist * ny }, reversed: true,
      clip: { nx, ny, ax: p1.x, ay: p1.y } };                           // 只畫波源這一側
  }
  return null;
}
function _syncNodalCtrlVisibility() {
  const el = document.getElementById('nodal-ctrl'); if (!el) return;
  el.hidden = !(_sourceType === 'double' || (_teachingMode === 'reflection' && _sourceType === 'point'));
}
function _updateNodalLines() {
  const c = _nodalOn ? _nodalCase() : null;
  nodalLines.setVisible(!!c, _inProjectionView);
  if (c) {
    const { halfWidth, halfHeight } = field.getDomainHalfExtents();
    nodalLines.update({ ...c, lambda: field.waveSpeed / field.sourceConfig.frequency, halfW: halfWidth, halfH: halfHeight });
  }
  nodalLines.updateLabels();   // HTML 標籤每幀重新投影、重新擺（鏡頭會動）
}

const elProjToggle = document.getElementById('btn-projection-toggle');

function _syncProjectionButtonUI(active) {
  if (!elProjToggle) return;
  elProjToggle.innerHTML = active
    ? '▦ 投影面<br><span style="font-size:0.82em;font-weight:400">顯示中（點擊關閉）</span>'
    : '▦ 投影面<br><span style="font-size:0.82em;font-weight:400">已關閉（點擊開啟）</span>';
  elProjToggle.classList.toggle('active', active);
}

elProjToggle?.addEventListener('click', () => {
  const active = waterTank.projBoard.toggleActive();
  _syncProjectionButtonUI(active);
});

// 投影灰階三階：暫時拉桿，方便直接試數值，見 ProjectionBoard.
// setBrightnessLevels()。三顆各自獨立即時套用，不用重置物理、不影響
// 波場本身，純粹是畫面呈現的調整。
bindSlider('c-proj-trough', 'v-proj-trough', v => `${v}%`, v => {
  waterTank.projBoard.setBrightnessLevels({ trough: v / 100 });
});
bindSlider('c-proj-rest', 'v-proj-rest', v => `${v}%`, v => {
  waterTank.projBoard.setBrightnessLevels({ rest: v / 100 });
});
bindSlider('c-proj-peak', 'v-proj-peak', v => `${v}%`, v => {
  waterTank.projBoard.setBrightnessLevels({ peak: v / 100 });
});
// 灰色比例：控制過渡帶寬度（ProjectionBoard._heightRef），0%→0.0001
// （很窄，接近純二值化）、100%→0.0025（很寬，大部分都是漸層）。這個
// 拉桿也是「脈衝過去後該歸零的地方顯示白色」那個 bug 的直接解法——
// 拉寬過渡帶可以把振幅趨近 0 但沒有精確等於 0 的數值殘留濾掉，見
// ProjectionBoard.js 開頭的說明。
bindSlider('c-proj-band', 'v-proj-band', v => `${v}%`, v => {
  const ref = 0.0001 + (v / 100) * (0.0025 - 0.0001);
  waterTank.projBoard.setTransitionWidth(ref);
});
// 忽略小振幅：降低投影渲染敏感度，門檻附近用 smoothstep 平滑抑制
// （不是硬切斷），見 ProjectionBoard.setDeadzone() / updateProjection() 的說明。
bindSlider('c-proj-deadzone', 'v-proj-deadzone', v => `${v}%`, v => {
  waterTank.projBoard.setDeadzone(v / 100);
});

// ─── 動畫迴圈 ────────────────────────────────────────────────────────────────
let lastNow = performance.now();
const frameSamples = [];

function loop(now) {
  requestAnimationFrame(loop);
  const frameMs = now - lastNow; lastNow = now;
  frameSamples.push(frameMs);
  if (frameSamples.length > 30) frameSamples.shift();
  const avgMs = frameSamples.reduce((s, v) => s + v, 0) / frameSamples.length;

  clock.tick(Math.min(0.05, frameMs / 1000));
  waterMesh.updateFromField(field.heights);
  waterTank.projBoard.updateProjection(field.heights, GRID_SIZE, GRID_SIZE, field.dx, _currentLightMode, _sourceType, field.visibleObstacleMask);
  _updateNodalLines();

  // 視角偏移檢測：若使用者拖離側視/俯視，自動恢復自由模式。投影視角
  // 不套用這套（沒有對應的 azimuth 基準可比對，見 _enterProjectionView()
  // 說明），只能用視角按鈕離開，這是刻意的簡化。
  if (!_inPerspective && !_inProjectionView) {
    const curPolar = sceneMgr.controls.getPolarAngle();
    const curAz    = sceneMgr.controls.getAzimuthalAngle();
    const THRESHOLD = 0.35;  // ~20°
    let   escaped  = false;

    if (_inTopView) {
      // 俯視：polar 偏離太多就脫離
      if (curPolar > THRESHOLD) escaped = true;
    } else {
      // 側視：polar 或 azimuth 偏離太多就脫離
      const dPolar = Math.abs(curPolar - Math.PI / 2);
      const rawDaz = Math.abs(curAz - _sideAzimuth);
      const dAz    = Math.min(rawDaz, 2 * Math.PI - rawDaz);
      if (dPolar > THRESHOLD || dAz > THRESHOLD) escaped = true;
    }

    if (escaped) {
      _exitTeachView();
      _exitTopTeachView();
      _inTopView     = false;
      _inPerspective = true;
      if (elSideSubBtns) elSideSubBtns.hidden = true;
      if (elTopSubBtns)  elTopSubBtns.hidden  = true;
      _setViewBtnActive('perspective');
    }
  }

  const animSrc = _sourceType === 'line' ? linePlaneSource : pointSource;
  const phase2  = (_sourceType === 'double' && doubleSourceR.amplitude < 0) ? Math.PI : 0;
  waterTank.update(field.time, animSrc.frequency, waterMesh.heightScale, phase2, field.isSourceActive());

  sceneMgr.render();

  // 俯視教學視角疊層：只在啟用時畫，讀「理想物理量」而非 field.heights，
  // 見 TopTeachingOverlay.js 開頭說明。_topTeachSceneMode() 決定要畫
  // 哪一種情境的線圖，跟實際物理狀態（而不是表面上選中的 exp-tab）一致。
  if (topTeachOverlay && topTeachOverlay.visible) {
    const scene = _topTeachSceneMode();
    const sp = _sourceType === 'double' ? _sourceParams.double : _sourceParams[_sourceType];
    const primarySourceType = _sourceType === 'double' ? null : _sourceType;

    topTeachOverlay.draw({
      scene,
      frequency: sp?.frequency,
      waveSpeed: sp?.waveSpeed,
      time: field.time,
      primarySourceType,
      // fdtd-152：脈衝模式修正。直接讀 field 內部狀態（單一事實來源，
      // 跟 _injectSource() 實際用的是同一份），不在 main.js 另外存一份
      // 可能不同步的拷貝。
      sourceMode: field._sourceMode,
      pulseCount: field._pulseCount,
      startTime: field.sourceConfig?.startTime || 0,
      point: primarySourceType === 'point' ? { x: sp.x, y: sp.y } : null,
      line: primarySourceType === 'line' ? { y: sp.y } : null,
      double: (_sourceType === 'double' && field.doubleSourcePositions)
        ? {
            leftX: field.doubleSourcePositions.leftX,
            rightX: field.doubleSourcePositions.rightX,
            y: sp.y, reversed: _doublePhaseReversed,
          }
        : null,
      reflection: scene === 'reflection'
        ? { angleDeg: _reflectionAngle, anchorY: _reflectionAnchorY } : null,
      refraction: scene === 'refraction'
        ? { angleDeg: _refractionAngle, anchorY: _refractionAnchorY, speedRatio: _refractionSpeedRatio } : null,
      diffraction: scene === 'diffraction'
        ? { mode: _slitMode, anchorY: DIFFRACTION_ANCHOR_Y, slitWidth: _slitWidth, obstacleWidth: _obstacleWidth } : null,
    });
  }

  elFps.textContent  = (1000 / avgMs).toFixed(1);
  elCpu.textContent  = `${cpuMs.toFixed(2)} ms`;
  elTime.textContent = `${field.time.toFixed(2)} s`;
  elPL.textContent   = `${pointSource.wavelength.toFixed(3)} m`;

  // fdtd-151：加入 surfaceColorMode 到判斷式跟顯示文字裡。
  if (elLineSrcRow) {
    const isLine = _sourceType === 'line';
    const r = field.lineSourceActiveRange;
    const anyNonDefault =
      LINE_SOURCE_MODE === 'velocity' ||
      REFLECTION_BOUNDARY_MODE === 'neumannGhost' ||
      REFRACTION_SOLVER_MODE !== 'legacy' ||
      SURFACE_COLOR_MODE !== 'normal';
    const showRow = anyNonDefault || (isLine && r && Number.isFinite(r.minDistance));
    elLineSrcRow.style.display = showRow ? '' : 'none';
    if (showRow) {
      let text = `line=${LINE_SOURCE_MODE} refl=${REFLECTION_BOUNDARY_MODE} refr=${REFRACTION_SOLVER_MODE}`;
      if (SURFACE_COLOR_MODE !== 'normal') text += `  Surface Color: ${SURFACE_COLOR_MODE}`;
      if (isLine && r) {
        const dText = Number.isFinite(r.minDistance) ? `${(r.minDistance * 1000).toFixed(1)}mm` : '∞';
        text += `  x∈[${r.activeXMin.toFixed(3)}, ${r.activeXMax.toFixed(3)}]  d=${dText}`;
      }
      elLineSrc.textContent = text;
    }
  }
}
requestAnimationFrame(loop);

// ─── DOM refs ────────────────────────────────────────────────────────────────
const elFps     = document.getElementById('s-fps');
const elCpu     = document.getElementById('s-cpu');
const elTime    = document.getElementById('s-time');
const elPL      = document.getElementById('p-l');
const elLineSrcRow = document.getElementById('s-linesrc-row');
const elLineSrc     = document.getElementById('s-linesrc');

// ─── 播放控制（水槽區左右浮動按鈕，見 index.html #tank-transport-left/right）───
function _syncPlayPauseButtons() {
  const label = clock.playing ? '⏸' : '▶';
  document.getElementById('btn-playpause-left')?.replaceChildren(document.createTextNode(label));
  document.getElementById('btn-playpause-right')?.replaceChildren(document.createTextNode(label));
}
['btn-playpause-left', 'btn-playpause-right'].forEach(id => {
  document.getElementById(id)?.addEventListener('click', () => {
    clock.toggle();
    _syncPlayPauseButtons();
  });
});
['btn-reset-left', 'btn-reset-right'].forEach(id => {
  document.getElementById(id)?.addEventListener('click', () => {
    // fdtd-162：「重設」給老師的直覺是整個重新開始，包含把「已停止」
    // 的波源重新打開——不像調整其他參數觸發的 reset 那樣要保留停止
    // 狀態（見 _resetPhysicsAndReplay() 開頭的說明）。
    _sourceEnabled = true;
    const toggleBtn = document.getElementById('btn-source-toggle');
    if (toggleBtn) toggleBtn.textContent = '⏸ 停止波源';
    _resetPhysicsAndReplay();
  });
});
document.getElementById('btn-fullscreen')?.addEventListener('click', () => {
  if (!document.fullscreenElement) document.documentElement.requestFullscreen?.();
  else document.exitFullscreen?.();
});

// 進階設定展開
const advBtn  = document.getElementById('btn-advanced');
const advCard = document.getElementById('advanced-card');
advBtn?.addEventListener('click', () => {
  const h = advCard.hidden;
  advCard.hidden = !h;
  advBtn.textContent = h ? '進階設定 ▴' : '進階設定 ▾';
});

// ─── Sliders ─────────────────────────────────────────────────────────────────
function bindSlider(id, readoutId, fmt, onChange) {
  const el = document.getElementById(id);
  const ro = document.getElementById(readoutId);
  if (!el || !ro) return;
  const apply = () => { const v = parseFloat(el.value); ro.textContent = fmt(v); onChange(v); };
  el.addEventListener('input', apply);
  apply();
}

bindSlider('c-f', 'v-f', v => `${v.toFixed(1)} Hz`, v => {
  _sourceParams[_sourceType].frequency = v;
  pointSource.frequency     = v;
  linePlaneSource.frequency = v;
  doubleSourceL.frequency   = v;
  doubleSourceR.frequency   = v;
  field.setFrequency(v);
  _resetPhysicsAndReplay();
});

bindSlider('c-v', 'v-v', v => `${v.toFixed(3)} m/s`, v => {
  _sourceParams[_sourceType].waveSpeed = v;
  pointSource.waveSpeed     = v;
  linePlaneSource.waveSpeed = v;
  doubleSourceL.waveSpeed   = v;
  doubleSourceR.waveSpeed   = v;
  field.setWaveSpeed(v);
  _resetPhysicsAndReplay();
});

// Damping：FDTD 目前沒有對應的物理模型（見 DecisionLog），故不綁定
// bindSlider('c-d', ...)，並在下方「啟動」區塊直接把這個控制項從畫面隱藏。
// 不做 disable、不做假對應、不動 FDTD 核心——單純從 UI 移除。

bindSlider('c-sep', 'v-sep', v => {
  const n = Math.round(v);
  const d = _doubleXR(n) * 2;
  return `${(d * 1000).toFixed(1)} mm`;
}, v => {
  _doubleN = Math.round(v);
  _sourceParams.double.n = _doubleN;
  const d      = _doubleXR(_doubleN) * 2;
  const lambda = doubleSourceL.wavelength;
  const ratio  = document.getElementById('sep-lambda-ratio');
  if (ratio) ratio.textContent = (d / lambda).toFixed(2);
  if (_sourceType === 'double') {
    const pd = _sourceParams.double;
    field.setSourceConfig({
      type: 'double', y: pd.y, n: _doubleN,
      frequency: pd.frequency, waveSpeed: pd.waveSpeed, amplitude: pd.amplitude,
      reversed: _doublePhaseReversed,
    });
    _updateDoublePositions();
    _resetPhysicsAndReplay();
  }
});

bindSlider('c-bw', 'v-bw', v => `${v.toFixed(3)} m`, v => { field.setBoundaryWidth(v); _resetPhysicsAndReplay(); });

// 亮度滑桿（點光源和面光源共用一個，setLightMode 時更新範圍和預設值）

// 參數展開按鈕
const paramToggle = document.getElementById('param-toggle');
const paramPanel  = document.getElementById('param-panel');
paramToggle?.addEventListener('click', () => {
  const hidden = paramPanel.hidden;
  paramPanel.hidden = !hidden;
  paramToggle.textContent = hidden ? '⚙ 波源參數 ▴' : '⚙ 波源參數 ▾';
});

// ─── 啟動 ────────────────────────────────────────────────────────────────────
// Damping 控制項隱藏：FDTD 目前沒有對應的物理模型（見 DecisionLog D012），
// 直接從 UI 移除，不做 disable/假對應/workaround，也不動 FDTD 核心。
// 不需要改動 index.html——c-d 本來就包在自己專屬的 .ctrl 容器裡，
// 隱藏那個容器就會連同標籤、數值一起消失，不會留下空的殘留區塊。
document.getElementById('c-d')?.closest('.ctrl')?.style.setProperty('display', 'none');

sceneMgr.disableAutoSnap = true;  // 視角由按鈕控制，不需自動磁吸
setSourceType('point');
_updateTopTeachUI();
setZScale('1');
setLightMode('area');
setWaterMode('transparent');
setTeachingMode('basic');
_syncPlayPauseButtons();
