/**
 * FDTDWaveField.js
 *
 * 新的數值波動核心，取代 analytic 疊加模型在反射/折射/繞射上的結構性限制
 * （見 DecisionLog D008 / D009，以及 planning-0002）。
 *
 * 對外介面刻意與 WaveField 完全相容：
 *   heights / gridSizeX / gridSizeY / domainWidth / domainHeight / dx / dy / time
 *   update(dt) / reset() / sampleHeight(x,y) / indexToWorld(i,j)
 *   getDomainHalfExtents() / getStats()
 * render 層（WaterSurfaceMesh 等）不需要知道、也不應該知道現在是 analytic
 * 還是 FDTD 在算高度場，也不需要知道下面這個 expanded domain 架構。
 * gridSizeX/gridSizeY/domainWidth/domainHeight 永遠是「可視水槽」的大小，
 * 不會因為這個架構改變。
 *
 * ============================================================
 * 目前完成進度（本檔案會隨 Sprint 逐步擴充，不會一次到位）：
 *
 *   [x] Step 1 — Point Source
 *   [x] Step 2 — Point Source 品質驗收（Review 通過）
 *   [x] Step 3 — Sponge Boundary（Expanded Domain / Invisible Padding 架構）
 *       + Source Injection 尺度修正（prescribed displacement）— Review 通過
 *   [x] Step 4 — Line Source
 *   [x] Step 5 — Double Source（格線對稱、同相／反相）
 *   [x] Step 6 — Plane Reflection（見下方「Boundary / Obstacle Mask 架構」，MVP）
 *   [x] Step 7 — Reflection Board 錨點可調（教學呈現：預設下方 1/3）
 *   [x] Step 8 — 線波源導波側壁：嘗試過 Dirichlet 硬牆版、sigma 吸收版、
 *       鏡像通道版，最終判斷會讓反射波卡在通道裡、學生看不到乾淨的
 *       反射效果，教學效果優先，整個功能已放棄並移除。改為加強水槽
 *       緩衝帶本身的吸收（見 paddingMeters/sigmaMax 的值）。
 *              + Pulse Source Mode（Count/Interval 手動，無 Auto Timing）
 *   [~] Step 9 — Line Source injection 模式調查（2026-07，進行中，見下方
 *       「Line Source Injection 模式實驗紀錄」，尚未正式切換預設值）。
 * ============================================================
 *
 * Line Source Injection 模式實驗紀錄（2026-07）：
 *
 * 起因：懷疑 hard source（prescribed displacement）在反射波通過造波器
 * 位置時，會把那幾列格點的歷史強制覆寫，扭曲反射場。用
 * experiments/compare-transmission.mjs 直接量「反射波能不能穿過波源、
 * 到達波源跟近牆之間那條窄縫」，找到比「粗糙度」更直接的證據：
 *
 *   0° 反射（水槽主體會形成駐波）：
 *     hard      — 窄縫那側振幅完全不隨主體駐波增強而變化，穩定卡在
 *                 ~0.00187m，反射波幾乎沒有穿過去，incident/throughWall
 *                 比值只有 0.35。
 *     soft      — throughWall/incident ≈ 1.05，反射波能穿過。
 *     velocity  — throughWall/incident ≈ 1.04，反射波能穿過，且遠場
 *                 沿線振幅比 soft 更均勻（見校正紀錄的 left/right 數字）。
 *
 * 值得記錄的反直覺結果：如果改用「near-source band 的 Laplacian 粗糙度」
 * 當指標，hard 模式數字反而看起來最乾淨（最低）。原因不是 hard 真的
 * 沒有扭曲，而是它把那個區域強制覆寫成平滑的 sin()，把本來會出現的
 * 複雜疊加波形直接抹掉了——「看起來平滑」跟「物理正確」是兩件事，這裡
 * 「粗糙度」單一指標會誤導判斷，必須搭配 transmission 這種直接量測。
 *
 * kernel 寬度（rowReach）不是問題的主因：縮窄 hard source 的垂直
 * kernel（5列→3列→單列＋內插）只讓 throughWall/incident 比值從 0.35
 * 略升到 0.42~0.53，離 soft/velocity 的 ~1.0 還差得遠；velocity 模式
 * 本身在三種 kernel 寬度下 transmission 比值都接近 1（0.97~1.04），
 * 表示問題主因是「覆寫 vs 疊加」這個機制本身，不是 kernel 多寬。
 *
 * gain 校正（見 experiments/calibrate-line-source.mjs）：對著無反射板、
 * 遠場探針量測、用 hard source 自己實際達到的遠場振幅當校正目標（不是
 * 直接假設等於 cfg.amplitude——hard 在這組參數下遠場只達到約 90% of
 * cfg.amplitude）。soft gain≈0.0057、velocity gain≈0.1024（這組數字是在
 * frequency=2.5Hz／waveSpeed=0.075m/s 下校正的），兩者都在
 * ±0.5% 內收斂，驗證了 next += forcing／current += velocity nudge 這兩種
 * 形式對 gain 是線性響應（符合線性波動方程本身的預期）。
 *
 * fdtd-149 更新：接進正式 three-demo 時發現 Line Source 的正式預設其實
 * 是 waveSpeed=0.060m/s（不是點波源的 0.075），拿原本的 velocity
 * gain=0.1024 直接套用會偏大約 17.5%（0.075→0.060 時，同樣 gain 下振幅
 * 從 target 的 100% 變成 117.5%，見 experiments 目錄外的即時校正腳本，
 * gain 對 waveSpeed 不是常數，這點在上面的校正紀錄已經提醒過）。已經
 * 針對 frequency=2.5Hz／waveSpeed=0.060m/s（正式預設）重新校正，新的
 * LINE_SOURCE_GAIN.velocity = 0.0872。滑桿調開頻率／波速之後這個係數
 * 理論上還是會有一點漂移，目前沒有做成隨頻率/波速連動的公式，先用
 * 這組校正在預設值附近夠準，如果之後要正式採用、且老師常用的頻率/
 * 波速範圍離預設值很遠，可能要再校一次或做成公式。
 *
 * 目前結論（尚未正式決定）：velocity 模式在這輪測試中全面優於 soft
 * （遠場更均勻、gain 校正對空間位置更不敏感）與 hard（transmission
 * 乾淨很多），是目前傾向的候選，但預設值暫時保持 'hard' 不動，等
 * Review 後再決定要不要切換。完整數據見 experiments/out/*.json 與
 * *.log，圖片快照見 experiments/out/snapshot_*.png。
 *
 * Boundary / Obstacle Mask 架構（Plane Reflection Sprint 新增）：
 *
 * 這是一個通用架構，不是只服務 Plane Reflection 的專用邏輯。
 * `this._boundaryFeatures` 是一個描述清單（目前只會有一個 plane 項目，
 * 但資料結構本身沒有限制成只能放一種），`_buildObstacleMask()` 遍歷這個
 * 清單，把每個 feature 的幾何「畫」進同一份 `this._obstacleMask`
 * （Uint8Array，跟 sim 網格一樣大，1=邊界格點）。之後 Slit / Obstacle
 * 要加入時，是在 `_buildObstacleMask()` 裡多一個 `else if (feature.type
 * === 'slit')` 呼叫對應的 rasterize 函式，共用同一份 mask 跟同一個套用
 * 位置——`_stepFDTD()` 裡永遠只有一行 `if (_obstacleMask[idx]) v = 0;`，
 * 不會因為邊界種類變多而在更新迴圈裡累積特判分支。
 *
 * 邊界條件：Plane Reflector 用 **Dirichlet（固定 u=0）**，反射波相位
 * 會反轉。這輪的決策紀錄（曾經來回改過，記清楚避免以後重蹈覆轍）：
 *
 *   1. 最早版本：Dirichlet（MVP，先求角度對），已知代價是反射波反相。
 *   2. 後來認為 Dirichlet 物理上不夠精確（真實剛性牆阻止的是法向水流，
 *      不是把高度釘死為 0），改成 Neumann（鏡射取樣），反射波不反相，
 *      用簡化 1D 模型跟駐波波腹/波節量測都驗證過公式本身正確。
 *   3. 但實際套進點波源＋角度反射板的教學情境後，老師回報「反射直接
 *      崩潰，沒有反射發生，直接穿透」——實測發現 Neumann 版本在這個
 *      情境下產生的干涉圖樣遠比 Dirichlet 不明顯（雖然沒有到完全是 0，
 *      但教學現場看起來就是「感覺不到反射」）。教學效果最高優先，
 *      這輪改回 Dirichlet。
 *
 * 如果之後想再挑戰 Neumann，記得先解決「物理上更精確但教學上更不
 * 明顯」這個根本張力，不是單純的實作 bug——不要重複做同樣的嘗試。
 *
 * 反射板幾何全程在 WaveField 2D 座標（indexToWorld 那一套）計算：
 * 反射板定義成「通過水槽中心、跟水平方向夾角 θ 的無限直線」，跟可視
 * 水槽的四個邊界求交得到兩個端點，端點必定落在可視水槽邊界上（因為
 * 求交對象就是邊界本身），不是固定長度的棒子再旋轉。不使用 Three.js
 * rotation / Vector3 作為物理幾何來源，render 層只是照這兩個端點畫線。
 *
 * Source Injection 修正紀錄（維持前一版的修正，這裡沒有再動）：
 * 原本的 additive soft source（current[idx] += amplitude*sin(...)*weight）
 * 把 amplitude 當成「每個 substep 的位移增量」，注入量隨 fixedDt（數值實作
 * 細節）綁死，導致穩態振幅不管怎麼調 sponge 都堆積到 0.2 以上。已改成
 * prescribed displacement（hard source），細節見 _injectSource()。
 *
 * Expanded Domain / Invisible Padding 架構（這一版的重點）：
 *
 * 過去兩版 sponge（乘位移係數 / 速度阻尼）都遇到同一個根本矛盾：
 * 吸收帶要嘛太窄沒效果、要嘛夠寬但佔用可視水槽面積，兩者在「可視水槽只有
 * 0.33m」這個限制下互相拉扯，尤其波源離其中一面牆只有 0.035m，吸收帶
 * 稍微加寬就會整個蓋過去，造成近波源不對稱。
 *
 * 這一版換個角度解決：FDTD 實際計算的網格比老師看到的水槽大一圈
 * （每邊多 paddingMeters，預設 0.12m ≈ 46 格，涵蓋一般設定下超過 1.5 個
 * 波長），這一圈老師完全看不到。這個值原本是 0.08m，這輪因為「加強水槽
 * 吸收」的教學需求調高——實測發現加大 sigmaMax（貼牆處阻尼強度）反而讓
 * 殘留反射略為變差（0.12→0.5 時，脈衝打一次牆的殘留從 0.52% 升到
 * 0.85%），真正有效的槓桿是加大 padding 深度本身（0.08m→0.15m 時殘留從
 * 0.52% 降到 0.27%），所以只調 paddingMeters，沒有跟著調高 sigmaMax。
 * 吸收（sigma 阻尼）只發生在這一圈看不到的
 * padding 裡，可視水槽內部 sigma 恆為 0——也就是「可視範圍＝完全乾淨的
 * 無阻尼波動方程」「看不到的 padding＝真正的吸收層」，兩個需求不再互相
 * 拉扯，因為它們現在對應到網格上不同的區域，不是同一塊地方硬要兩者兼顧。
 *
 * 這個架構還有一個好處：波源（包含 Line Source 的造波器長度）可以放心
 * 貼近可視水槽邊界，不用擔心跟吸收帶產生交互作用——因為吸收帶完全長在
 * 可視範圍「外面」，波源再怎麼靠近可視邊界，都不會進到吸收帶的範圍內。
 *
 * 座標系統：
 *   - 對外（indexToWorld、sourceConfig 的 x/y、sampleHeight 的 x/y）一律
 *     維持「可視水槽座標」，跟 expanded domain 完全無關，呼叫端不需要
 *     知道 padding 存在。
 *   - 內部 current/previous/next 陣列大小是 simGridSizeX × simGridSizeY
 *     （= 可視 gridSize + 2×paddingCells），所有 FDTD 運算都在這個較大的
 *     陣列上進行。
 *   - this.heights 不再是 current 的參考，而是獨立的
 *     Float32Array(gridSizeX×gridSizeY)，每次 update() 結束後從 current
 *     裁切中央可視區複製過去。render 層讀到的永遠是裁切後、大小固定的
 *     可視資料，跟 expanded domain 的存在與否無關。
 *
 * 吸收帶寬度直接等於 paddingCells（見 _buildDampingMap）：可視水槽邊界
 * 那一格 sigma 恰好是 0，往外每一格逐漸增強，最外圈 1 格是硬牆。
 * 這樣可視範圍保證完全不受 sponge 影響，硬牆又離可視邊界有一整段
 * padding 的緩衝距離。
 *
 * 已知限制：波源離某一面可視牆很近這件事本身沒有改變，但因為現在牆
 * （硬牆＋sponge）離可視邊界還有 paddingMeters 這麼遠，波源到「真正邊界」
 * 的距離變成 0.035 + paddingMeters（例如 0.095m），比原本的 0.035m 寬鬆
 * 非常多，近波源不對稱應該會大幅改善，但極端滑桿設定（低頻＋高波速，
 * 波長逼近或超過 paddingMeters）下吸收效果會變差，這是物理上必然的
 * trade-off，不是實作疏漏。
 *
 * 效能：simGridSize 比 visible grid 大，substep 運算量隨面積增加
 * （128×128 padding 0.06m 大約變成 174×174，運算量約 1.8 倍），
 * 實測 CPU 時間見 getStats().stepMs，需要在 Review 時確認仍然流暢。
 *
 * 全域安全網（SAFETY_DAMPING_PER_SUBSTEP）維持不變：真正的物理吸收
 * 完全由上述 sigma 機制負責，這個值只是防止意外參數組合造成數值發散的
 * 最後一道保險，正常操作範圍內感覺不到。
 */

/** 極小的全域數值保險，跟 sponge 是兩件事，見上方說明。 */
const SAFETY_DAMPING_PER_SUBSTEP = 0.999998;

/**
 * 實驗性開關（2026-07，Line Source hard-source 扭曲反射場調查）：
 * Line Source 的 injection 模式，目前僅供內部 A/B/C 比較測試使用，
 * 尚未接上 UI，也尚未正式決定採用哪一種。Point / Double Source
 * 不受這個常數影響，永遠維持原本的 prescribed displacement（hard）。
 *
 *   'hard'     — 現行版本，prescribed displacement，每個 substep 把
 *                 current/previous 依 weight 強制往目標值拉（見
 *                 _injectSource() 的 hard 分支）。已知代價：反射波
 *                 通過造波器區域時，那些格點的「歷史」會被覆寫，
 *                 這是這輪調查的起點。
 *   'soft'     — additive forcing，加在 next（PDE 的 forcing term
 *                 型式：next += gain*amplitude*sin(...)*weight），
 *                 不覆寫任何既有狀態，反射波可以跟注入的波自由疊加
 *                 通過。gain 需要重新校正（見 LINE_SOURCE_GAIN）。
 *   'velocity' — velocity-consistent nudge，加在 current（模擬造波器
 *                 用速度而非位移驅動水面：current += gain*amplitude*
 *                 omega*cos(...)*fixedDt*weight），同樣不覆寫既有狀態。
 *
 * 兩者都不動 previous，讓 leapfrog 差分自然把這個增量詮釋成局部
 * 動量/位移擾動，而不是「這個格點現在應該長怎樣」的絕對宣告。
 */
const LINE_SOURCE_INJECTION_MODE = 'hard';

/**
 * 'analytic' 模式（2026-11-07，解決「線波源平面波靠兩側被側邊吸收帶拉彎、
 * 看起來像邊緣反射干擾」）：入射平面波不再用網格硬源打出來，而是整個
 * sim 網格每一點都用解析式 u_inc(y, t) = A·g(t − (y − y₀)/c) 直接給值
 * （Total-field / Scattered-field 的想法）。FDTD 只算「散射場」u_s＝
 * 反射板、分界線、狹縫、障礙物造成的部分：
 *   - 無阻尼、無障礙的區域：u_s 的方程跟原本一模一樣，入射波根本不進
 *     迴圈（所以沒有障礙物時 u_s ≡ 0，畫面就是完美平面波）。
 *   - 障礙物格（Dirichlet，總場 u = 0）：u_s = −u_inc。
 *   - 折射區（波速 c ≠ c₀）：多一項 (c² − c₀²)·∇²u_inc 當 forcing。
 *   - 四邊的吸收帶只吸散射場，入射波在側邊完全不受影響，波前不會被拉彎。
 * 畫面（heights）＝裁切出來的 u_s ＋ 可視列的 u_inc。
 * 解析波用的是這個差分格式自己的數值相速度（見 _numericalPhaseSpeed()），
 * 這樣連續波在均勻介質裡剛好是離散方程的精確解，障礙物邊界不會因為
 * 相速度差一點點而多出假散射。
 * 波源停止／恢復、脈衝「點發」都保留：停止後已經射出去的波照樣往前走
 * （用發射時刻 t_e = t − (y − y₀)/c 判斷那一段有沒有在發射）。
 */

/**
 * soft / velocity 模式的振幅校正係數，由 experiments/calibrate-line-source.mjs
 * 對著「無反射板、連續波、遠場探針」跑二分搜尋校正，目標是讓穩態波峰
 * 振幅跟 hard source 的實際遠場振幅（不是 cfg.amplitude 本身，兩者不
 * 完全相等，見報告）對齊。目前數值是在 frequency=2.5Hz、waveSpeed=0.075、
 * amplitude=0.002、128×128 網格下校正出來的，換一組滑桿參數理論上會
 * 有些微飄移（見報告「校正的線性度」小節），暫時先用固定係數。
 */
const LINE_SOURCE_GAIN = {
  soft: 0.0057,
  velocity: 0.0872,
};

/** 標準 smoothstep，回傳 0~1 之間的平滑過渡值（跟舊 AbsorbingBoundary 用的是同一個函式）。 */
function smoothstep(edge0, edge1, value) {
  const t = Math.min(1, Math.max(0, (value - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

export class FDTDWaveField {
  constructor({
    gridSizeX = 128,
    gridSizeY = 128,
    domainWidth = 0.33,
    domainHeight = 0.33,
    waveSpeed = 0.075,
    fixedDt = 1 / 240,
    maxSubstepsPerFrame = 8,
    paddingMeters = 0.12, // 可視水槽外圈看不到的吸收緩衝帶寬度，見檔案開頭說明
    sigmaMax = 0.12, // 貼著「真正邊界」處的最大阻尼強度，建議範圍 0.08~0.18
    rampExponent = 3, // 阻尼曲線的次方數，數字越大，padding 內側越乾淨
    // ---- 實驗性：Line Source injection 比較（見檔案開頭常數說明） ----
    lineSourceInjectionMode = LINE_SOURCE_INJECTION_MODE, // 'hard' | 'soft' | 'velocity'
    lineSourceGain = LINE_SOURCE_GAIN, // { soft, velocity }
    lineSourceRowReach = 2, // 垂直 kernel 半徑：2=5列 Gaussian（現行），1=3列，0=單列+sub-grid 內插
    // ---- fdtd-150：Reflection 邊界條件實驗（見檔案開頭 Neumann Ghost 說明） ----
    reflectionBoundaryMode = 'legacy', // 'legacy'（Dirichlet，現行）| 'neumannGhost'（實驗性）
    // ---- fdtd-150：Refraction 求解器實驗（見 _buildFluxFaceCoefficients 說明） ----
    refractionSolverMode = 'legacy', // 'legacy' | 'fluxHarmonic' | 'fluxArithmetic'
  } = {}) {
    // ---- 可視水槽（對外契約，render 層看到的一切都是這個大小） ----
    this.gridSizeX = gridSizeX;
    this.gridSizeY = gridSizeY;
    this.domainWidth = domainWidth;
    this.domainHeight = domainHeight;

    this.dx = domainWidth / (gridSizeX - 1);
    this.dy = domainHeight / (gridSizeY - 1);

    this.waveSpeed = waveSpeed;
    this.fixedDt = fixedDt;
    this.maxSubstepsPerFrame = maxSubstepsPerFrame;
    this.sigmaMax = sigmaMax;
    this.rampExponent = rampExponent;

    // ---- Expanded simulation domain（內部，看不到） ----
    this.paddingMeters = paddingMeters;
    this.paddingCellsX = Math.max(1, Math.round(paddingMeters / this.dx));
    this.paddingCellsY = Math.max(1, Math.round(paddingMeters / this.dy));

    this.simGridSizeX = gridSizeX + 2 * this.paddingCellsX;
    this.simGridSizeY = gridSizeY + 2 * this.paddingCellsY;
    this.simDomainWidth = (this.simGridSizeX - 1) * this.dx;
    this.simDomainHeight = (this.simGridSizeY - 1) * this.dy;

    // 可視水槽在 sim 網格裡的左下角 offset（格數）
    this.visibleOffsetI = this.paddingCellsX;
    this.visibleOffsetJ = this.paddingCellsY;

    // sponge 寬度＝padding 本身（見檔案開頭說明），不再是獨立可調的公尺數。
    // 保留 setBoundaryWidth() 是為了介面相容，語意改成「padding 內實際用來
    // 阻尼的格數」，預設用滿整個 padding。
    this.activeSpongeWidthCells = Math.min(this.paddingCellsX, this.paddingCellsY);

    const simN = this.simGridSizeX * this.simGridSizeY;
    this.current = new Float32Array(simN);
    this.previous = new Float32Array(simN);
    this.next = new Float32Array(simN);

    // render 層只認 heights：固定大小＝可視水槽，跟 expanded domain 無關。
    // 不再是 current 的參考，而是每次 update() 結束後裁切複製出來的獨立陣列。
    this.heights = new Float32Array(gridSizeX * gridSizeY);

    this.time = 0;
    this._accumulator = 0;

    this.sourceConfig = null;
    this._sourceKernel = null; // {idx, weight} 清單，idx 是 SIM 網格座標
    this.lineSourceActiveRange = null; // { activeXMin, activeXMax, minDistance }，只有 Line Source 會設定，見 _computeLineSourceActiveRange()

    // 波源時間模式（見 setSourceMode()）：預設連續模式，行為與過去完全一致。
    this._sourceMode = 'continuous';
    this._pulseCount = 3;
    this._pulseGap = 1.0;

    // 實驗性：Line Source injection 模式（見檔案開頭常數說明）。預設值
    // 等於現行正式行為，除非呼叫端主動傳參數或呼叫 setLineSourceInjectionMode()，
    // 否則跟修改前逐位元一致。Point / Double 不讀這幾個欄位。
    this._lineSourceInjectionMode = lineSourceInjectionMode;
    this._lineSourceGain = { ...LINE_SOURCE_GAIN, ...lineSourceGain };
    this._lineSourceRowReach = lineSourceRowReach;

    // ---- 'analytic' 平面波模式的狀態（見檔案開頭說明）----
    this._incActive = false;                 // 這個 substep 要不要把入射波算進迴圈
    this._incNow = new Float32Array(this.simGridSizeY);   // u_inc(y_j, t)
    this._incNext = new Float32Array(this.simGridSizeY);  // u_inc(y_j, t+dt)：障礙物格用
    this._incPrev = new Float32Array(this.simGridSizeY);  // u_inc(y_j, t−dt)：背景場 forcing 用
    // 折射區的「背景場」（透射波／WKB），見 _buildBackgroundTables()；_fNow 是每格的 forcing
    this._bg = null; this._bgDirty = true;
    this._fNow = new Float32Array(this.simGridSizeX * this.simGridSizeY);
    this._lapInc = new Float32Array(this.simGridSizeY);   // 入射波的離散 ∇²（只跟 y 有關）
    this._emitIntervals = null;              // 連續模式：[{on, off}] 發射時段（停止／恢復用）
    this._emitOn = null;                     // 上一個 substep 看到的 enabled 狀態
    this._pulseStarts = null;                // 脈衝模式：每次「點發」的起始時刻

    // fdtd-150：Reflection 邊界條件模式，見檔案開頭「Neumann Ghost
    // Reflection」說明。ghost cell 資料在 setPlaneReflector() 時預先算好，
    // runtime（_stepFDTD_neumannGhost）只做陣列查表，不做幾何計算。
    this._reflectionBoundaryMode = reflectionBoundaryMode;
    this._ghostCount = 0;
    this._ghostIdx = new Int32Array(0);
    this._ghostFluidIdx = new Int32Array(0); // 每個 ghost 4 個，flatten 儲存
    this._ghostWeight = new Float32Array(0);

    // fdtd-150：Refraction 求解器模式，見 _buildFluxFaceCoefficients()。
    this._refractionSolverMode = refractionSolverMode;

    this.lastSubsteps = 0;
    this.lastStepMs = 0;

    // ---- Boundary / Obstacle Mask（通用架構，Plane Reflector 只是第一個使用者）----
    // 之後 Slit / Obstacle 都會是 this._boundaryFeatures 裡的另一種 type，
    // 共用同一份 _obstacleMask 跟 _stepFDTD() 裡同一行判斷式，不要為每種
    // 邊界型態各自在 _stepFDTD() 裡開一個特判分支。見檔案開頭「Boundary /
    // Obstacle Mask 架構」說明。這裡要先於 _buildDampingMap() 初始化，
    // 因為導波側壁的吸收現在是在 _buildDampingMap() 裡處理，會讀取
    // this._boundaryFeatures，順序反過來會出錯。
    this._boundaryFeatures = []; // [{ type: 'plane', angleDeg, anchorX, anchorY }, ...]（未來 Slit/Obstacle 也會加進這裡）
    this._obstacleMask = null; // Uint8Array，跟 sim 網格一樣大，1=邊界/障礙物格點（目前只有 Plane Reflector）
    this.planeReflectorEndpoints = null; // 供 render 層畫線用的可視水槽座標端點，沒有反射板時是 null
    this.diffractionSlitEndpoints = null; // 供 render 層畫擋板用的可視水槽座標端點，沒有狹縫時是 null

    // ---- Refraction / Wave Speed Zone ----
    // cField：逐格點波速（Float32Array，跟 sim 網格一樣大），預設整片
    // 都是 this.waveSpeed，跟原本「全域一個純量波速」完全等價。開啟
    // Refraction 之後，Zone 範圍內的格點會改成 waveSpeed*speedRatio。
    // _alphaField 是 cField 換算成 _stepFDTD() 直接查表用的 (c*dt/dx)^2，
    // 每次 cField 改變都要重新算一次 _alphaField，不是每個 substep 都算。
    this._refractionZone = null; // { angleDeg, anchorX, anchorY, width, speedRatio } 或 null（關閉）
    this.refractionZoneEndpoints = null; // 供 render 層畫板用的可視水槽座標端點，關閉時是 null
    this.refractionZoneNormal = null; // { x, y }，供 render 層建立 clipping plane 用
    this.refractionZoneAnchor = null; // { x, y }
    this.cField = null;
    this._alphaField = null;

    this._dampingMap = null; // 跟 sim 網格一樣大
    this._buildDampingMap();
    this._buildObstacleMask();
    this._buildCField();
  }

  // ---------------------------------------------------------------------
  // 座標轉換：對外一律是「可視水槽座標」，內部才轉換成 sim 網格座標
  // ---------------------------------------------------------------------

  getDomainHalfExtents() {
    return { halfWidth: this.domainWidth / 2, halfHeight: this.domainHeight / 2 };
  }

  /** 可視網格 index (i,j) → 世界座標。跟 expanded domain 無關，行為與過去完全一致。 */
  indexToWorld(i, j) {
    const x = -this.domainWidth / 2 + i * this.dx;
    const y = -this.domainHeight / 2 + j * this.dy;
    return { x, y };
  }

  /** 世界座標 → 可視網格的連續座標（非整數），供 sampleHeight 使用。 */
  _worldToVisibleGrid(x, y) {
    const fi = (x + this.domainWidth / 2) / this.dx;
    const fj = (y + this.domainHeight / 2) / this.dy;
    return { fi, fj };
  }

  /**
   * 世界座標（可視水槽座標系）→ SIM 網格的連續座標。
   * 就是可視網格座標再加上 padding 的格數 offset。
   */
  _worldToSimGrid(x, y) {
    const { fi, fj } = this._worldToVisibleGrid(x, y);
    return { fi: fi + this.visibleOffsetI, fj: fj + this.visibleOffsetJ };
  }

  // ---------------------------------------------------------------------
  // Source 設定
  // ---------------------------------------------------------------------

  /**
   * 設定波源。目前支援：
   *   { type: 'point', x, y, frequency, waveSpeed?, amplitude, phase?, startTime?, enabled? }
   *   { type: 'line',  y, xMin, xMax, frequency, waveSpeed?, amplitude, phase?, startTime?, enabled? }
   *   { type: 'double', y, n, frequency, waveSpeed?, amplitude, reversed?, phase?, startTime?, enabled? }
   * x, y（以及 line 的 xMin/xMax）一律是可視水槽座標，跟過去完全一樣，
   * 呼叫端不需要知道 padding 存在。double 的 n 是「離中心格數」（格點單位，
   * 不是公尺），見 _buildDoubleKernel() 說明，這是為了保證格線對稱。
   * waveSpeed 若提供，會覆寫這個 field 的全域波速（維持跟舊 UI 一致的操作感：
   * 教師調整的是「這個波源的波速」，實務上就是介質波速）。
   */
  /**
   * fdtd-163：修正「連續波停止/恢復只能用一次」的根因——`setSourceConfig()`
   * 原本是整個物件直接換新（`{...config}`），任何呼叫端（切換波源類型、
   * 調整線波源長度/位移……到處都有，見 three-demo/main.js 裡好幾個
   * `field.setSourceConfig({...})` 呼叫點）都不會帶 `enabled`／
   * `startTime` 這兩個欄位，換新之後這兩個值會變回 `undefined`——
   * `undefined !== false`，所以 `enabled` 被悄悄復原成「開啟」，
   * `startTime` 被悄悄復原成 0，等於使用者按過的「停止波源」／
   * 「點發」都被蓋掉，不需要使用者做任何操作，只要有任何一次
   * `setSourceConfig()` 被呼叫到就會發生。原本設計是靠 UI 層在每次
   * reset 後手動重新套用（`_resetPhysicsAndReplay()` 裡的
   * `field.setSourceEnabled(_sourceEnabled)`），但只要有任何一個
   * 呼叫點忘記配對，或呼叫順序不對，就會出現「用一次就失效」的狀況
   * ——不用逐一排查、修正每個呼叫點，直接讓 `setSourceConfig()` 自己
   * 保留這兩個欄位（除非新 config 有明確指定），從根本上讓這整類
   * 「換新配置時忘記保留狀態」的問題不會發生。
   */
  setSourceConfig(config) {
    const prevEnabled = this.sourceConfig ? this.sourceConfig.enabled : undefined;
    const prevStartTime = this.sourceConfig ? this.sourceConfig.startTime : undefined;
    this.sourceConfig = config ? { ...config } : null;
    if (this.sourceConfig) {
      if (this.sourceConfig.enabled === undefined && prevEnabled !== undefined) {
        this.sourceConfig.enabled = prevEnabled;
      }
      if (this.sourceConfig.startTime === undefined && prevStartTime !== undefined) {
        this.sourceConfig.startTime = prevStartTime;
      }
      if (this.sourceConfig.waveSpeed != null) {
        this.waveSpeed = this.sourceConfig.waveSpeed;
      }
    }
    this._buildSourceKernel();
    // analytic 平面波的「板子背面吸收」跟板子位置綁在一起，波源換了就重建阻尼表
    this._bgDirty = true;
    const wasBack = this._dampingHasBack, isBack = !!(this.sourceConfig && this.sourceConfig.type === 'line' && this._lineSourceInjectionMode === 'analytic');
    if (isBack || wasBack) { this._dampingHasBack = isBack; if (this._dampingMap) this._buildDampingMap(); }
  }

  setFrequency(v) {
    if (this.sourceConfig) this.sourceConfig.frequency = v;
    this._bgDirty = true;
  }

  setAmplitude(v) {
    if (this.sourceConfig) this.sourceConfig.amplitude = v;
    this._bgDirty = true;
  }

  setWaveSpeed(v) {
    this.waveSpeed = v;
    if (this.sourceConfig) this.sourceConfig.waveSpeed = v;
    this._buildCField(); // Zone 內外都是用 this.waveSpeed 換算，基準速度變了要重建
  }

  /**
   * damping 對應舊 UI 的「damping」滑桿，目前仍未套用物理效果，開放問題
   * 說明維持不變：舊 analytic 模型的 damping 是波源自帶的距離衰減，跟
   * FDTD 波動方程本身的擴散不是同一件事，故意先不用猜測的方式接上去。
   */
  setDamping(v) {
    if (this.sourceConfig) this.sourceConfig.damping = v;
  }

  /**
   * Double Source 專用：切換同相／反相。跟正式 UI 行為一致——反相是右側
   * amplitude 變成 -amplitude，左側維持不變（見 _buildDoubleKernel()）。
   * 呼叫端切換這個之後應該自行 reset()，避免舊相位的波場殘留跟新相位疊在一起。
   */
  setDoubleReversed(reversed) {
    if (this.sourceConfig) this.sourceConfig.reversed = reversed;
    this._buildSourceKernel();
  }

  /**
   * 介面相容用：語意變成「padding 內實際拿來做阻尼的格數上限」，
   * 不會讓吸收帶跑到可視水槽裡面（clamp 在 [1, min(paddingCellsX,paddingCellsY)]）。
   * width 仍然吃公尺數，內部換算成格數。
   */
  setBoundaryWidth(widthMeters) {
    const cells = Math.round(widthMeters / this.dx);
    const maxCells = Math.min(this.paddingCellsX, this.paddingCellsY);
    this.activeSpongeWidthCells = Math.min(maxCells, Math.max(1, cells));
    this._buildDampingMap();
  }

  setSigmaMax(v) {
    this.sigmaMax = v;
    this._buildDampingMap();
  }

  // ---------------------------------------------------------------------
  // Boundary / Obstacle Mask（通用架構，見檔案開頭說明）
  // ---------------------------------------------------------------------

  /**
   * 開關／設定平面反射板。angleDeg 是反射面跟水平方向（x 軸）的夾角，
   * anchorY 是反射線通過的錨點（可視水槽座標，y 方向）。
   *
   * 預設 anchorY 是正值（+domainHeight/6），對應畫面視覺上的下方 1/3——
   * 這點特別記錄一下正負號是怎麼推出來的，因為上一版用負值反而跑到
   * 畫面上方，是這輪修正的項目之一：
   *
   *   - WaveField y → Three.js z，全程沒有翻轉（indexToWorld/主水面網格/
   *     這裡都是同一個方向）。
   *   - 俯視鏡頭（SceneManager 的 top snap，azimuth=0）用球座標定位：
   *     camera.position = target + d*(sin(p)sin(a), cos(p), sin(p)cos(a))，
   *     camera.up 是 Three.js 預設的 (0,1,0)，lookAt 用標準的
   *     z=normalize(eye-target), x=up×z, y=z×x 建構相機基底。代入
   *     azimuth=0、polar≈0（俯視）算出來，相機的「螢幕上方」方向
   *     對應到世界座標的 -Z 方向。
   *   - 也就是說：世界 +Z（＝ WaveField +y）在俯視鏡頭下是「螢幕下方」，
   *     世界 -Z（＝ WaveField -y）是「螢幕上方」。
   *   - 所以 anchorY 要用「正值」才會讓反射板出現在螢幕下方——上一版
   *     寫成負值，等於推到螢幕上方，剛好跟需求相反。
   *
   * 物理算法本身沒有變，只是把原本寫死的「線必過原點」推廣成「線過
   * 任意錨點」，enabled=false 時清空 boundaryFeatures，mask 整個歸零，
   * 等同沒有這個功能。
   */
  setPlaneReflector({ enabled = false, angleDeg = 45, anchorY = this.domainHeight / 6 } = {}) {
    // 用「濾掉舊的同類型、再視需要加回一個新的」取代整批清空 _boundaryFeatures，
    // 這樣才能跟 Line Guide Walls（或未來的 Slit/Obstacle）同時存在——上一版
    // 直接整批覆蓋，等於一啟用反射就會把其他 feature 一起清空，不符合「多種
    // boundary feature 共用同一份清單」的通用架構原意。
    this._boundaryFeatures = this._boundaryFeatures.filter((f) => f.type !== 'plane');
    if (enabled) this._boundaryFeatures.push({ type: 'plane', angleDeg, anchorX: 0, anchorY });
    this._buildObstacleMask();
    // fdtd-150：反射板幾何變了，Neumann ghost cell 的 mirror 對應也要
    // 重算——這是 setPlaneReflector() 唯一該做幾何計算的時機，
    // _stepFDTD_neumannGhost() 每個 substep 只查表，不重算。永遠都建
    // （不管目前是不是 neumannGhost 模式），這樣切換模式不用另外觸發
    // 重建，且反射板本身很短（O(反射板長度)，不是 O(整個網格)），成本可忽略。
    this._buildReflectionGhostCells();
    // 反射板幾何變了，Line Source 的 active range（見 _computeLineSourceActiveRange）
    // 要跟著重算，不然舊的 kernel 可能還跨在新反射板的位置上。Point/Double
    // 不受影響，_buildSourceKernel() 內部會依 sourceConfig.type 分派。
    if (this.sourceConfig) this._buildSourceKernel();
  }

  /**
   * 依 this._boundaryFeatures 清單重建 this._obstacleMask（Dirichlet 型態
   * 的邊界：Plane Reflector，以及 Diffraction 擋板最後那一格硬牆——
   * 漸變阻尼的部分不在這裡，那是 sigma 阻尼型態，在 _buildDampingMap()
   * 裡處理，見 _rasterizeDiffractionDamping() 的說明）。
   * 未來加其他 Dirichlet 型態的障礙物時，在這裡多一個 else if 呼叫對應
   * 的 rasterize 方法即可，_stepFDTD() 完全不用改。
   */
  _buildObstacleMask() {
    const mask = new Uint8Array(this.simGridSizeX * this.simGridSizeY);
    this.planeReflectorEndpoints = null;

    for (const feature of this._boundaryFeatures) {
      if (feature.type === 'plane') {
        this._rasterizePlane(mask, feature.angleDeg, feature.anchorX, feature.anchorY);
      } else if (feature.type === 'slit') {
        this._rasterizeDiffractionHardWall(mask, feature);
      }
    }

    this._obstacleMask = mask;

    // 額外裁出「可視水槽網格」版本的障礙物遮罩，給投影板
    // （ProjectionBoard）用來排除反射板本身佔用的格點，強制顯示平衡
    // 灰色，不受高度公式影響——Dirichlet 邊界下牆格點高度本來就固定
    // 是 0，套進亮度公式自然也會是平衡灰色，這裡是多一層保險，不是
    // 必要條件，但留著沒有壞處。
    if (!this.visibleObstacleMask || this.visibleObstacleMask.length !== this.gridSizeX * this.gridSizeY) {
      this.visibleObstacleMask = new Uint8Array(this.gridSizeX * this.gridSizeY);
    } else {
      this.visibleObstacleMask.fill(0);
    }
    for (let j = 0; j < this.gridSizeY; j++) {
      const simRow = (j + this.visibleOffsetJ) * this.simGridSizeX + this.visibleOffsetI;
      const visRow = j * this.gridSizeX;
      for (let i = 0; i < this.gridSizeX; i++) {
        this.visibleObstacleMask[visRow + i] = mask[simRow + i];
      }
    }
  }

  /**
   * 計算反射板兩個端點：通過錨點 (anchorX, anchorY)、角度 angleDeg（跟
   * 水平方向/x軸的夾角）的無限直線，跟指定邊界（x=±halfW, y=±halfH）
   * 求交。全程在 WaveField 2D 座標計算，不經過 Three.js 的向量/旋轉 API。
   *
   * halfW/halfH 是外部傳入的邊界半寬高，不是寫死可視水槽——這樣同一個
   * 函式可以拿來算「真正物理端點」（傳 Expanded Domain 的半寬高）跟
   * 「render 端點」（傳可視水槽的半寬高），兩者共用同一套幾何邏輯，
   * 不用寫兩份。呼叫端見 _rasterizePlane()。
   *
   * 錨點不一定在中心（見 setPlaneReflector 的 anchorY 預設值說明），
   * 所以不能再用「線過原點、正負對稱各一個交點」的捷徑，改成一般化：
   * 檢查 4 個邊界候選交點，篩出落在邊界範圍內的，取 t 最小跟最大的
   * 兩個當作實際端點（錨點在矩形內部時，恰好會有 2 個有效交點）。
   */
  _computePlaneReflectorEndpoints(angleDeg, anchorX, anchorY, halfW, halfH) {
    const rad = (angleDeg * Math.PI) / 180;
    const dirX = Math.cos(rad);
    const dirY = Math.sin(rad);
    const EPS = 1e-9;
    const BOUND_TOL = 1e-6;

    const candidates = [];
    if (Math.abs(dirX) > EPS) {
      for (const sx of [1, -1]) {
        const t = (sx * halfW - anchorX) / dirX;
        const y = anchorY + t * dirY;
        if (y >= -halfH - BOUND_TOL && y <= halfH + BOUND_TOL) candidates.push(t);
      }
    }
    if (Math.abs(dirY) > EPS) {
      for (const sy of [1, -1]) {
        const t = (sy * halfH - anchorY) / dirY;
        const x = anchorX + t * dirX;
        if (x >= -halfW - BOUND_TOL && x <= halfW + BOUND_TOL) candidates.push(t);
      }
    }

    if (candidates.length === 0) {
      // 理論上錨點在矩形內部就一定會有交點；沒有的話代表錨點在矩形外，
      // 防禦性地回傳一個退化的零長度線段，避免整個計算掛掉。
      return { p1: { x: anchorX, y: anchorY }, p2: { x: anchorX, y: anchorY } };
    }

    const tMin = Math.min(...candidates);
    const tMax = Math.max(...candidates);

    return {
      p1: { x: anchorX + tMin * dirX, y: anchorY + tMin * dirY },
      p2: { x: anchorX + tMax * dirX, y: anchorY + tMax * dirY },
    };
  }

  /**
   * 把反射板端點之間的線段畫進 mask（1=邊界格點）。取樣密度約半格
   * （dx/2），確保沿線的格點路徑連續、沒有縫隙讓波「漏」過去。
   *
   * 重要細節：斜角度（非 0°/45°/90°）的直線，如果每個取樣點只標記
   * 「最近的單一格點」，相鄰兩個取樣點對應的格點有時只會是「對角相鄰」
   * （只共用一個角，不共用邊）——FDTD 的 5 點差分只看上下左右，對角
   * 相鄰的縫隙會直接漏波過去，反射訊號因此變得很微弱。修正方式：
   * 每個取樣點改成標記它周圍的 2×2 格點（floor(fi)/floor(fi)+1 ×
   * floor(fj)/floor(fj)+1），這樣連續取樣點對應的 2×2 區塊一定會有
   * 邊相鄰的重疊，不會再出現只靠對角相連的縫隙。
   *
   * 教學上反射板跟 Line Source 一樣視為「無限長」：真正拿去 rasterize
   * 的端點（trueEndpoints）是跟 Expanded Domain 邊界求交，藏在看不見
   * 的 padding 裡，可視範圍內不會再出現端點繞射。同時另外算一組
   * render 專用端點（跟可視水槽邊界求交），存進
   * this.planeReflectorEndpoints 給畫面用——render 只畫得到可視範圍，
   * 這兩組端點不是同一組數字，故意分開算，不要合併成一組再事後裁切
   * （那樣裁切點的位置無法保證剛好落在可視邊界上）。
   */
  _rasterizePlane(mask, angleDeg, anchorX = 0, anchorY = 0) {
    const trueEndpoints = this._computePlaneReflectorEndpoints(
      angleDeg, anchorX, anchorY,
      this.simDomainWidth / 2, this.simDomainHeight / 2
    );
    this.planeReflectorEndpoints = this._computePlaneReflectorEndpoints(
      angleDeg, anchorX, anchorY,
      this.domainWidth / 2, this.domainHeight / 2
    );

    const { p1, p2 } = trueEndpoints;
    const length = Math.hypot(p2.x - p1.x, p2.y - p1.y);
    const stepSize = Math.min(this.dx, this.dy) * 0.5;
    const steps = Math.max(1, Math.ceil(length / stepSize));

    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const x = p1.x + (p2.x - p1.x) * t;
      const y = p1.y + (p2.y - p1.y) * t;
      const { fi, fj } = this._worldToSimGrid(x, y);
      const i0 = Math.floor(fi);
      const j0 = Math.floor(fj);
      for (const i of [i0, i0 + 1]) {
        for (const j of [j0, j0 + 1]) {
          if (i < 1 || i >= this.simGridSizeX - 1 || j < 1 || j >= this.simGridSizeY - 1) continue;
          mask[j * this.simGridSizeX + i] = 1;
        }
      }
    }
  }

  setRampExponent(v) {
    this.rampExponent = v;
    this._buildDampingMap();
  }

  /**
   * fdtd-150：Neumann Ghost Reflection 的預先計算。
   *
   * 物理動機：真實水波槽的固定直立反射板，物理條件是「水流不能穿過牆面」
   * （u·n=0），對線性淺水波的水面高度 eta 對應到 homogeneous Neumann
   * （∂eta/∂n=0），不是目前 legacy 模式用的 Dirichlet（eta=0，會讓波峰
   * 反射成波谷，相位反轉）。這裡只針對「一條靜態直線反射板」實作專用、
   * 預先計算好的版本，不是通用 Ghost Cell／Immersed Boundary 引擎。
   *
   * 做法：反射板本身仍然是跟以前一樣的 obstacle mask（沿線密集取樣＋
   * 2×2 蓋章，見 _rasterizePlane()，厚度實測約 1~3 格，平均 2.3 格）。
   * 對 mask 裡每一格「ghost cell」，計算它的 mirror point——不是照它
   * 自己真正的幾何距離鏡射（那樣格點多半還落在 wall band 裡面，band
   * 本身有好幾格厚），而是統一往它自己所在那一側，推出一個固定的安全
   * 邊界（marginCells，見下方常數，取比量出來的最大厚度更寬的值），
   * 確保 mirror point 保證落在乾淨的流體格點範圍——因為 Neumann 只在乎
   * 邊界兩側的法向導數為 0，不要求鏡射距離跟格點自己的真實距離逐格精確
   * 對應，這是「不是通用引擎、只服務這一種邊界」的簡化，換來 runtime
   * 只需要單一個查表迴圈，不用每個 substep 重算幾何。
   *
   * mirror point 附近用雙線性內插（4 個鄰居 + 權重），數值存進
   * this._ghostIdx / this._ghostFluidIdx / this._ghostWeight（都是
   * TypedArray），只在這裡（反射板 rebuild 時）計算一次；runtime
   * （_stepFDTD_neumannGhost → _refreshGhostCells）只做純陣列查表與
   * 加權平均，不做任何三角函數或除法。
   *
   * 只處理 _boundaryFeatures 裡的 'plane' feature——Diffraction 的
   * 障礙物／狹縫依然用原本的 legacy Dirichlet，這裡完全不動它，符合
   * 「只處理目前的一條靜態直線反射板」的範圍限制。
   */
  _buildReflectionGhostCells() {
    const plane = this._boundaryFeatures.find((f) => f.type === 'plane');
    if (!plane) {
      this._ghostCount = 0;
      this._ghostIdx = new Int32Array(0);
      this._ghostFluidIdx = new Int32Array(0);
      this._ghostWeight = new Float32Array(0);
      return;
    }

    const { angleDeg, anchorX, anchorY } = plane;
    const rad = (angleDeg * Math.PI) / 180;
    const nx = -Math.sin(rad);
    const ny = Math.cos(rad);

    // 跟 _rasterizePlane() 用同一套端點/取樣密度，重新掃一次找出「這條
    // 反射板」實際佔用的格點集合（用 Set 去重；數量級是反射板長度，不是
    // 整個網格，便宜）。故意不直接沿用 this._obstacleMask，因為那張表
    // 可能疊加了 Diffraction 的格點，這裡只要 Plane Reflector 自己的。
    const trueEndpoints = this._computePlaneReflectorEndpoints(
      angleDeg, anchorX, anchorY, this.simDomainWidth / 2, this.simDomainHeight / 2
    );
    const { p1, p2 } = trueEndpoints;
    const length = Math.hypot(p2.x - p1.x, p2.y - p1.y);
    const stepSize = Math.min(this.dx, this.dy) * 0.5;
    const steps = Math.max(1, Math.ceil(length / stepSize));

    const Nx = this.simGridSizeX;
    const Ny = this.simGridSizeY;
    const cellSet = new Set();
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const x = p1.x + (p2.x - p1.x) * t;
      const y = p1.y + (p2.y - p1.y) * t;
      const { fi, fj } = this._worldToSimGrid(x, y);
      const i0 = Math.floor(fi);
      const j0 = Math.floor(fj);
      for (const i of [i0, i0 + 1]) {
        for (const j of [j0, j0 + 1]) {
          if (i < 1 || i >= Nx - 1 || j < 1 || j >= Ny - 1) continue;
          cellSet.add(j * Nx + i);
        }
      }
    }

    // 安全邊界：obstacle mask 實測厚度約 1~3 格（平均 2.3 格，見上一輪
    // obstacle mask 視覺化診斷），這裡取 3.5 格確保 mirror point 穩穩
    // 落在乾淨流體格點，不會又落回 wall band 裡面。
    const marginCells = 3.5;
    const marginDist = marginCells * Math.min(this.dx, this.dy);

    const ghostIdxArr = [];
    const fluidIdxArr = [];
    const weightArr = [];

    for (const idx of cellSet) {
      const i = idx % Nx;
      const j = Math.floor(idx / Nx);
      const x = -this.domainWidth / 2 + (i - this.visibleOffsetI) * this.dx;
      const y = -this.domainHeight / 2 + (j - this.visibleOffsetJ) * this.dy;

      const d = nx * (x - anchorX) + ny * (y - anchorY);
      const side = d >= 0 ? 1 : -1; // 這格屬於哪一側，就往同一側推得更遠——
                                     // 不跨到反射板另一側，兩側各自獨立做
                                     // Neumann（另一側本來就收不到波源能量，
                                     // 見上一輪 region-bias 診斷，這裡維持
                                     // 這個拓樸不變，只換邊界條件本身）。

      const mx = x + side * marginDist * nx;
      const my = y + side * marginDist * ny;

      const { fi, fj } = this._worldToSimGrid(mx, my);
      const i0raw = Math.floor(fi);
      const j0raw = Math.floor(fj);
      const fx = fi - i0raw;
      const fy = fj - j0raw;

      // clamp 防止鏡射點跑出 sim 網格（理論上不會發生，防禦性寫法）。
      const i0 = Math.min(Math.max(i0raw, 0), Nx - 2);
      const j0 = Math.min(Math.max(j0raw, 0), Ny - 2);

      const f00 = j0 * Nx + i0;
      const f10 = j0 * Nx + i0 + 1;
      const f01 = (j0 + 1) * Nx + i0;
      const f11 = (j0 + 1) * Nx + i0 + 1;

      ghostIdxArr.push(idx);
      fluidIdxArr.push(f00, f10, f01, f11);
      weightArr.push((1 - fx) * (1 - fy), fx * (1 - fy), (1 - fx) * fy, fx * fy);
    }

    this._ghostCount = ghostIdxArr.length;
    this._ghostIdx = Int32Array.from(ghostIdxArr);
    this._ghostFluidIdx = Int32Array.from(fluidIdxArr);
    this._ghostWeight = Float32Array.from(weightArr);
  }

  /**
   * fdtd-150：runtime 端，每個 substep 開始時（在算 lap 之前）把每個
   * ghost cell 的 current 值，用預先算好的 4 鄰居雙線性內插權重刷新一次
   * ——這就是「etaGhost = etaMirror」的實際實作。純陣列查表＋加權平均，
   * 沒有三角函數、沒有除法、沒有幾何判斷，成本是 O(ghost cell 數量)，
   * 不是 O(整個網格)。
   */
  _refreshGhostCells() {
    const { current, _ghostIdx: gi, _ghostFluidIdx: gf, _ghostWeight: gw, _ghostCount: n } = this;
    for (let k = 0; k < n; k++) {
      const base = k * 4;
      current[gi[k]] =
        gw[base] * current[gf[base]] +
        gw[base + 1] * current[gf[base + 1]] +
        gw[base + 2] * current[gf[base + 2]] +
        gw[base + 3] * current[gf[base + 3]];
    }
  }

  // ---------------------------------------------------------------------
  // Diffraction / Obstacle / Single Slit
  // ---------------------------------------------------------------------

  // 這輪最終定案的設計：5 格「漸變阻尼」（面向波源，強度由弱到強）
  // + 1 格「硬牆」（背對波源，Dirichlet）。取代先前的「9 格均勻高原
  // sigma」版本。
  //
  // 選這個設計的完整過程記錄在這輪對話裡，簡單摘要結論：
  //   - 純阻尼「9 格均勻高原」：反射低（優於無擋板基準），但要 9 格厚。
  //   - 「5阻尼(均勻高sigma)+1硬牆」（6格）：厚度省了 1/3，但反射比
  //     無擋板基準高約 27%（波源正面感受到的「介質變化」太突然）。
  //   - 「5阻尼(漸變sigma)+1硬牆」（這版，6格）：厚度一樣省 1/3，改成
  //     入口 sigma 很弱、逐格加強（0.2→0.5→0.8→1.0→1.0），讓波源那一面
  //     感受到的介質變化夠平滑，反射壓回**優於無擋板基準**的水準，代價
  //     是穿透率比「均勻高原」版本略高（約 6% vs 3.9%），但換算下來
  //     「反射幾乎看不到」比「穿透率再低兩個百分點」更符合教學需求
  //     （學生看到反射比看到一點點穿透更容易誤判成獨立的反射現象）。
  //   - 曾經測過「7 格漸變」，原本預期更厚應該更好，但實測發現在特定
  //     頻率（例如 2.5Hz）會撞到共振、反射暴增到基準的 1.6 倍以上，
  //     6 格在測過的頻率範圍內反而更穩定，所以沒有採用 7 格。
  //   - 阻尼層內额外疊加波速減速（speedRatio）測過有幫助，但疊加在
  //     這個「已經漸變」的 sigma 版本上，改善幅度很小（幾乎測不出來），
  //     這版沒有额外疊加，維持單一機制、比較好維護。
  //
  // SIGMA_PROFILE 的索引 0 是最靠近波源那一格（最弱），最後一個索引
  // 是最靠近硬牆那一格（最強），硬牆本身不算在這個陣列裡（另外處理）。
  static DIFFRACTION_BARRIER_SIGMA_PROFILE = [0.2, 0.5, 0.8, 1.0, 1.0];
  static DIFFRACTION_BARRIER_SIGMA_MAX = 0.999;

  /**
   * 開關／設定 Obstacle 或 Single Slit 擋板。
   *
   * 結構（面向波源 → 背對波源）：5 格漸變阻尼（sigma 由弱到強）+ 1 格
   * 硬牆（Dirichlet）。前者疊加到 dampingMap（呼叫 _buildDampingMap()
   * 時處理），後者疊加到 obstacleMask（呼叫 _buildObstacleMask() 時
   * 處理）——這是這個架構第一次讓同一個 feature 同時貢獻兩張表，
   * 兩個 build 方法各自只認自己該處理的部分，不會互相干擾。
   *
   * 不支援角度（跟 Reflection/Refraction 不同，這是刻意的設計決定，
   * 繞射教學不需要斜擋板）——固定水平（沿 X 方向），只能用 Y 位置
   * 控制擋板高度。
   *
   * mode='slit'：整條水平線都是擋板，除了 |x-anchorX| < slitWidth/2
   * 這段開口維持完全開放，波正常通過。
   * mode='obstacle'：只有 |x-anchorX| < obstacleWidth/2 這段是擋板，
   * 其餘範圍完全開放，不是整條擋板。
   *
   * enabled:false → 清空這個 feature，dampingMap／obstacleMask 都不會
   * 再有它的痕跡。
   */
  setDiffractionSlit({
    enabled = false, mode = 'slit', anchorY = 0.04,
    slitWidth = 0.04, obstacleWidth = 0.06,
  } = {}) {
    this._boundaryFeatures = this._boundaryFeatures.filter((f) => f.type !== 'slit');
    if (enabled) {
      this._boundaryFeatures.push({ type: 'slit', mode, anchorX: 0, anchorY, slitWidth, obstacleWidth });
    }
    this._buildDampingMap();
    this._buildObstacleMask();
  }

  /** 擋板的總格數（5 格漸變阻尼 + 1 格硬牆），供兩個 rasterize 方法共用同一個幾何基準。 */
  _diffractionBarrierCellCount() {
    return FDTDWaveField.DIFFRACTION_BARRIER_SIGMA_PROFILE.length + 1;
  }

  /**
   * 擋板的實際物理厚度（公尺），給 render 層算視覺板子厚度用——render
   * 不應該自己猜格數再乘 dx/dy，這裡直接提供算好的數字，兩邊才不會
   * 對不上。上一版拿掉了 DIFFRACTION_BARRIER_THICKNESS 這個靜態常數
   * （改用逐格 profile 陣列表示厚度），但 render 端還在讀舊常數名稱，
   * 讀到 undefined 導致 mesh 的 scale 出現 NaN——這是這輪修正的直接
   * 原因，往後任何會影響「總厚度」的改動，都應該透過這個方法對外曝露，
   * 不要讓 render 端另外猜。
   */
  getDiffractionBarrierThickness() {
    return this._diffractionBarrierCellCount() * this.dy;
  }

  /**
   * 把 5 格漸變阻尼疊加到 dampingMap（不含最後那格硬牆，硬牆在
   * _rasterizeDiffractionHardWall() 處理）。固定水平（不支援角度），
   * 幾何比 Plane Reflection 簡單很多：垂直距離就是 y-anchorY，沿板子
   * 方向的位置就是 x 本身。
   *
   * cellIdx 從 0（最靠近波源）數到 profile.length-1（最靠近硬牆），
   * frontY 是整條擋板（含硬牆）最靠近波源那一側的起點，讓整條擋板
   * 置中在 anchorY。
   */
  _rasterizeDiffractionDamping(map, feature) {
    const { anchorY, mode, slitWidth, obstacleWidth } = feature;
    const profile = FDTDWaveField.DIFFRACTION_BARRIER_SIGMA_PROFILE;
    const sigmaMax = FDTDWaveField.DIFFRACTION_BARRIER_SIGMA_MAX;
    const dampCells = profile.length;
    const totalCells = this._diffractionBarrierCellCount();
    const halfSlit = slitWidth / 2;
    const halfObstacle = obstacleWidth / 2;
    const frontY = anchorY - (totalCells * this.dy) / 2;

    for (let j = 0; j < this.simGridSizeY; j++) {
      const y = -this.domainHeight / 2 + (j - this.visibleOffsetJ) * this.dy;
      const cellIdx = Math.floor((y - frontY) / this.dy);
      if (cellIdx < 0 || cellIdx >= dampCells) continue; // 只處理阻尼格，不含硬牆

      const sigma = profile[cellIdx] * sigmaMax;

      for (let i = 0; i < this.simGridSizeX; i++) {
        const x = -this.domainWidth / 2 + (i - this.visibleOffsetI) * this.dx;
        const isOpen = mode === 'slit'
          ? Math.abs(x) < halfSlit
          : Math.abs(x) >= halfObstacle;
        if (isOpen) continue;

        const idx = j * this.simGridSizeX + i;
        if (sigma > map[idx]) map[idx] = sigma;
      }
    }
  }

  /**
   * 把最後 1 格硬牆（Dirichlet）疊加到 obstacleMask。跟
   * _rasterizeDiffractionDamping() 用同一套 frontY/cellIdx 幾何基準，
   * 只是這裡只處理 cellIdx === dampCells（緊接在漸變阻尼之後、背對
   * 波源的最後一格）。
   */
  _rasterizeDiffractionHardWall(mask, feature) {
    const { anchorY, mode, slitWidth, obstacleWidth } = feature;
    const dampCells = FDTDWaveField.DIFFRACTION_BARRIER_SIGMA_PROFILE.length;
    const totalCells = this._diffractionBarrierCellCount();
    const halfSlit = slitWidth / 2;
    const halfObstacle = obstacleWidth / 2;
    const frontY = anchorY - (totalCells * this.dy) / 2;

    for (let j = 0; j < this.simGridSizeY; j++) {
      const y = -this.domainHeight / 2 + (j - this.visibleOffsetJ) * this.dy;
      const cellIdx = Math.floor((y - frontY) / this.dy);
      if (cellIdx !== dampCells) continue; // 只處理硬牆那一格

      for (let i = 0; i < this.simGridSizeX; i++) {
        const x = -this.domainWidth / 2 + (i - this.visibleOffsetI) * this.dx;
        const isOpen = mode === 'slit'
          ? Math.abs(x) < halfSlit
          : Math.abs(x) >= halfObstacle;
        if (isOpen) continue;

        mask[j * this.simGridSizeX + i] = 1;
      }
    }
  }

  // ---------------------------------------------------------------------
  // Refraction / Wave Speed Zone
  // ---------------------------------------------------------------------

  /**
   * 開關／設定 Wave Speed Zone。這是一條無限長的分界線（跟 Plane
   * Reflection 用同一套「角度 + Y 位置」幾何：通過錨點 (0, anchorY)、
   * 角度 angleDeg），把整個模擬網格（包含 Invisible Buffer）分成兩個
   * 半平面，一側維持 waveSpeed，另一側是 waveSpeed*speedRatio——不是
   * 有限寬度的帶狀區域。這樣才對應「一整片墊高透明板讓水槽一側變
   * 深/淺」的真實水波槽教具，不是一條窄帶。
   *
   * 沒有 width 參數——上一版的「帶狀區域」設計方向錯了，這版拿掉，
   * 不是隱藏，是整個移除（見這輪對話的討論）。
   *
   * enabled:false → cField 整片重設回 this.waveSpeed，等同沒有這個功能。
   * speedRatio 只有一個參數控制淺水/深水兩種情境，_stepFDTD() 完全不知道
   * 「這是淺水還是深水」，只認得每個格點該用哪個 alpha——不寫兩套程式。
   */
  /**
   * profile（2026-11-08 老師：折射要能做「漸淺」）：
   *   'step'  ：分界線後面整片都是 speedRatio（原本的行為）。
   *   'beach' ：從分界線開始、往法向量方向 rampWidth 公尺內，水深線性變淺
   *             → 波速照淺水波 c ∝ √h 遞減到 speedRatio（岸邊最淺處），再過去
   *             就是「海灘」：波速維持最淺值、而且加吸收帶把波吃掉（真海灘
   *             會把波耗散，不會反射回來）。波前會一路轉到幾乎平行岸邊。
   */
  setRefractionZone({ enabled = false, angleDeg = 0, anchorY = 0, speedRatio = 0.6, profile = 'step', rampWidth = 0.12 } = {}) {
    if (!enabled) {
      this._refractionZone = null;
    } else {
      const safeSpeedRatio = this._clampSpeedRatioForCFL(speedRatio);
      this._refractionZone = { angleDeg, anchorX: 0, anchorY, speedRatio: safeSpeedRatio, profile: profile === 'beach' ? 'beach' : 'step', rampWidth: Math.max(0.01, rampWidth) };
    }
    this._buildCField();
    if (this._dampingMap) this._buildDampingMap();   // 海灘吸收帶跟著重建
  }

  /**
   * CFL 安全檢查：c*fixedDt/dx 必須遠低於理論極限 0.5，這裡抓 0.45 當
   * 警戒值，留一點安全邊界（不要卡在理論極限才反應）。用「這次設定下
   * 最大的有效波速」（this.waveSpeed 跟 this.waveSpeed*speedRatio 取
   * 較大值）反推，如果超過警戒值就把 speedRatio 夾回安全範圍，並在
   * console 留一筆警告。目前 UI 的波速滑桿範圍（0.05~0.10 m/s）配合
   * 建議的 speedRatio 上限 1.6，算出來大約是 0.256，本來就不會觸發這個
   * clamp——這裡純粹是防呆，不是預期會常態觸發的機制。
   */
  _clampSpeedRatioForCFL(speedRatio) {
    const CFL_WARN_THRESHOLD = 0.45;
    const effectiveC = this.waveSpeed * Math.max(1, speedRatio);
    const cflValue = (effectiveC * this.fixedDt) / this.dx;
    if (cflValue <= CFL_WARN_THRESHOLD) return speedRatio;

    const maxSafeC = (CFL_WARN_THRESHOLD * this.dx) / this.fixedDt;
    const maxSafeRatio = maxSafeC / this.waveSpeed;
    console.warn(
      `[FDTDWaveField] Refraction speedRatio=${speedRatio} 會讓 CFL 值達到 ${cflValue.toFixed(3)}` +
      `（警戒值 ${CFL_WARN_THRESHOLD}），已自動夾回 ${maxSafeRatio.toFixed(3)} 以維持數值穩定。`
    );
    return maxSafeRatio;
  }

  /**
   * 重建 cField（逐格點波速）跟 _alphaField（_stepFDTD() 直接查表用的
   * (c*dt/dx)^2）。沒有 Refraction Zone 時，兩者都是整片同一個值，
   * 跟原本「全域一個純量 alpha」逐位元等價。
   *
   * 半平面判斷：分界線錨點 O=(anchorX,anchorY)、切線方向
   * t=(cosθ,sinθ)、法向量 n=(-sinθ,cosθ)。對每個格點 P，
   * signedDistance = dot(P-O, n)，>=0 的那一側套用 waveSpeed*speedRatio，
   * 另一側維持 waveSpeed。這個迴圈跑的是**整個 sim 網格**（包含
   * Invisible Buffer），不是只有可視範圍或某個寬度內——半平面本來就該
   * 涵蓋到模擬網格的最外圍，這樣才不會在可視畫面裡看到人工的端點繞射
   * （分界線的「端點」只存在於 render 用的可視水槽裁切版本，物理上
   * 這條線沒有端點，一路延伸到 sim 網格邊緣）。
   */
  _buildCField() {
    const Nx = this.simGridSizeX;
    const Ny = this.simGridSizeY;
    const cField = new Float32Array(Nx * Ny).fill(this.waveSpeed);

    if (this._refractionZone) {
      const { angleDeg, anchorX, anchorY, speedRatio, profile = 'step', rampWidth = 0.12 } = this._refractionZone;
      const rad = (angleDeg * Math.PI) / 180;
      const normalX = -Math.sin(rad);
      const normalY = Math.cos(rad);
      const zoneC = this.waveSpeed * speedRatio;
      const beach = profile === 'beach', rMin2 = speedRatio * speedRatio;
      // 漸淺：c/c₀ = √(1 − (1 − r²)·s/W)（深度線性變淺、c ∝ √h），s 超過 W 之後維持最淺
      const cAt = s => beach ? this.waveSpeed * Math.sqrt(1 - (1 - rMin2) * Math.min(1, s / rampWidth)) : zoneC;
      // 岸線（s = W）的端點給 render 畫虛線用；階梯模式沒有岸線
      this.refractionShoreEndpoints = beach
        ? this._computePlaneReflectorEndpoints(angleDeg, anchorX + rampWidth * normalX, anchorY + rampWidth * normalY, this.domainWidth / 2, this.domainHeight / 2)
        : null;

      // Render 端點：跟可視水槽邊界求交，只給畫面用（黃色分界線 +
      // 透明區域都讀這個，跟 Plane Reflection 的 planeReflectorEndpoints
      // 是同一種分離方式，物理不讀這個）。
      this.refractionZoneEndpoints = this._computePlaneReflectorEndpoints(
        angleDeg, anchorX, anchorY,
        this.domainWidth / 2, this.domainHeight / 2
      );
      // 分界線的法向量／錨點，供 render 層建立 clipping plane 用（畫出
      // 半平面透明板），跟 physics 用的是同一組數字，不是另外算一次。
      this.refractionZoneNormal = { x: normalX, y: normalY };
      this.refractionZoneAnchor = { x: anchorX, y: anchorY };

      // 可視網格的「入射側」遮罩（不在折射區的那一側），給 analytic 模式
      // 「不畫分界線的反射分量」用（見 _cropVisible()）
      const srcSide = new Uint8Array(this.gridSizeX * this.gridSizeY);
      for (let j = 0; j < Ny; j++) {
        const y = -this.domainHeight / 2 + (j - this.visibleOffsetJ) * this.dy;
        for (let i = 0; i < Nx; i++) {
          const x = -this.domainWidth / 2 + (i - this.visibleOffsetI) * this.dx;
          const signedDistance = (x - anchorX) * normalX + (y - anchorY) * normalY;
          if (signedDistance >= 0) cField[j * Nx + i] = cAt(signedDistance);
          else {
            const vi = i - this.visibleOffsetI, vj = j - this.visibleOffsetJ;
            if (vi >= 0 && vj >= 0 && vi < this.gridSizeX && vj < this.gridSizeY) srcSide[vj * this.gridSizeX + vi] = 1;
          }
        }
      }
      this._zoneSourceSideVisible = srcSide;
    } else {
      this.refractionZoneEndpoints = null;
      this.refractionZoneNormal = null;
      this.refractionZoneAnchor = null;
      this._zoneSourceSideVisible = null;
      this.refractionShoreEndpoints = null;
    }

    this.cField = cField;
    const alphaField = new Float32Array(Nx * Ny);
    for (let k = 0; k < cField.length; k++) {
      const c = (cField[k] * this.fixedDt) / this.dx;
      alphaField[k] = c * c;
    }
    this._alphaField = alphaField;
    this._bgDirty = true;   // 波速場變了，折射區背景場的表要重算

    this._buildFluxFaceCoefficients(cField);
  }

  /**
   * fdtd-150：Refraction 的 Conservative Flux Form 預先計算。
   *
   * 物理動機：目前 legacy 公式 `alpha[idx]*lap`（等於 c(x,y)²·∇²η）在波速
   * 均勻時沒問題，但變水深（c²=gh 隨空間變化）時不是線性淺水波該有的
   * 形式——正確式子是 eta_tt = div(c²∇eta)，跟 c²·∇²eta 差一項
   * ∇c²·∇eta（波速變化本身的梯度項），這項只有在介面附近（c² 有階梯
   * 變化的地方）才不為 0，也正是折射介面容易出現異常振幅/雜波的地方。
   *
   * Conservative Flux Form 用「面係數」（face coefficient）取代逐格點
   * 係數：east/west/north/south 四個面上的 c² 用相鄰兩格的調和平均
   * （harmonic mean，物理上對應「通量連續」，介面兩側材質性質不同時的
   * 標準處理方式）或算術平均（第一版另外保留一份供 A/B 比較，見
   * setRefractionSolverMode()）。
   *
   * c2FaceX[idx]：cell (i,j) 跟 (i+1,j) 之間（東面）的 c² 面係數。
   * c2FaceY[idx]：cell (i,j) 跟 (i,j+1) 之間（北面）的 c² 面係數。
   * 跟 cField 同時重建（波速/折射角度/位置/speed ratio/reset geometry
   * 改變時都會重新呼叫 _buildCField()，見三個呼叫點），runtime
   * （_stepCore_flux）只做陣列查表，不重算任何幾何或平均。
   *
   * 均勻介質時（cField 處處相同），harmonic/arithmetic 平均都會退化成
   * 同一個常數 c²，此時 fluxX+fluxY 代數上會化簡回跟 legacy 一樣的
   * c²·(u_E+u_W+u_N+u_S-4u_C)，這是「均勻介質時 legacy 與 flux 結果
   * 應近乎一致」這條驗收標準在數學上成立的原因，不是測出來湊巧一致。
   */
  _buildFluxFaceCoefficients(cField) {
    const Nx = this.simGridSizeX;
    const Ny = this.simGridSizeY;
    const c2 = new Float32Array(Nx * Ny);
    for (let k = 0; k < c2.length; k++) c2[k] = cField[k] * cField[k];

    const c2FaceXHarmonic = new Float32Array(Nx * Ny);
    const c2FaceYHarmonic = new Float32Array(Nx * Ny);
    const c2FaceXArithmetic = new Float32Array(Nx * Ny);
    const c2FaceYArithmetic = new Float32Array(Nx * Ny);

    for (let j = 0; j < Ny; j++) {
      for (let i = 0; i < Nx; i++) {
        const idx = j * Nx + i;
        if (i < Nx - 1) {
          const a = c2[idx], b = c2[idx + 1];
          c2FaceXHarmonic[idx] = a > 0 && b > 0 ? (2 * a * b) / (a + b) : 0;
          c2FaceXArithmetic[idx] = (a + b) / 2;
        }
        if (j < Ny - 1) {
          const a = c2[idx], b = c2[idx + Nx];
          c2FaceYHarmonic[idx] = a > 0 && b > 0 ? (2 * a * b) / (a + b) : 0;
          c2FaceYArithmetic[idx] = (a + b) / 2;
        }
      }
    }

    this._c2FaceXHarmonic = c2FaceXHarmonic;
    this._c2FaceYHarmonic = c2FaceYHarmonic;
    this._c2FaceXArithmetic = c2FaceXArithmetic;
    this._c2FaceYArithmetic = c2FaceYArithmetic;
    // dx≈dy（目前是方格網格），flux form 的 dt²/dx² 係數兩個方向共用。
    this._dtOverDx2 = (this.fixedDt * this.fixedDt) / (this.dx * this.dx);
  }

  /**
   * 建立阻尼表（sim 網格大小）：距離「sim 網格最外圈」越近，sigma 越大。
   * 因為可視水槽跟 sim 邊界之間永遠隔著至少一段 padding，只要
   * activeSpongeWidthCells <= paddingCells，可視水槽內部的每一格
   * distCells 必然 >= paddingCells >= activeSpongeWidthCells，
   * sigma 恆為 0——可視範圍保證乾淨，不需要額外特判。
   */
  _buildDampingMap() {
    const { simGridSizeX: Nx, simGridSizeY: Ny, sigmaMax, rampExponent, activeSpongeWidthCells: widthCells } = this;

    const map = new Float32Array(Nx * Ny); // 預設 0

    for (let j = 0; j < Ny; j++) {
      const distJ = Math.min(j, Ny - 1 - j);
      for (let i = 0; i < Nx; i++) {
        const distI = Math.min(i, Nx - 1 - i);
        const distCells = Math.min(distI, distJ);

        if (distCells < widthCells) {
          const d = distCells / widthCells; // 0（貼牆）~ 1（吸收帶內緣）
          const edge = 1 - d;
          map[j * Nx + i] = sigmaMax * Math.pow(edge, rampExponent);
        }
      }
    }

    // Diffraction 的 Obstacle / Single Slit：5 格漸變阻尼疊加到這張表
    // （最後那格硬牆在 _buildObstacleMask() 處理，見 setDiffractionSlit()
    // 的說明）。這裡順便算 render 用的可視水槽端點，跟 Plane Reflection
    // 的 planeReflectorEndpoints 是同一種單向依賴：render 讀這裡算好的
    // 端點，不會反過來影響 sigma 計算。
    this.diffractionSlitEndpoints = null;
    for (const feature of this._boundaryFeatures) {
      if (feature.type === 'slit') {
        this.diffractionSlitEndpoints = this._computePlaneReflectorEndpoints(
          0, feature.anchorX, feature.anchorY,
          this.domainWidth / 2, this.domainHeight / 2
        );
        this._rasterizeDiffractionDamping(map, feature);
      }
    }

    // analytic 平面波：造波板背面（板子到真正邊界之間）整段加吸收，散射波
    // （反射板、分界線打回來的）穿過板子後很快被吸掉，不會在板子後面繞來繞去，
    // 也不會像硬源那樣整個反射回槽裡（老師 2026-11-08：波源背側要處理）。
    // 漸淺（海灘）：岸線之後加吸收帶（真海灘把波耗散掉、不反射），離岸線 3 cm 內升到全強度
    const rz = this._refractionZone;
    if (rz && rz.profile === 'beach') {
      const rad = (rz.angleDeg * Math.PI) / 180, nX = -Math.sin(rad), nY = Math.cos(rad), rampM = 0.03;
      for (let j = 0; j < Ny; j++) {
        const y = -this.domainHeight / 2 + (j - this.visibleOffsetJ) * this.dy;
        for (let i = 0; i < Nx; i++) {
          const x = -this.domainWidth / 2 + (i - this.visibleOffsetI) * this.dx;
          const past = (x - rz.anchorX) * nX + (y - rz.anchorY) * nY - rz.rampWidth;   // 超過岸線多遠
          if (past <= 0) continue;
          const s = sigmaMax * Math.pow(Math.min(1, past / rampM), 2);
          if (map[j * Nx + i] < s) map[j * Nx + i] = s;
        }
      }
    }

    const cfg = this.sourceConfig;
    if (cfg && cfg.type === 'line' && this._lineSourceInjectionMode === 'analytic') {
      const y0 = cfg.y || 0, dir = cfg.direction != null ? Math.sign(cfg.direction) || 1 : (y0 <= 0 ? 1 : -1);
      const yBase = -this.domainHeight / 2 - this.visibleOffsetJ * this.dy, rampM = 0.03;   // 3 cm 內升到全強度
      for (let j = 0; j < Ny; j++) {
        const behind = dir * (y0 - (yBase + j * this.dy));        // 在板子背面多遠
        if (behind <= 0) continue;
        const s = sigmaMax * Math.pow(Math.min(1, behind / rampM), 2);
        const row = j * Nx;
        for (let i = 0; i < Nx; i++) if (map[row + i] < s) map[row + i] = s;
      }
    }

    this._dampingMap = map;
  }

  /**
   * 波源 kernel 建立入口，依 sourceConfig.type 分派。
   *
   * kernel 統一存成「群組」陣列：this._sourceKernel = [{ sign, entries }, ...]。
   * 每個群組有自己的振幅正負號（sign），entries 是 {idx, weight} 清單。
   * Point / Line 只有一個群組（sign=1）；Double 有兩個群組（左 sign=1，
   * 右 sign 依 reversed 決定），這樣 _injectSource() 可以同時處理
   * 「兩個波源share同一個frequency/phase，但左右振幅正負號不同」，
   * 不需要為 double 另外寫一套注入邏輯。
   */
  _buildSourceKernel() {
    this._sourceKernel = null;
    if (!this.sourceConfig) return;

    if (this.sourceConfig.type === 'point') {
      const { x, y } = this.sourceConfig;
      this._sourceKernel = [{ sign: 1, entries: this._buildPointKernelAt(x, y) }];
    } else if (this.sourceConfig.type === 'line') {
      this._sourceKernel = [{ sign: 1, entries: this._buildLineKernel() }];
    } else if (this.sourceConfig.type === 'double') {
      this._sourceKernel = this._buildDoubleKernel();
    }
  }

  /**
   * 點波源高斯核，座標在 SIM 網格空間裡（已經加上 padding offset）。
   * 避免棋盤狀高頻雜訊（見 FDTD_MethodSpec.md §6、Architecture.md §7）。
   * 參數化成獨立方法（不再直接讀 this.sourceConfig.x/y），這樣 Double
   * Source 可以直接呼叫兩次、分別給左右波源各自的座標，不用重複寫一份。
   */
  _buildPointKernelAt(x, y) {
    const { fi, fj } = this._worldToSimGrid(x, y);

    const radius = 2;
    const sigma = radius / 2;
    const reach = Math.ceil(radius);
    const i0 = Math.round(fi);
    const j0 = Math.round(fj);

    const entries = [];
    let maxWeight = 0;

    for (let dj = -reach; dj <= reach; dj++) {
      for (let di = -reach; di <= reach; di++) {
        const i = i0 + di;
        const j = j0 + dj;
        // 排除 sim 網格最外圈（硬牆），不在寫死為 0 的格點上注入。
        if (i < 1 || i >= this.simGridSizeX - 1 || j < 1 || j >= this.simGridSizeY - 1) continue;

        const ddi = i - fi;
        const ddj = j - fj;
        const distSq = ddi * ddi + ddj * ddj;
        const weight = Math.exp(-distSq / (2 * sigma * sigma));
        if (weight < 1e-3) continue;

        if (weight > maxWeight) maxWeight = weight;
        entries.push({ idx: j * this.simGridSizeX + i, weight });
      }
    }

    if (maxWeight > 0) {
      for (const e of entries) e.weight /= maxWeight;
    }

    return entries;
  }

  /**
   * Double Source kernel：兩個點波源，左右格線對稱。
   *
   * 格線對稱的做法（對應舊 analytic 模型 `_doubleXR(n)` 的邏輯）：
   * 可視網格中心不一定剛好落在整數格點上（gridSizeX=128 是偶數，中心在
   * 63.5 這個半整數位置），所以「左右對稱」不是「兩點 x 座標互為相反數」
   * 這麼簡單——要對稱的是「離中心的格數」，不是浮點世界座標。
   *
   * centerLow/centerHigh 是中心兩側最近的整數格點（gridSizeX 為偶數時
   * 兩者不同，為奇數時兩者相等剛好是正中央那一格）。左波源放在
   * centerLow-n，右波源放在 centerHigh+n，n 是「離中心的格數」，
   * 這樣兩個波源永遠精確對稱、且都落在整數格點上，不會因為浮點捨入
   * 讓左右振幅/形狀出現微小差異。
   *
   * 同相／反相對應正式 UI 行為：左波源 sign 恆為 1，右波源 reversed 時
   * sign 為 -1，兩者共用同一個 frequency/phase（在 _injectSource 裡
   * 統一套用），只有振幅正負號不同。
   */
  _buildDoubleKernel() {
    const { y, n = 14, reversed = false } = this.sourceConfig;

    const half = (this.gridSizeX - 1) / 2;
    const centerLow = Math.floor(half);
    const centerHigh = Math.ceil(half);

    const leftIndex = centerLow - n;
    const rightIndex = centerHigh + n;

    const leftX = this.indexToWorld(leftIndex, 0).x;
    const rightX = this.indexToWorld(rightIndex, 0).x;

    // 留給 UI 顯示用，例如告訴老師目前兩個波源實際的世界座標間距。
    this.doubleSourcePositions = { leftX, rightX, leftIndex, rightIndex };

    return [
      { sign: 1, entries: this._buildPointKernelAt(leftX, y) },
      { sign: reversed ? -1 : 1, entries: this._buildPointKernelAt(rightX, y) },
    ];
  }

  /**
   * 線波源 kernel：沿水平線 y=const、x∈[xMin,xMax] 注入同相位正弦波，
   * 模擬一支跨越水槽的線性造波器（對應舊 analytic 模型的 LinePlaneSource）。
   *
   * 垂直方向（跨過線的厚度）用跟點波源一樣的高斯窄帶（半徑 2 格），避免
   * 單一格點注入造成棋盤雜訊，符合 FDTD_MethodSpec.md §7「first version
   * only needs a thin band of 1–3 rows」的建議。
   *
   * 水平方向（沿線長度）在 xMin/xMax 之間權重維持 1（讓中段確實表現為
   * 完整同相位平面波），只在兩端各留 taperCells 格用 smoothstep 平滑收邊
   * ——線波源本來就是有限長度的造波器，兩端理論上就會有繞射，保留這個
   * 現象是符合物理的（也是未來「單狹縫/雙狹縫繞射」教學要用到的同一套
   * 物理機制），這裡的 taper 只是避免有限長度造成的數值高頻噪聲，
   * 不是要把兩端的繞射效果消掉。
   */
  /**
   * fdtd-149：修正 Line Source 的 active range，避免 Plane Reflector 的
   * obstacle mask 跟 Source Kernel 的格點重疊（見上一輪研究報告，45°
   * 反射板在預設 anchorY 下會直接切過波源線，x≈-0.185m 處距離為 0）。
   *
   * 反射板是通過 (anchorX, anchorY)、跟水平夾角 angleDeg 的無限直線
   * （跟 _rasterizePlane 的幾何定義一致），對於固定 y（波源所在的那條
   * 水平線），到這條線的垂直距離是 x 的線性函式：
   *
   *   normal = (-sinθ, cosθ)
   *   d(x) = |normal.x*(x-anchorX) + normal.y*(y-anchorY)| = |A*x + B|
   *
   * 「危險區」定義成 d(x) < margin（margin 是 kernel 垂直半徑 + 1 格緩衝，
   * 換算成公尺，跟目前的 rowReach 設定連動），危險區在 x 軸上就是
   * |A*x+B| < margin 這個區間，跟原本要求的 [xMin,xMax] 取交集：
   *   - 沒有交集：整段都安全，activeXMin/activeXMax = xMin/xMax。
   *   - 有交集：保留比較長的那一段（左段或右段），裁掉跟危險區重疊的
   *     部分——不是從中間挖一個洞，維持波源是「一段連續線」的樣子。
   *
   * 只有 Plane Reflector（Dirichlet 型態）需要這個保護；Refraction 只是
   * 波速場，沒有 obstacle mask，不會發生格點被強制釘死的問題，所以這裡
   * 只檢查 `_boundaryFeatures` 裡的 'plane' feature。
   *
   * 回傳值也存成 `this.lineSourceActiveRange`，供外部（例如 three-demo
   * 的 debug HUD）讀取 activeXMin / activeXMax / minDistance，不需要重算
   * 一次幾何。
   */
  _computeLineSourceActiveRange(xMin, xMax, y) {
    const plane = this._boundaryFeatures.find((f) => f.type === 'plane');
    if (!plane) {
      const result = { activeXMin: xMin, activeXMax: xMax, minDistance: Infinity };
      this.lineSourceActiveRange = result;
      return result;
    }

    const rad = (plane.angleDeg * Math.PI) / 180;
    const nx = -Math.sin(rad);
    const ny = Math.cos(rad);
    const A = nx;
    const B = ny * (y - plane.anchorY) - nx * plane.anchorX;
    // d(x) = |A*x + B|

    const marginCells = Math.max(this._lineSourceRowReach, 1) + 2;
    const margin = marginCells * this.dx;

    // 整段 [xMin,xMax] 上的最短距離：d(x) 是 x 的線性函式，最小值必定
    // 出現在兩端點之一，或者（如果 A≠0）出現在讓 A*x+B=0 的那個 x
    // ——如果它落在 [xMin,xMax] 內，代表反射板直接穿過波源線，距離為 0。
    const candidates = [xMin, xMax];
    if (Math.abs(A) > 1e-9) {
      const xZero = -B / A;
      if (xZero > xMin && xZero < xMax) candidates.push(xZero);
    }
    let minDistance = Infinity;
    for (const x of candidates) minDistance = Math.min(minDistance, Math.abs(A * x + B));

    let activeXMin = xMin;
    let activeXMax = xMax;

    if (Math.abs(A) < 1e-9) {
      // 反射板水平（angleDeg=0），距離不隨 x 變化：整段一樣安全或一樣
      // 不安全（後者只會發生在 anchorY 幾乎等於波源 y 的極端設定）。
      if (Math.abs(B) < margin) {
        activeXMin = 0;
        activeXMax = 0;
      }
      const result = { activeXMin, activeXMax, minDistance };
      this.lineSourceActiveRange = result;
      return result;
    }

    // 危險區間（d(x) < margin）：|A*x+B| < margin → x ∈ (loX, hiX)
    const r1 = (-margin - B) / A;
    const r2 = (margin - B) / A;
    const loX = Math.min(r1, r2);
    const hiX = Math.max(r1, r2);

    const overlapLo = Math.max(loX, xMin);
    const overlapHi = Math.min(hiX, xMax);
    if (overlapLo < overlapHi) {
      const leftLen = overlapLo - xMin;
      const rightLen = xMax - overlapHi;
      if (leftLen >= rightLen) {
        activeXMax = overlapLo;
      } else {
        activeXMin = overlapHi;
      }
    }

    const result = { activeXMin, activeXMax, minDistance };
    this.lineSourceActiveRange = result;
    return result;
  }

  _buildLineKernel() {
    const { y, xMin: rawXMin, xMax: rawXMax } = this.sourceConfig;
    const { activeXMin: xMin, activeXMax: xMax } = this._computeLineSourceActiveRange(rawXMin, rawXMax, y);

    const { fj } = this._worldToSimGrid(0, y);

    const iMinF = this._worldToSimGrid(xMin, y).fi;
    const iMaxF = this._worldToSimGrid(xMax, y).fi;
    const iMin = Math.round(Math.min(iMinF, iMaxF));
    const iMax = Math.round(Math.max(iMinF, iMaxF));

    const taperCells = 3; // 兩端平滑收邊的格數，跟 rowReach 無關，維持不變

    // 實驗性：垂直 kernel 半徑，見 setLineSourceRowReach() / 檔案開頭常數說明。
    //   2 → 5 列 Gaussian（現行正式行為）
    //   1 → 3 列 Gaussian
    //   0 → 單列，但用 sub-grid 線性內插取代「四捨五入到最近整數列」，
    //       避免波源 y 座標剛好落在半格時，被無條件併到某一整數列上
    //       造成的不對稱，也避免多列 Gaussian 造成的「有限厚度強制區」。
    const rowReach = this._lineSourceRowReach;

    const entries = [];
    let maxWeight = 0;

    const addColumn = (j, rowWeight) => {
      if (j < 1 || j >= this.simGridSizeY - 1 || rowWeight < 1e-3) return;
      for (let i = iMin; i <= iMax; i++) {
        if (i < 1 || i >= this.simGridSizeX - 1) continue;

        const distFromEnd = Math.min(i - iMin, iMax - i);
        const colWeight = distFromEnd >= taperCells ? 1 : smoothstep(0, taperCells, distFromEnd);

        const weight = rowWeight * colWeight;
        if (weight < 1e-3) continue;

        if (weight > maxWeight) maxWeight = weight;
        entries.push({ idx: j * this.simGridSizeX + i, weight });
      }
    };

    if (rowReach <= 0) {
      // 單列 + sub-grid 內插：把 fj 拆成上下相鄰兩個整數列，依小數部分
      // 線性分配權重（跟 sampleHeight() 的雙線性內插同一種精神），而不是
      // Math.round() 到單一整數列。
      //
      // 注意：這裡刻意不做 maxWeight 正規化（下面 Gaussian 分支才做）。
      // 兩列的 rowWeight（1-frac 與 frac）本身就是最終要用的權重，總和
      // 恆為 1，代表「一整列波源」的力道被按內插比例拆給兩列；如果像
      // Gaussian 分支一樣正規化到 1，會讓兩列各自都被拉到接近滿權重，
      // 等於把力道加倍，違背「單列、更薄」的實驗目的。
      const jLow = Math.floor(fj);
      const jHigh = jLow + 1;
      const frac = fj - jLow;
      addColumn(jLow, 1 - frac);
      addColumn(jHigh, frac);
      return entries;
    }

    const j0 = Math.round(fj);
    const rowSigma = rowReach / 2;
    for (let dj = -rowReach; dj <= rowReach; dj++) {
      const rowWeight = Math.exp(-(dj * dj) / (2 * rowSigma * rowSigma));
      addColumn(j0 + dj, rowWeight);
    }

    if (maxWeight > 0) {
      for (const e of entries) e.weight /= maxWeight;
    }

    return entries;
  }

  /**
   * 波源時間模式：'continuous'（預設，持續振盪）或 'pulse'（脈衝模式）。
   *
   * 脈衝模式是週期性的，不是「發一輪就停」：
   *   burstDuration = pulseCount / frequency   （pulseCount 個完整週期）
   *   cycleDuration = burstDuration + pulseGap （一次「發射+靜默」的總長度）
   *   dtSinceStart 對 cycleDuration 取餘數，落在 [0, burstDuration) 就是
   *   發射中，落在 [burstDuration, cycleDuration) 就是靜默——然後永遠重複
   *   下一輪，不會發完 pulseCount 個波就整個停掉不動。
   *
   * frequency 是每次呼叫 _getPulseActiveWindow() 當下傳入的即時值（來自
   * cfg.frequency，教師調整「進階設定」的 Frequency 滑桿會直接反映在這裡，
   * 不是套用建構時的寫死值）——burstDuration 因此也會跟著即時重新計算，
   * 符合「3 cycles at 1.5Hz → 2.0s；3 cycles at 2.5Hz → 1.2s」的需求。
   *
   * pulseGap 是「一次發射結束到下一次發射開始」的靜默秒數（不是「兩次
   * 發射『起點』之間」的間隔——這是先前版本命名／語意上的錯誤，已經
   * 改名成 pulseGap 避免混淆）。
   */
  setSourceMode({ mode = 'continuous', pulseCount = 3, pulseGap = 1.0 } = {}) {
    this._sourceMode = mode;
    this._pulseCount = pulseCount;
    this._pulseGap = pulseGap;
  }

  /**
   * fdtd-162：開關波源，不重建 kernel、不動 current/previous/next、
   * 不動 time——單純讓 _injectSource() 之後要不要繼續加波。用來讓
   * 老師在連續模式下「隨時停止/恢復」波源：停止後，已經在槽裡的波
   * 還是會照 FDTD 方程繼續傳播/反射/衰減，只是不會再有新的波從波源
   * 產生；恢復後從目前這一刻接著發射，不會跳回一開始的相位。
   *
   * 跟水槽區的「播放/暫停」（SimulationClock.playing）不一樣：那個是
   * 整個模擬時間凍結，波場完全靜止；這個只影響波源本身要不要出力，
   * 時間跟波場演化都繼續跑。
   */
  setSourceEnabled(enabled) {
    if (this.sourceConfig) this.sourceConfig.enabled = enabled;
  }

  /**
   * fdtd-162：手動觸發一次脈衝（「點發」）。把 sourceConfig.startTime
   * 重設成現在的模擬時刻，讓 _getPulseActiveWindow() 的 burst 窗口
   * 從這一刻重新算起——不管目前 pulseGap 倒數到哪，呼叫這個之後立刻
   * 會有一個新的 burst 從現在開始。搭配 UI 端「點發」按鈕使用，讓老師
   * 自己抓時機，不用等自動週期跑到下一輪。
   */
  triggerPulse() {
    if (this.sourceConfig) this.sourceConfig.startTime = this.time;
    // analytic 平面波：之前點發、還在槽裡走的脈衝要留著，所以是「加一個起始時刻」不是覆蓋
    if (!this._pulseStarts) this._pulseStarts = [];
    this._pulseStarts.push(this.time);
    if (this._pulseStarts.length > 8) this._pulseStarts.shift();
  }

  /**
   * 實驗性：切換 Line Source injection 模式，只供內部 A/B/C 比較測試使用
   * （見檔案開頭常數說明），不影響 Point / Double。呼叫端切換後應自行
   * reset()，避免不同模式的殘留波場互相污染比較結果。
   */
  /**
   * fdtd-150：切換 Reflection 邊界條件模式，只供內部 A/B 測試使用
   * （網址參數 ?reflectionBoundary=legacy|neumannGhost，不開放教師 UI）。
   * ghost cell 資料在 setPlaneReflector() 時就已經備妥，這裡純粹切換
   * _stepFDTD() 要走哪條路徑，不用重新計算幾何。
   */
  setReflectionBoundaryMode(mode) {
    this._reflectionBoundaryMode = mode === 'neumannGhost' ? 'neumannGhost' : 'legacy';
  }

  /**
   * fdtd-150：切換 Refraction 求解器模式，只供內部 A/B 測試使用（網址
   * 參數 ?refractionSolver=legacy|fluxHarmonic|fluxArithmetic，不開放
   * 教師 UI）。face coefficient 已經在 _buildCField()／
   * _buildFluxFaceCoefficients() 時備妥兩種平均都算好了，這裡純粹切換
   * runtime 要讀哪一組陣列，不用重新計算。
   */
  setRefractionSolverMode(mode) {
    this._refractionSolverMode =
      mode === 'fluxHarmonic' || mode === 'fluxArithmetic' ? mode : 'legacy';
  }

  setLineSourceInjectionMode(mode, gainOverride = null) {
    this._lineSourceInjectionMode = mode;
    if (gainOverride) this._lineSourceGain = { ...this._lineSourceGain, ...gainOverride };
    this._dampingHasBack = !!(this.sourceConfig && this.sourceConfig.type === 'line' && mode === 'analytic');
    if (this._dampingMap) this._buildDampingMap();   // analytic 的板子背面吸收要跟著開／關
    this._bgDirty = true;
  }

  /** 折射分頁：入射側只畫入射波、不畫分界線的反射分量（只影響畫面，物理照算）。只在 analytic 平面波模式有作用。 */
  setHideSourceSideScatter(on) { this._hideSourceSideScatter = !!on; }

  /** 實驗性：切換 Line Source 垂直 kernel 半徑，見 _buildLineKernel()。 */
  setLineSourceRowReach(rowReach) {
    this._lineSourceRowReach = rowReach;
    this._buildSourceKernel();
  }

  /**
   * 目前這一刻，波源是不是正在「注入」（連續模式永遠 true；脈衝模式
   * 只有在發射窗口內才 true，靜默期間是 false）。這是給 render 層的
   * 震動器動畫用的——脈衝模式下，物理已經停止注入時，畫面上的震動器
   * 模型也應該跟著停下來，不能繼續持續振動，不然畫面跟實際物理不一致
   * （老師示範脈衝波時，學生會看到「機器一直在動、但水面只有幾次漣漪」
   * 的矛盾畫面）。呼叫端（three-demo/main.js 的動畫迴圈）每一幀都應該
   * 查一次這個方法，把結果傳給 WaterTank.update()。
   */
  isSourceActive() {
    if (!this.sourceConfig) return false;
    const cfg = this.sourceConfig;
    if (cfg.enabled === false) return false;
    const dtSinceStart = this.time - (cfg.startTime || 0);
    if (dtSinceStart < 0) return false;
    return this._getPulseActiveWindow(dtSinceStart, cfg.frequency).active;
  }

  /**
   * 判斷在 dtSinceStart 這個時間點，波源是不是應該注入，以及注入公式裡
   * 要用的「局部時間」（每次發射重新從相位 0 開始算，不是累積時間）。
   * continuous 模式永遠 active，localT 就是 dtSinceStart 本身（跟原本行為
   * 完全一致）。
   */
  /**
   * fdtd-164：改成單次觸發，不再自動週期性重複。
   *
   * 原本用 `dtSinceStart % cycleDuration`（cycleDuration =
   * burstDuration + pulseGap）讓 burst 每隔 pulseGap 秒自動重來一次
   * ——使用者回報「點發之後，自動週期像是停了、只剩點擊才有反應」，
   * 一直沒有在這個環境找到明確的重現機制（見 CHANGELOG-163.md 的
   * 誠實記錄）。使用者後來直接說「不需要停滯時間，全部改成觸發式就
   * 好」——這樣設計更單純，也順便讓「自動週期」這整條邏輯不存在了，
   * 不管前面那個機制是什麼，這輪直接不會發生。
   *
   * 新語意：`_pulseCount` 決定「點一次發射幾個週期」，`_pulseGap`
   * 不再影響任何計算（見 setSourceMode() 的參數說明，保留參數本身
   * 是為了不用同時改所有呼叫端的簽名，但這裡完全不讀它）。每次
   * `triggerPulse()`（或 `reset()`/`setSourceConfig()` 的初始狀態）
   * 開啟一個 `[startTime, startTime+burstDuration)` 的窗口，過了這個
   * 窗口就靜默，**不會自動開下一個**，要等下一次 `triggerPulse()`。
   */
  _getPulseActiveWindow(dtSinceStart, frequency) {
    if (this._sourceMode !== 'pulse') return { active: true, localT: dtSinceStart, envelope: 1 };
    if (!(frequency > 0)) return { active: false, localT: 0, envelope: 0 };

    const burstDuration = this._pulseCount / frequency;
    if (!(burstDuration > 0) || dtSinceStart >= burstDuration) {
      return { active: false, localT: 0, envelope: 0 };
    }
    const tInCycle = dtSinceStart; // 不再對 cycleDuration 取模，單一窗口不重複

    // 平滑啟動/結束 envelope，目前只給實驗性 soft/velocity 模式使用
    // （見 _injectSource() 的 isLineVelocity / _injectSourcePost() 的 soft
    // 分支）。hard 分支刻意不讀這個欄位，維持正式版逐位元不變的行為
    // ——hard source 的 burst 邊界問題留待這輪實驗有結論後再一併處理，
    // 不在這裡動到既有數值。
    const rampDuration = Math.min(0.5 / frequency, burstDuration / 2);
    let envelope = 1;
    if (rampDuration > 0) {
      if (tInCycle < rampDuration) envelope = smoothstep(0, rampDuration, tInCycle);
      else if (tInCycle > burstDuration - rampDuration) {
        envelope = smoothstep(0, rampDuration, burstDuration - tInCycle);
      }
    }

    return { active: true, localT: tInCycle, envelope };
  }

  /**
   * Prescribed displacement source（hard source）。細節與修正動機見檔案開頭
   * 「Source Injection 修正紀錄」。amplitude 直接代表這個格點被釘住要跟著
   * 擺動的位移量，不會隨 fixedDt 改變意義，也不會隨時間持續累積。
   *
   * 支援多群組（見 _buildSourceKernel()）：所有群組共用同一個
   * frequency/phase/startTime（同一個時鐘），只有 group.sign 決定這個群組
   * 的振幅正負號——這是 Double Source 同相／反相唯一的差異來源。
   *
   * 支援 Pulse Source Mode（見 setSourceMode()）：靜默期間直接 return，
   * 不碰 current/previous，水面在波源位置自然演化，不會被硬源蓋掉
   * ——這對脈衝模式很重要，因為脈衝的整個教學重點就是「看反射的脈衝
   * 通過波源原本的位置」，如果靜默期間還在硬拉著那個位置，反射脈衝
   * 經過那裡時會被扭曲。
   */
  _injectSource(t) {
    const cfgA = this.sourceConfig;
    if (cfgA && cfgA.type === 'line' && this._lineSourceInjectionMode === 'analytic') {
      this._prepareIncident(t);            // 解析平面波：不釘任何格點，只備好這個 substep 要用的入射列
      return;
    }
    this._incActive = false;
    if (!this.sourceConfig || !this._sourceKernel || this._sourceKernel.length === 0) return;

    const cfg = this.sourceConfig;
    if (cfg.enabled === false) return;

    const dtSinceStart = t - (cfg.startTime || 0);
    if (dtSinceStart < 0) return;

    const { active, localT, envelope } = this._getPulseActiveWindow(dtSinceStart, cfg.frequency);
    if (!active) return;

    // 'soft' 模式改在 _injectSourcePost() 對 next 做 additive forcing，
    // 這裡完全不動 current/previous（見檔案開頭 LINE_SOURCE_INJECTION_MODE
    // 說明）。
    if (cfg.type === 'line' && this._lineSourceInjectionMode === 'soft') return;

    const omega = 2 * Math.PI * cfg.frequency;
    const phase = cfg.phase || 0;
    const { current, previous } = this;

    // 'velocity' 模式：實驗性，只給 Line Source 使用。不覆寫 current/previous
    // 既有狀態，而是依目標位移的時間導數（速度）對 current 做增量，模擬
    // 造波器用速度而非位移驅動水面——反射波通過這個區域時只是被「加上」
    // 一個小擾動，不會被強制拉回某個絕對值。
    if (cfg.type === 'line' && this._lineSourceInjectionMode === 'velocity') {
      const gain = this._lineSourceGain.velocity;
      for (const group of this._sourceKernel) {
        const amp = cfg.amplitude * group.sign;
        const drive = gain * amp * envelope * omega * Math.cos(omega * localT + phase) * this.fixedDt;
        for (let k = 0; k < group.entries.length; k++) {
          const { idx, weight } = group.entries[k];
          current[idx] += drive * weight;
        }
      }
      return;
    }

    // 'hard' 模式：現行正式行為，Point / Double 永遠走這裡，Line 在
    // mode==='hard'（預設）時也走這裡，數學式與修改前逐位元一致。
    const strength = cfg.strength != null ? cfg.strength : 1;
    const prevLocalT = localT - this.fixedDt;

    for (const group of this._sourceKernel) {
      const amp = cfg.amplitude * group.sign;
      const target = amp * Math.sin(omega * localT + phase);
      const targetPrev = prevLocalT < 0 ? 0 : amp * Math.sin(omega * prevLocalT + phase);

      for (let k = 0; k < group.entries.length; k++) {
        const { idx, weight } = group.entries[k];
        const w = strength * weight;
        current[idx] = current[idx] * (1 - w) + target * w;
        previous[idx] = previous[idx] * (1 - w) + targetPrev * w;
      }
    }
  }

  // ---------------------------------------------------------------------
  // 'analytic' 平面波（Total-field / Scattered-field），見檔案開頭說明
  // ---------------------------------------------------------------------

  /** 這個差分格式沿格線方向的數值相速度：sin(kΔx/2) = sin(ωΔt/2)/(cΔt/Δx)。 */
  _numericalPhaseSpeed(omega, c) {
    const r = (c * this.fixedDt) / this.dx;
    const s = Math.sin(omega * this.fixedDt / 2) / r;
    if (!(s > 0) || s >= 1) return c;
    const k = (2 / this.dx) * Math.asin(s);
    return omega / k;
  }

  /** 連續模式的發射時段：enabled 切換時記下 on/off 時刻（停止後已射出的波要繼續走）。 */
  _syncEmitState(t) {
    const cfg = this.sourceConfig, on = cfg.enabled !== false;
    if (!this._emitIntervals) { this._emitIntervals = on ? [{ on: Math.max(cfg.startTime || 0, 0), off: null }] : []; this._emitOn = on; return; }
    if (on !== this._emitOn) {
      if (on) this._emitIntervals.push({ on: t, off: null });
      else { const last = this._emitIntervals[this._emitIntervals.length - 1]; if (last && last.off === null) last.off = t; }
      if (this._emitIntervals.length > 32) this._emitIntervals.shift();
      this._emitOn = on;
    }
  }

  /** 把 u_inc(y_j, t) 填進 out（sim 的每一列；板子後面與還沒到的地方是 0）。 */
  _incidentRow(t, out) {
    const cfg = this.sourceConfig, f = cfg.frequency;
    out.fill(0);
    if (!(f > 0) || !(cfg.amplitude > 0)) return;
    const omega = 2 * Math.PI * f, phase = cfg.phase || 0, amp = cfg.amplitude;
    const c = this._numericalPhaseSpeed(omega, this.waveSpeed);
    const y0 = cfg.y || 0, dir = cfg.direction != null ? Math.sign(cfg.direction) || 1 : (y0 <= 0 ? 1 : -1);
    const ramp = 0.5 / f;                                   // 連續波起頭／停止用半個週期平滑，避免陡峭波前
    const pulse = this._sourceMode === 'pulse';
    if (pulse && !this._pulseStarts) this._pulseStarts = [cfg.startTime || 0];
    const starts = this._pulseStarts, intervals = this._emitIntervals || [];
    const Ny = this.simGridSizeY, dy = this.dy, yBase = -this.domainHeight / 2 - this.visibleOffsetJ * dy;
    for (let j = 0; j < Ny; j++) {
      const s = dir * (yBase + j * dy - y0);               // 離造波板的距離（沿傳播方向）
      if (s < -0.5 * dy) continue;
      const tE = t - Math.max(0, s) / c;                    // 這一列的波是什麼時候從板子射出的
      let v = 0;
      if (pulse) {
        for (let p = 0; p < starts.length; p++) {
          const w = this._getPulseActiveWindow(tE - starts[p], f);
          if (w.active) v += amp * w.envelope * Math.sin(omega * w.localT + phase);
        }
      } else {
        for (let p = 0; p < intervals.length; p++) {
          const iv = intervals[p];
          if (tE < iv.on || (iv.off !== null && tE > iv.off)) continue;
          let env = smoothstep(0, ramp, tE - iv.on);
          if (iv.off !== null) env *= smoothstep(0, ramp, iv.off - tE);
          v += amp * env * Math.sin(omega * (tE - (cfg.startTime || 0)) + phase);
        }
      }
      out[j] = v;
    }
  }

  // ── 折射區的背景場（2026-11-08：解決「側邊吸收帶把透射波吸掉、靠牆只剩入射波」的假象）──
  //
  // 原本整個折射區的波都算在散射場 u_s 裡，側邊吸收帶一吸，靠牆那一條就退回沒折射的入射波。
  // 改成：背景場 B 在入射側＝入射平面波，在折射區＝解析算出來的透射波——
  //   階梯：司乃耳定律定方向、穿透係數定振幅（legacy 用 ∂u/∂n 連續，flux form 用 c²∂u/∂n 連續）；
  //   漸淺：WKB——切向波數 k_t 守恆、法向波數 k_n(s)=√(k(s)²−k_t²) 沿坡積分當相位、振幅照能量通量守恆。
  // FDTD 只算 u_s = u − B；B 在各自區域內（近似）滿足離散方程，所以 forcing
  //   f = α·∇²B − (B⁺ − 2B + B⁻) 只在分界線附近（階梯）或坡上（漸淺，WKB 的小殘差）不為 0，
  // 散射場只剩「分界線的反射＋小修正」，側邊吸收帶吸的是這個，透射波本身完全不受影響。

  /** 沿方向 (dx,dy) 的數值波數：解 sin²(ωΔt/2) = r²[sin²(kₓΔx/2)+sin²(k_yΔx/2)]（二分法）。回傳 k（1/m）。 */
  _numericalK(omega, c, dx, dy) {
    const r = (c * this.fixedDt) / this.dx, lhs = Math.sin(omega * this.fixedDt / 2) ** 2 / (r * r);
    const h = this.dx / 2, fn = k => Math.sin(k * dx * h) ** 2 + Math.sin(k * dy * h) ** 2 - lhs;
    let lo = 0, hi = Math.PI / this.dx * 0.999;
    if (fn(hi) < 0) return omega / c;                       // 超出格子能解析的範圍，退回連續值
    for (let it = 0; it < 50; it++) { const mid = (lo + hi) / 2; if (fn(mid) > 0) hi = mid; else lo = mid; }
    return (lo + hi) / 2;
  }

  /**
   * 建折射區背景場的表：每個 sim 格的 inZone、延遲 d（秒）、振幅 amp。
   * 沒有折射區、或不是 analytic 線波源 → this._bg = null（回到純入射列的做法）。
   */
  _buildBackgroundTables() {
    this._bgDirty = false; this._bg = null; this._fNow.fill(0);
    const cfg = this.sourceConfig, rz = this._refractionZone;
    if (!cfg || cfg.type !== 'line' || this._lineSourceInjectionMode !== 'analytic' || !rz || !(cfg.frequency > 0)) return;
    const Nx = this.simGridSizeX, Ny = this.simGridSizeY, omega = 2 * Math.PI * cfg.frequency;
    const c1 = this.waveSpeed, y0 = cfg.y || 0, dir = cfg.direction != null ? Math.sign(cfg.direction) || 1 : (y0 <= 0 ? 1 : -1);
    const rad = (rz.angleDeg * Math.PI) / 180, nx = -Math.sin(rad), ny = Math.cos(rad), tx = Math.cos(rad), ty = Math.sin(rad);   // 法向（指向折射區）、切向
    const ax = rz.anchorX, ay = rz.anchorY;
    const cos1 = dir * ny, sin1 = dir * ty;                    // 入射方向 (0, dir) 對分界線的法向／切向分量
    const useFlux = this._refractionSolverMode === 'fluxHarmonic' || this._refractionSolverMode === 'fluxArithmetic';
    const c1n = omega / this._numericalK(omega, c1, 0, 1);     // 入射波沿 y 的數值相速度（跟 _incidentRow 一致）
    const dA = (ay - y0) * dir / c1n;                          // 入射波走到錨點的延遲
    const beach = rz.profile === 'beach', W = rz.rampWidth, rMin = rz.speedRatio;
    const cOf = s => beach ? c1 * Math.sqrt(1 - (1 - rMin * rMin) * Math.min(1, Math.max(0, s) / W)) : c1 * rMin;
    let kind = 'none', dirx = 0, diry = 0, c2n = 1, T = 0, kt = 0, k1n = 0;
    if (cos1 > 1e-6) {
      if (!beach) {
        const c2 = c1 * rMin, s2 = (c2 / c1) * sin1;
        if (Math.abs(s2) < 1) {
          const cos2 = Math.sqrt(1 - s2 * s2);
          dirx = s2 * tx + cos2 * nx; diry = s2 * ty + cos2 * ny;
          // 折射區沿透射方向的數值相速度，再用它修正一次司乃耳（讓分界線上切向相位真的接得上）
          const c2nA = omega / this._numericalK(omega, c2, dirx, diry);
          const s2n = (c2nA / c1n) * sin1;
          if (Math.abs(s2n) < 1) { const cos2n = Math.sqrt(1 - s2n * s2n); dirx = s2n * tx + cos2n * nx; diry = s2n * ty + cos2n * ny; c2n = omega / this._numericalK(omega, c2, dirx, diry);
            const k1 = omega / c1n, k2 = omega / c2n, k1nn = k1 * cos1, k2nn = k2 * cos2n;
            T = useFlux ? (2 * c1 * c1 * k1nn) / (c1 * c1 * k1nn + c2 * c2 * k2nn) : (2 * k1nn) / (k1nn + k2nn);
            kind = 'step'; }
        }
      } else {
        kind = 'beach'; kt = (omega / c1n) * sin1; k1n = (omega / c1n) * cos1;
      }
    }
    if (kind === 'none') return;
    // 漸淺：沿 s 的相位積分 Φ(s)=∫k_n ds 與振幅表（1 mm 一格，到岸線後再延伸 6 cm）
    let phiTab = null, ampTab = null, ds = 0.001, nTab = 0;
    if (kind === 'beach') {
      nTab = Math.ceil((W + 0.06) / ds) + 1; phiTab = new Float64Array(nTab); ampTab = new Float64Array(nTab);
      let phi = 0;
      for (let i = 0; i < nTab; i++) {
        const s = i * ds, c = cOf(s), k = this._numericalK(omega, c, 0, 1), kn = Math.sqrt(Math.max(k * k - kt * kt, 1e-6));   // 用格子的數值波數，殘差更小
        phiTab[i] = phi;
        ampTab[i] = useFlux ? Math.sqrt((c1 * c1 * k1n) / (c * c * kn)) : Math.sqrt(k1n / kn);   // 能量通量守恆
        if (s > W) ampTab[i] *= 1 - smoothstep(0, 0.03, s - W);                                  // 岸線後漸漸收掉（海灘吸收）
        phi += kn * ds;
      }
    }
    const inZone = new Uint8Array(Nx * Ny), delay = new Float32Array(Nx * Ny), amp = new Float32Array(Nx * Ny);
    const sArr = new Float32Array(Nx * Ny).fill(-1), cells = [];
    for (let j = 0; j < Ny; j++) {
      const y = -this.domainHeight / 2 + (j - this.visibleOffsetJ) * this.dy;
      for (let i = 0; i < Nx; i++) {
        const x = -this.domainWidth / 2 + (i - this.visibleOffsetI) * this.dx;
        const s = (x - ax) * nx + (y - ay) * ny; if (s < 0) continue;
        const k = j * Nx + i; inZone[k] = 1; cells.push(k); sArr[k] = s;
        const l = (x - ax) * tx + (y - ay) * ty;
        if (kind === 'step') { delay[k] = dA + ((x - ax) * dirx + (y - ay) * diry) / c2n; amp[k] = T; }
        else { const ti = Math.min(nTab - 1, s / ds), i0 = Math.floor(ti), fr = ti - i0, i1 = Math.min(nTab - 1, i0 + 1);
          delay[k] = dA + (kt * l + phiTab[i0] * (1 - fr) + phiTab[i1] * fr) / omega; amp[k] = ampTab[i0] * (1 - fr) + ampTab[i1] * fr; }
      }
    }
    // forcing 要算的格子（act）：階梯＝背景在兩側都是離散方程的精確解，只有分界線附近 ±2 格有殘差；
    // 漸淺＝WKB 是近似，整個坡都要算。need＝act 加外圍一圈（算 ∇²B 用）。這樣省掉大半計算量。
    const active = new Uint8Array(Nx * Ny), need = new Uint8Array(Nx * Ny);
    const nearIface = k => { const i = k % Nx, j = (k - i) / Nx; for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) { const kk = (j + dj) * Nx + i + di; if (kk >= 0 && kk < Nx * Ny && inZone[kk] !== inZone[k]) return true; } return false; };
    for (let k = 0; k < Nx * Ny; k++) {
      const i = k % Nx, j = (k - i) / Nx; if (i < 1 || j < 1 || i >= Nx - 1 || j >= Ny - 1) continue;
      if (kind === 'beach') { if (inZone[k] || nearIface(k)) active[k] = 1; }
      else if ((inZone[k] && sArr[k] <= 2.5 * this.dx) || nearIface(k)) active[k] = 1;
    }
    const act = [], needList = [];
    for (let k = 0; k < Nx * Ny; k++) if (active[k]) { act.push(k); need[k] = 1; need[k - 1] = 1; need[k + 1] = 1; need[k - Nx] = 1; need[k + Nx] = 1; }
    for (let k = 0; k < Nx * Ny; k++) if (need[k]) needList.push(k);
    const cosd = new Float32Array(Nx * Ny), sind = new Float32Array(Nx * Ny);
    for (const k of cells) { cosd[k] = Math.cos(omega * delay[k]); sind[k] = Math.sin(omega * delay[k]); }
    this._bg = { kind, omega, inZone, delay, amp, cosd, sind, cells, act: Int32Array.from(act), need: Int32Array.from(needList), B0: new Float32Array(Nx * Ny), Bm: new Float32Array(Nx * Ny), Bp: new Float32Array(Nx * Ny) };
  }

  /** 目前時刻的發射「窗」：連續模式＝各個 on/off 時段，脈衝＝各次點發；給可分離的 sin 用。 */
  _emitWindows(t) {
    const cfg = this.sourceConfig, f = cfg.frequency, omega = 2 * Math.PI * f, phase = cfg.phase || 0, t0 = cfg.startTime || 0;
    const out = [];
    if (this._sourceMode === 'pulse') {
      const starts = this._pulseStarts || [t0], burst = this._pulseCount / f, rampD = Math.min(0.5 / f, burst / 2);
      for (const ps of starts) out.push({ S: Math.sin(omega * (t - ps) + phase), C: Math.cos(omega * (t - ps) + phase), on: ps, off: ps + burst, ramp: rampD, pulse: true });
    } else {
      const ramp = 0.5 / f;
      for (const iv of this._emitIntervals || []) out.push({ S: Math.sin(omega * (t - t0) + phase), C: Math.cos(omega * (t - t0) + phase), on: iv.on, off: iv.off, ramp, pulse: false });
    }
    return out;
  }

  /** 背景場在 zone 格 k、時刻 t 的值（用 _emitWindows(t) 算好的窗）。 */
  _bgZoneValue(k, t, wins) {
    const bg = this._bg, d = bg.delay[k], tE = t - d; let v = 0;
    for (let w = 0; w < wins.length; w++) {
      const win = wins[w];
      if (tE < win.on || (win.off !== null && tE > win.off)) continue;
      // 快速路徑：連續波、已經過了起頭的平滑段 → 不用算 smoothstep
      if (win.off === null && tE - win.on >= win.ramp) { v += win.S * bg.cosd[k] - win.C * bg.sind[k]; continue; }
      let env = smoothstep(0, win.ramp, tE - win.on);
      if (win.off !== null) env *= smoothstep(0, win.ramp, win.off - tE);
      v += env * (win.S * bg.cosd[k] - win.C * bg.sind[k]);
    }
    return bg.amp[k] * v;
  }

  /** 算這個 substep 的 forcing f（只在 act 格），其餘格 forcing 為 0。 */
  _computeBackgroundForcing(t) {
    const bg = this._bg, Nx = this.simGridSizeX, dt = this.fixedDt, cfg = this.sourceConfig, amp = cfg.amplitude;
    const { B0, Bm, Bp, inZone } = bg, now = this._incNow, prv = this._incPrev, nxt = this._incNext, f = this._fNow;
    const w0 = this._emitWindows(t), wm = this._emitWindows(t - dt), wp = this._emitWindows(t + dt);
    // B(t) 在 need 格（act 加外圍一圈）；B(t±dt) 只在 act 格。zone 格用透射／WKB，其餘用入射列
    const needL = bg.need, need = bg.act;
    for (let q = 0; q < needL.length; q++) { const k = needL[q]; B0[k] = inZone[k] ? amp * this._bgZoneValue(k, t, w0) : now[(k / Nx) | 0]; }
    for (let q = 0; q < need.length; q++) {
      const k = need[q];
      if (inZone[k]) { Bm[k] = amp * this._bgZoneValue(k, t - dt, wm); Bp[k] = amp * this._bgZoneValue(k, t + dt, wp); }
      else { const j = (k / Nx) | 0; Bm[k] = prv[j]; Bp[k] = nxt[j]; }
    }
    const useFlux = this._refractionSolverMode === 'fluxHarmonic' || this._refractionSolverMode === 'fluxArithmetic';
    if (useFlux) {
      const cX = this._refractionSolverMode === 'fluxArithmetic' ? this._c2FaceXArithmetic : this._c2FaceXHarmonic;
      const cY = this._refractionSolverMode === 'fluxArithmetic' ? this._c2FaceYArithmetic : this._c2FaceYHarmonic;
      for (let q = 0; q < need.length; q++) { const k = need[q], b = B0[k];
        const fx = cX[k] * (B0[k + 1] - b) - cX[k - 1] * (b - B0[k - 1]), fy = cY[k] * (B0[k + Nx] - b) - cY[k - Nx] * (b - B0[k - Nx]);
        f[k] = this._dtOverDx2 * (fx + fy) - (Bp[k] - 2 * b + Bm[k]); }
    } else {
      const al = this._alphaField;
      for (let q = 0; q < need.length; q++) { const k = need[q], b = B0[k];
        f[k] = al[k] * (B0[k - 1] + B0[k + 1] + B0[k - Nx] + B0[k + Nx] - 4 * b) - (Bp[k] - 2 * b + Bm[k]); }
    }
  }

  /** 每個 substep 開頭：備好 t±dt 的入射列、入射波的離散 ∇²，以及折射區背景場的 forcing。 */
  _prepareIncident(t) {
    this._syncEmitState(t);
    const now = this._incNow, nxt = this._incNext, prv = this._incPrev, lap = this._lapInc, Ny = this.simGridSizeY;
    this._incidentRow(t, now);
    this._incidentRow(t + this.fixedDt, nxt);
    this._incidentRow(t - this.fixedDt, prv);
    lap[0] = 0; lap[Ny - 1] = 0;
    for (let j = 1; j < Ny - 1; j++) lap[j] = now[j - 1] + now[j + 1] - 2 * now[j];
    if (this._bgDirty) this._buildBackgroundTables();
    if (this._bg) this._computeBackgroundForcing(t);
    this._incActive = true;
  }

  /**
   * 實驗性：'soft' 模式的 additive forcing，套用在 _stepFDTD() 算出
   * this.next 之後、buffer swap 之前（見 update()）。對應 PDE 的 forcing
   * term 型式（u_tt = c²∇²u + f(x,t)），不覆寫任何既有狀態，反射波跟
   * 注入的波在這裡是純粹的線性疊加。只有 Line Source 在
   * mode==='soft' 時會進到這裡，Point/Double/hard/velocity 都不受影響。
   */
  _injectSourcePost(t) {
    if (!this.sourceConfig || !this._sourceKernel || this._sourceKernel.length === 0) return;
    const cfg = this.sourceConfig;
    if (cfg.type !== 'line' || this._lineSourceInjectionMode !== 'soft') return;
    if (cfg.enabled === false) return;

    const dtSinceStart = t - (cfg.startTime || 0);
    if (dtSinceStart < 0) return;

    const { active, localT, envelope } = this._getPulseActiveWindow(dtSinceStart, cfg.frequency);
    if (!active) return;

    const omega = 2 * Math.PI * cfg.frequency;
    const phase = cfg.phase || 0;
    const gain = this._lineSourceGain.soft;
    const { next } = this;

    for (const group of this._sourceKernel) {
      const amp = cfg.amplitude * group.sign;
      const drive = gain * amp * envelope * Math.sin(omega * localT + phase);
      for (let k = 0; k < group.entries.length; k++) {
        const { idx, weight } = group.entries[k];
        next[idx] += drive * weight;
      }
    }
  }

  // ---------------------------------------------------------------------
  // FDTD 更新（在 SIM 網格上進行）
  // ---------------------------------------------------------------------

  /**
   * 單一 fixed-timestep substep，在 simGridSizeX × simGridSizeY 的陣列上運算。
   * sigma=0（可視水槽內部與大部分 padding 內側）：標準無阻尼波動方程。
   * sigma>0（padding 靠外側）：速度阻尼，next=(2-sigma)*current-(1-sigma)*previous+alpha*lap。
   * _obstacleMask=1（Plane Reflection 等邊界/障礙物格點）：MVP 版本直接
   * 釘死 u=0（Dirichlet），細節與已知代價見檔案開頭「Boundary / Obstacle
   * Mask 架構」說明。這一行是通用的，不會因為之後加 Slit/Obstacle 而變多。
   * 只有 sim 網格最外圈 1 格是寫死的硬牆。
   *
   * alpha 改成逐格點查表（this._alphaField），不是單一純量——這是
   * Refraction (Wave Speed Zone) Sprint 加的，讓波速可以隨空間變化
   * （cField[idx] = waveSpeed 或 waveSpeed*speedRatio）。沒有開
   * Refraction 時，_alphaField 每一格都等於原本那個純量 alpha，行為
   * 逐位元一致，不影響任何既有功能。
   */
  /**
   * 標準（非 flux）版本的核心迴圈，refraction 用 legacy 的
   * `alpha[idx]*lap` 公式。useNeumann 決定 obstacle 格點怎麼處理：
   * false（legacy reflection）→ 強制 0（Dirichlet）；true（neumannGhost）
   * → 沿用 _refreshGhostCells() 剛鏡射好的 current 值，不套用波動方程。
   *
   * useNeumann=false 這條路徑必須跟 fdtd-150 之前的 `_stepFDTD()`
   * 逐位元一致——obstacle 格點原本是「先算出 v 再蓋成 0」，這裡改成
   * `continue` 直接跳過 lap/v 的計算，兩種寫法對 next[idx] 的結果一樣
   * 都是 0（省下來的計算不影響輸出），純粹是效能寫法，不是行為改變，
   * 見 experiments/regression-check.mjs 的驗證。
   */
  _stepCore_legacy(useNeumann) {
    const {
      simGridSizeX: Nx,
      simGridSizeY: Ny,
      current,
      previous,
      next,
      _dampingMap,
      _obstacleMask,
      _alphaField,
      _incActive,
      _incNext,
      _lapInc,
    } = this;
    // analytic 平面波：障礙物格 u_s = −u_inc；波速 ≠ c₀ 的格子多 (α − α₀)·∇²u_inc
    //（有折射區背景場表時改用算好的 forcing 陣列 _fNow，見 _computeBackgroundForcing()）
    const r0 = (this.waveSpeed * this.fixedDt) / this.dx, alpha0 = r0 * r0;
    const fArr = _incActive && this._bg ? this._fNow : null;

    for (let j = 1; j < Ny - 1; j++) {
      const row = j * Nx;
      const lapIncJ = _incActive && !fArr ? _lapInc[j] : 0, incNextJ = _incActive ? -_incNext[j] : 0;
      for (let i = 1; i < Nx - 1; i++) {
        const idx = row + i;
        if (_obstacleMask[idx]) {
          next[idx] = _incActive ? incNextJ : (useNeumann ? current[idx] : 0);
          continue;
        }
        const lap =
          current[idx - 1] + current[idx + 1] + current[idx - Nx] + current[idx + Nx] - 4 * current[idx];
        const sigma = _dampingMap[idx];
        let v = (2 - sigma) * current[idx] - (1 - sigma) * previous[idx] + _alphaField[idx] * lap;
        if (fArr) v += fArr[idx];
        else if (lapIncJ !== 0) v += (_alphaField[idx] - alpha0) * lapIncJ;
        v *= SAFETY_DAMPING_PER_SUBSTEP;
        next[idx] = v;
      }
    }

    for (let i = 0; i < Nx; i++) {
      next[i] = 0;
      next[(Ny - 1) * Nx + i] = 0;
    }
    for (let j = 0; j < Ny; j++) {
      next[j * Nx] = 0;
      next[j * Nx + Nx - 1] = 0;
    }
  }

  /**
   * fdtd-150：Conservative Flux Form 版本的核心迴圈（見
   * _buildFluxFaceCoefficients() 的物理說明）。跟 _stepCore_legacy 只有
   * 「怎麼算空間項」不一樣（flux divergence vs c²·laplacian），時間項、
   * damping、obstacle 處理（useNeumann 參數）、邊界歸零完全比照
   * _stepCore_legacy，故意不共用同一個迴圈本體——保持兩份簡單、各自
   * 熱路徑乾淨，勝過用一堆 if 把兩種公式塞進同一個迴圈。
   */
  _stepCore_flux(useNeumann) {
    const {
      simGridSizeX: Nx,
      simGridSizeY: Ny,
      current,
      previous,
      next,
      _dampingMap,
      _obstacleMask,
      _dtOverDx2,
      _incActive,
      _incNow,
      _incNext,
    } = this;
    const c2FaceX = this._refractionSolverMode === 'fluxArithmetic' ? this._c2FaceXArithmetic : this._c2FaceXHarmonic;
    const c2FaceY = this._refractionSolverMode === 'fluxArithmetic' ? this._c2FaceYArithmetic : this._c2FaceYHarmonic;
    const c0sq = this.waveSpeed * this.waveSpeed;   // analytic 平面波：forcing ＝ flux(u_inc) − c₀²∇²u_inc
    const fArr = _incActive && this._bg ? this._fNow : null;   // 有折射區背景場表時用算好的 forcing

    for (let j = 1; j < Ny - 1; j++) {
      const row = j * Nx;
      const incNextJ = _incActive ? -_incNext[j] : 0;
      const dUp = _incActive && !fArr ? _incNow[j + 1] - _incNow[j] : 0, dDn = _incActive && !fArr ? _incNow[j] - _incNow[j - 1] : 0;
      const baseInc = c0sq * (dUp - dDn);
      for (let i = 1; i < Nx - 1; i++) {
        const idx = row + i;
        if (_obstacleMask[idx]) {
          next[idx] = _incActive ? incNextJ : (useNeumann ? current[idx] : 0);
          continue;
        }
        const uC = current[idx];
        const fluxX = c2FaceX[idx] * (current[idx + 1] - uC) - c2FaceX[idx - 1] * (uC - current[idx - 1]);
        const fluxY = c2FaceY[idx] * (current[idx + Nx] - uC) - c2FaceY[idx - Nx] * (uC - current[idx - Nx]);
        const sigma = _dampingMap[idx];
        let v = (2 - sigma) * uC - (1 - sigma) * previous[idx] + _dtOverDx2 * (fluxX + fluxY);
        if (fArr) v += fArr[idx];
        else if (dUp !== 0 || dDn !== 0) v += _dtOverDx2 * (c2FaceY[idx] * dUp - c2FaceY[idx - Nx] * dDn - baseInc);
        v *= SAFETY_DAMPING_PER_SUBSTEP;
        next[idx] = v;
      }
    }

    for (let i = 0; i < Nx; i++) {
      next[i] = 0;
      next[(Ny - 1) * Nx + i] = 0;
    }
    for (let j = 0; j < Ny; j++) {
      next[j * Nx] = 0;
      next[j * Nx + Nx - 1] = 0;
    }
  }

  _stepFDTD() {
    // analytic 平面波模式下障礙物固定走 Dirichlet（u_s = −u_inc），實驗性的 Neumann ghost 不套用
    const useNeumann = this._reflectionBoundaryMode === 'neumannGhost' && this._ghostCount > 0 && !this._incActive;
    const useFlux = this._refractionSolverMode === 'fluxHarmonic' || this._refractionSolverMode === 'fluxArithmetic';

    if (useNeumann) this._refreshGhostCells();

    if (useFlux) {
      this._stepCore_flux(useNeumann);
    } else {
      this._stepCore_legacy(useNeumann);
    }
  }

  /** 把 sim 網格中央的可視區裁切複製到 this.heights，render 層只讀這裡。 */
  _cropVisible() {
    const { gridSizeX, gridSizeY, simGridSizeX, visibleOffsetI, visibleOffsetJ, current, heights } = this;
    // analytic 平面波：畫面＝散射場＋入射波（入射波只跟 y 有關，一列一個值）
    const analytic = !!(this.sourceConfig && this.sourceConfig.type === 'line' && this._lineSourceInjectionMode === 'analytic');
    const inc = this._incNow;
    if (analytic) { this._syncEmitState(this.time); this._incidentRow(this.time, inc); }
    // 板子背面：物理上有吸收帶在吸散射波，畫面則直接畫平（老師 2026-11-08）
    let backFrom = -1, backTo = -1;
    if (analytic) {
      const cfg = this.sourceConfig, y0 = cfg.y || 0, dir = cfg.direction != null ? Math.sign(cfg.direction) || 1 : (y0 <= 0 ? 1 : -1);
      for (let j = 0; j < gridSizeY; j++) { const y = -this.domainHeight / 2 + j * this.dy; if (dir * (y0 - y) > 0.5 * this.dy) { if (backFrom < 0) backFrom = j; backTo = j; } }
    }
    // 折射分頁：入射側只畫入射波（不畫分界線的部分反射，不然會跟入射波疊出鋸齒狀側向調變；
    // 跟老師完美線圖「顯示反射分量」預設關閉一致）
    const srcSide = analytic && this._hideSourceSideScatter ? this._zoneSourceSideVisible : null;
    // 折射區背景場（透射波／WKB）：畫面＝u_s＋B，zone 格的 B 用表算，其餘用入射列
    if (analytic && this._bgDirty) this._buildBackgroundTables();
    const bg = analytic ? this._bg : null, wins = bg ? this._emitWindows(this.time) : null, ampA = bg ? this.sourceConfig.amplitude : 0;
    for (let j = 0; j < gridSizeY; j++) {
      const simRow = (j + visibleOffsetJ) * simGridSizeX + visibleOffsetI;
      const visRow = j * gridSizeX;
      if (j >= backFrom && j <= backTo && backFrom >= 0) { heights.fill(0, visRow, visRow + gridSizeX); continue; }
      const addRow = analytic ? inc[j + visibleOffsetJ] : 0;
      for (let i = 0; i < gridSizeX; i++) {
        const k = simRow + i;
        const add = (bg && bg.inZone[k]) ? ampA * this._bgZoneValue(k, this.time, wins) : addRow;
        heights[visRow + i] = (srcSide && srcSide[visRow + i]) ? add : current[k] + add;
      }
    }
  }

  update(dt) {
    const maxFrameDt = this.fixedDt * this.maxSubstepsPerFrame;
    this._accumulator += Math.min(dt, maxFrameDt);

    let substeps = 0;
    const perfStart = typeof performance !== 'undefined' ? performance.now() : 0;

    while (this._accumulator >= this.fixedDt && substeps < this.maxSubstepsPerFrame) {
      this._injectSource(this.time);
      this._stepFDTD();
      this._injectSourcePost(this.time); // 實驗性 soft 模式，其餘模式此呼叫是 no-op

      const tmp = this.previous;
      this.previous = this.current;
      this.current = this.next;
      this.next = tmp;

      this.time += this.fixedDt;
      this._accumulator -= this.fixedDt;
      substeps++;
    }

    this._cropVisible();

    this.lastSubsteps = substeps;
    if (typeof performance !== 'undefined') this.lastStepMs = performance.now() - perfStart;
  }

  reset() {
    this.current.fill(0);
    this.previous.fill(0);
    this.next.fill(0);
    this.heights.fill(0);
    this.time = 0;
    this._accumulator = 0;
    this._emitIntervals = null; this._emitOn = null; this._pulseStarts = null; this._incActive = false;   // analytic 平面波的發射紀錄一起歸零
    // fdtd-163：setSourceConfig() 現在會保留舊的 sourceConfig.startTime
    // （避免「setSourceConfig 被呼叫就把 triggerPulse() 設過的時刻悄悄
    // 蓋掉」，見該函式說明）——但這代表如果 reset() 不順便清掉它，一個
    // 「以前」設過的、現在已經過期（甚至比重設後的 time=0 還晚）的
    // startTime 會卡住 _injectSource() 的 `dtSinceStart<0` 判斷，讓
    // 波源永遠不會注入，直到有人手動再點一次「點發」。reset 本來就代表
    // 全新開始，這裡直接歸零，不需要額外的旗標去判斷「這次 reset 要不
    // 要保留 startTime」。
    if (this.sourceConfig) this.sourceConfig.startTime = 0;
  }

  /** 雙線性內插取樣，直接對可視水槽的 this.heights 取樣，跟過去行為一致。 */
  sampleHeight(x, y) {
    const { fi, fj } = this._worldToVisibleGrid(x, y);

    const i0 = Math.floor(fi);
    const j0 = Math.floor(fj);

    if (i0 < 0 || j0 < 0 || i0 >= this.gridSizeX - 1 || j0 >= this.gridSizeY - 1) {
      const ci = Math.min(Math.max(i0, 0), this.gridSizeX - 1);
      const cj = Math.min(Math.max(j0, 0), this.gridSizeY - 1);
      return this.heights[cj * this.gridSizeX + ci] ?? 0;
    }

    const i1 = i0 + 1;
    const j1 = j0 + 1;
    const tx = fi - i0;
    const ty = fj - j0;

    const h00 = this.heights[j0 * this.gridSizeX + i0];
    const h10 = this.heights[j0 * this.gridSizeX + i1];
    const h01 = this.heights[j1 * this.gridSizeX + i0];
    const h11 = this.heights[j1 * this.gridSizeX + i1];

    const hTop = h00 * (1 - tx) + h10 * tx;
    const hBottom = h01 * (1 - tx) + h11 * tx;
    return hTop * (1 - ty) + hBottom * ty;
  }

  getStats() {
    let min = Infinity;
    let max = -Infinity;
    let sum = 0;
    const h = this.heights;
    for (let k = 0; k < h.length; k++) {
      const v = h[k];
      if (v < min) min = v;
      if (v > max) max = v;
      sum += v;
    }
    return {
      time: this.time,
      min,
      max,
      mean: sum / h.length,
      substeps: this.lastSubsteps,
      stepMs: this.lastStepMs,
      paddingCellsX: this.paddingCellsX,
      paddingCellsY: this.paddingCellsY,
      simGridSizeX: this.simGridSizeX,
      simGridSizeY: this.simGridSizeY,
    };
  }
}
