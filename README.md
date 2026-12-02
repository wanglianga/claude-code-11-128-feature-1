# Marble Lab — 质点弹珠关卡编辑与试玩台

用 React + TypeScript + Canvas + IndexedDB 构建的浏览器弹珠关卡编辑与试玩台。

本题把弹珠视为**无半径质点**：没有重力、没有摩擦，速度恒定；物理时间统一以秒计。桌面是二维直角坐标（x 向右，y 向下，与 Canvas 一致）。边界与障碍是不可穿越的**有限线段**与**实心圆盘**，出口是**吸收圆盘**，碰到即成功。在此基础上实现了**成对有向传送门**：斜放的门把弹珠按规定的刚性方向映射送到配对门，并在日志中逐次展开门号、入出位置与物理时刻。

> 这是一个前端（全栈可运行的单页应用，无后端服务），按约束**不提供 Swagger/OpenAPI UI**。

---

## 1. 功能一览

| 能力 | 说明 |
| --- | --- |
| 关卡编辑 | 拖动画布中的线段/圆盘改变位置；选中线段可拖端点改长度与方向、滚轮绕端点旋转；圆盘边缘手柄缩放半径；可新增/删除机关、移动发射点与出口、修改半径 |
| **成对有向传送门** | 每扇门由中心、单位切向 `u`、单位法向 `n`、正半宽 `a` 给出，同对两门同半宽；「新传送门对」工具拖出门 A 即自动生成门 B；可逐门改中心/方向角/半宽（半宽同步整对）、翻转触发侧、重命名、删除整对；门与实体障碍或出口重叠时**编辑即拒绝**并提示 |
| **穿门语义与日志** | 仅从 `+n` 侧向 `−n` 侧横穿**开区间** `|s|<a` 触发；端点命中按父任务规则进入「未定」暂停，背面通过不触发；入口点 `中心+s·u`，出口点 `出口中心+s·u出口`（s 保持）；速度变换 `v′=(v·u入)u出−(v·n入)n出`，速率不变、耗时为零、不加帧；出口门零时刻回穿忽略，其后真实横穿仍生效 |
| **预算与循环防护** | 每局可设「单局穿门预算」（默认 12），达到上限以 `portal-limit` **预算停止**（明确不是无解/成功）；检测到重复门状态或无限零时间门链时以 `portal-cycle` 暂停并展开门序 |
| 编辑历史 | 所有编辑（含传送门增删改、配对替换）进入撤销/重做栈，`Ctrl+Z` / `Ctrl+Shift+Z`（或 `Ctrl+Y`）与侧栏按钮可用；拖拽按手势合并为一步 |
| 发射设置 | 发射点 (x, y)、角度（0° 向右、90° 向下）、速度（unit/s），逐项可编辑，也可在画布点选 |
| 试玩 | 发射 / 继续 / 暂停 / **单步** / **重开本局** / 清除试玩；固定物理步长可选 1/60、1/120、1/240、1/480 秒 |
| 事件日志 | 接触与穿门统一时间序日志：序号、时刻、机关/门号、命中点、法线、入射/出射速度、是否擦过/成功、精确求交次数；穿门行额外给出配对门、s、入/出坐标与门序 |
| 轨迹绘制 | 真实飞行段为青色折线；传送跳变绘制成独立的品红虚线箭头链接，入口/出口各有标记与出射方向箭头，不会把瞬移画成普通飞行 |
| 未定接触 | 时间差 ≤ 1e-9 的多处接触、线段/传送门端点命中、法线不能确定时**暂停并列出候选**，不做先后选择 |
| 存档 / 恢复 | 写入 IndexedDB：物理时间、位置、速度、下一事件序号、完整接触/穿门日志、**冻结桌面（含门对）**、关卡版本；恢复后球路与门序确定性延续 |
| 工程恢复 | 关卡列表、机关、传送门、发射设置、当前关卡随编辑自动持久化到 IndexedDB；刷新后自动恢复 |
| 宽相对比 | 同一发球分别用「逐个扫描」与「空间哈希」跑完，对比精确求交次数（传送门求解不计入宽相候选但单独计数） |
| 内置关卡 | 「直接到达」「反弹到达」「密集圆盘」「**传送门循环**」四张示例关卡；传送门循环用题面规范帧（A: u=(1,0),n=(0,1)；B: u=(0,1),n=(-1,0)）与三块回程斜板，默认预算下可观察预算停止，精确对称构型下可观察循环暂停 |

---

## 2. 物理模型与实现要点

核心代码在 `src/physics/`：

- `intersect.ts` — 解析求交（**不使用帧末位置判断穿越**）
  - 线段：射线与有限线段解一次线性方程，取第一个正时间交点；命中点在端点时返回 `endpoint` 标记（法线不唯一）。
  - 圆盘：解二次方程 `|o + vt − c|² = r²`。**只把进入边界的根当作接触**（接触后反射必然离开；同一条弦的出口根不是新事件）；双根判为**擦过**，记录但不改速度。
  - 反射：`v新 = v旧 − 2(v旧·n)n`，`n` 为命中点单位法线（线段法线按出射方向定向）。
- `engine.ts` — `findNextContact` 精确求交 + 时间窗判定
  - 收集所有候选接触，按时刻排序；最早者胜出。
  - 若与最早接触时间差 ≤ `1e-9` 秒存在多处接触，或最早接触是线段端点 / 共线 / 退化法线，**返回 `undetermined` 并暂停**。
  - **反弹后排除刚发生的零时间接触**：只排除“仍站在该机关表面”的重复检测（几何判定 `pointOnSurface`），而不是用位置偏移跳过，因此贴着墙的薄障碍不会被大步跨过。
  - 线段端点必须不同、圆盘半径必须为正：编辑与发射前均校验。
- `space.ts` — 宽相
  - `ScanIndex`：逐个扫描（全量精确求交）。
  - `SpatialGridIndex`：均匀网格，先按“扫掠线段经过的网格”和实体 AABB 排除；**每次重建都按当前几何重建边界**，拖入旧路线的机关也会被正确进入索引。
- `shot.ts` — 一局试玩的生命周期
  - **开始一局会冻结桌面**（`cloneTable`），此后编辑当前关卡**不会改变本局**；需要新结果请重新点「发射」。
  - 「重开本局」按**冻结桌面**从 t=0 重放，反弹顺序与首次一致。
  - 发射点在实体内部或其边界上拒绝；若已在出口内部（含边界），直接判定成功。
- `diagnostics.ts` — 两种宽相的精确求交次数对比。
- `portals.ts` — 传送门领域模型与全部纯逻辑：
  - `solvePortalCrossing` 对门的有向直线做解析求解：`d(t)=n·(o+vt−c)`，仅当 `v·n<0`（`+n→−n`）且交点切向参数 `|s|<a` 时触发；`|s|≈a` 返回 `endpoint`（交引擎按父任务规则判未定），轨迹共线返回 `collinear`，`−n→+n` 背面横穿返回 `null`。
  - `portalVelocityTransform` 实现题面变换；因 `{u,n}` 标准正交，`|v′|=|v|` 严格守恒；规范例 `u入=(1,0),n入=(0,1)`、`u出=(0,1),n出=(−1,0)`、`v=(2,−3)` → `(−3,2)`，且 `s` 不变。
  - `validatePortalPair/validateTablePortals` 校验有限坐标、单位正交帧、同对同半宽、门段在桌面内、与全部实体（墙/线段/圆盘）及出口圆盘不重叠；编辑器提交与发射校验都会调用，非法编辑被拒绝。
  - `portalVelocityMatrix/composeChainFromEvents` 提供重复门链的刚性变换合成与「逐门事件独立合成、逐门核对速度」的 parity 工具；`ChainPrecomputeGuard` 是代际令牌守卫，旧预计算晚到的结果会被丢弃（运行时本身是对冻结桌面的同步执行，不存在异步预计算串台）。
- `engine.ts` — 在原 `findNextContact`（实体专用，供宽相测试）之外新增统一 `findNextEvent`：把实体接触与传送门穿越放进同一时间排序与 `1e-9` 容差/端点/同刻判定；`advanceBy` 解析到穿门时刻后，在**同一物理时刻**追加 `entityKind:'portal'` 的完整事件、把状态迁到出口同 `s` 点、替换速度，并依次执行零时间链重复键检测、跨圈重复门状态检测、`maxPortalTransits` 预算判定。
- `state/history.ts` — 通用快照撤销栈 `EditHistory`，支持按 coalesce key 把一次拖拽的连续提交合并为一个撤销步。

**传送门执行语义（逐门直接执行，完整保留每次门事件）**：本实现选择「逐门求交、逐门展开」作为唯一运行时路径——每次穿门都写入日志并驱动渲染，不做删事件换速度的合成捷径；`portals.ts` 的链合成工具用于独立校验与未来的批量快路径，二者在 `tests/portal.test.ts`、`tests/portal-workflow.test.ts` 中做了逐事件等价核对（scan/bvh 两宽相结果也完全一致）。

**物理时间与渲染分离**：渲染循环（`useAnimationTick`）只提供真实流逝时间；物理只按**固定整步长**推进，暂停后的「单步」每次恰好推进一个步长，桌面上显示的时间按 1e-6 秒精度可核对。穿门不推进时间（零耗时），因此不会额外消耗一帧或一个步长。

---

## 3. 本地开发

预装运行时：Node 22（`/opt/node-22/bin/node`、`npm`）。Python/Java/Go/Postgres/Redis 本题不需要。

```bash
# 安装依赖（已配置镜像 https://registry.npmmirror.com）
npm install

# 开发服务器
npm run dev          # http://localhost:5173

# 类型检查 + 生产构建
npm run build

# 预览生产构建（Vite preview）
npm run preview      # http://localhost:4173

# 或用同款零依赖静态服务（与 Docker 运行阶段一致）
npm run build && node server.mjs   # http://localhost:4173
```

> 首次进入会自动写入四张示例关卡到 IndexedDB（含「传送门循环」）。若想从空库重新开始，可在浏览器 DevTools → Application → IndexedDB 删除 `marble-lab` 数据库，或点击右上角「恢复示例」。

---

## 4. Docker 一键启动

多阶段构建（Node 22 Alpine）。运行阶段用**零依赖**的 Node 内置静态服务 `server.mjs` 提供构建产物（含 SPA 回退），监听 `0.0.0.0:4173`，并带健康检查：

```bash
# 方式一：docker compose（推荐）
docker compose up --build -d
# 浏览器打开 http://localhost:4173

# 方式二：docker 直接构建/运行
docker build -t marble-lab .
docker run --rm -p 4173:4173 marble-lab
```

可通过构建参数切换 npm 源（默认 npmmirror）：

```bash
docker build --build-arg NPM_REGISTRY=https://registry.npmjs.org -t marble-lab .
```

---

## 5. 测试账号

本项目是纯浏览器单页应用，**没有登录/账号系统**，因此无测试账号。所有数据保存在当前浏览器的 IndexedDB（数据库名 `marble-lab`），不同浏览器或隐私窗口互不影响。

---

## 6. 验证方式（全部为实际执行过的验证）

### 6.1 单元测试（必须）

```bash
npm test
```

覆盖（`tests/`，共 **46** 个用例、**9** 个文件，全部通过；`npm run typecheck` 与 `npm run build` 同样通过）：

- `physics.test.ts`
  - 高速弹珠命中**薄线段**不会被帧跨越（5000 unit/s，命中时刻精确为 `350/5000`）；
  - **斜撞圆盘**按 `v − 2(v·n)n` 计算，出射方向背离圆心；
  - **擦过圆盘**记为 tangent 且速度不变，同一擦过不重复触发；
  - **线段端点命中**判定为 `undetermined` 并暂停；
  - **同刻双接触**（两面相距 1e-10）判定为未定并列出候选；
  - 发射点在实体内/边界上被拒绝、在出口内直接成功；
  - 粗步长与 1/240 细步长推进到同一时刻结果一致（位置差 < 1e-9，接触序列一致）。
- `portal.test.ts`（9 例）
  - 题面规范帧 `(1,0)/(0,1)` 入、`(0,1)/(−1,0)` 出，`(2,−3) → (−3,2)` 且速率守恒；
  - 整局推进到穿门瞬间：事件时刻 `t=20`、`s=40`、入口 `(440,300)`、出口 `(700,340)`，状态零耗时迁到出口且速度变换正确；
  - 仅 `+n→−n` 开区间触发：背面/反向不触发，端点 `|s|=a` 标记 endpoint，区间外不命中；
  - 出口门零时刻回穿不产生重复事件，后续飞行仍只记录一次穿门；
  - 种子循环关预算 3 次 → `portal-limit` 且 `portalTransits===3`、原因含「预算」；
  - 精确 45° 回程链闭合的自定义桌面在第 2 次同门状态重复时 → `portal-cycle` 暂停；
  - 门与出口/障碍重叠被 `validateTablePortals` 拒绝；`createPortalPair` 从拖拽生成同半宽规范帧；
  - `composeChainFromEvents` 的合成矩阵与逐门记录速度一致、速率比为 1；`ChainPrecomputeGuard` 使旧代际预计算返回 null。
- `portal-workflow.test.ts`（6 例）
  - 种子传送门关卡通过 `startShot` 发射校验并经 session API 到达预算停止；
  - **链中间存档→恢复**：恢复后的穿门签名（门对/门号、s、入出点、出射速度、时刻）与存档完全一致，继续跑到终局后与未中断会话的完整门序逐事件相等，且每个出口点都满足 `出口中心+s·u出口`、每次穿门速率守恒；
  - scan 与 bvh 两宽相在传送门关卡上的状态与完整穿门签名完全一致；
  - 拖拽段压到实心圆盘时 `addPortalPairFromSegment` 返回重叠错误且不改关卡；半宽编辑同步两门、移动夹紧桌面、删除整对；`EditHistory` 的 undo/redo 与拖拽合并语义。
- `advanced.test.ts`
  - 机关被移入旧路线后新一局结果改变，且空间索引能命中移动后的机关；
  - 存档后恢复，继续推进得到**完全一致的接触序列**（`sameContactSequence`，含传送门字段比对）；
  - 编辑当前关卡后，进行中的试玩仍使用**冻结桌面**，且该局重放一致；
  - **密集桌面**下空间哈希精确求交次数显著少于逐个扫描，且结果一致。
- `edge.test.ts`
  - 反弹恰好落在步长边界（t=0.75=180×1/240）时，同一面墙**只触发一次**、不卡住；
  - 发射点正好在出口边界按“碰到即成功”处理；
  - 端点命中 / 共线沿线段运动 → 未定；
  - 连续穿越多个圆盘的接触序号唯一；
  - 贴墙 0.5 单位的薄线段不会被大步位置偏移跳过。
- `graze-sweep.test.ts`
  - 以 5 单位步长扫掠 21 条平行轨迹的命中参数：**仅当正切（off=±r）时记为 tangent 且速度不变**，其余内部命中均只产生一次反射；斜撞圆盘速度大小守恒（镜面反射等距）。
- `diagnostics.test.ts`（密集型与稀疏型宽相对比）、`storage.test.ts`（fake-indexeddb 环境验证 IndexedDB 读写/恢复/删除）、`seed-levels.test.ts`（内置关卡按文档解可达）。

### 6.2 浏览器端到端（真实 Chromium，已实际执行）

`e2e/` 下的脚本使用 Playwright 驱动真实 Chromium 对 `preview`/静态服务构建执行交互检查。脚本为**开发期验证工具**，不参与运行时。本环境无系统 Chromium，已在 `/tmp/pw128` 安装 Playwright 1.49 与 Chromium 1148（headless shell），并把 Debian 12 的少量运行库（`libgbm1/libxkbcommon0/libatk*` 等）以 `apt-get download` + `dpkg-deb -x` 解包到 `/tmp/chrome-libs`，运行时带 `LD_LIBRARY_PATH`；服务用 `node server.mjs` 起在 `127.0.0.1:4173`。

```bash
npm run build && node server.mjs            # 终端 A：http://127.0.0.1:4173
LD_LIBRARY_PATH=/tmp/chrome-libs/usr/lib/x86_64-linux-gnu \
  node e2e/portals.mjs http://127.0.0.1:4173
```

实际执行结果（最终构建）：

- `e2e/portals.mjs`（新增传送门专项）：**17/17** 通过——4 个关卡标签与传送门标签可见、画布检出品红门体像素、预算设为 3 后相位变为「穿门预算停止」且底部预算横幅出现、日志恰好 3 条 `.contact.portal-contact` 并含「入口门 A→出口门 B」、`s=`/入出坐标/入射出射速度、穿门指标为 3、无发射错误与控制台错误；随后用「新传送门对」工具在画布拖出第二对（列表 1→2、出现创建 toast），`Ctrl+Z` 撤销（2→1）、`Ctrl+Shift+Z` 重做（1→2），全程无控制台错误。
- `e2e/playwright.mjs`：**13/13** 通过（4 个关卡标签、直接/反弹关卡成功、暂停 + 单步每次精确 +1/240 秒、存档列表、刷新后工程与存档恢复、无控制台错误）。
- `e2e/scenarios.mjs`：**9/9** 通过（诊断对比表、编辑后冻结横幅、按冻结桌面重开一致、精密存档恢复物理时间）。
- `e2e/undetermined.mjs`：输出 `pill: 接触未定`、`candidates: 2`、`contacts: 0`、`errors: 0`（同刻双接触暂停、列出 2 候选、不自动判定）。

另外用 Playwright 截图人工核对了传送门预算终局画面：两扇品红有向门（含 `u` 方向箭头、`+n` 法向箭头、A/B 标签）、门对虚线弧形连接与名称、品红虚线瞬移链、各接触序号标记、琥珀色预算停止弹珠与底部预算原因横幅均正确；画布中文在补齐 `"Noto Sans SC Variable"` 字体栈并在字体加载后重绘后正常显示。

本环境实测的密集关卡宽相对比（基线能力，未改动）：逐个扫描精确求交 **10758** 次 vs 空间哈希 **420** 次（约 96% 被避免），两宽相结果一致（见右侧「精确求交对比」面板）。

### 6.3 Docker 配置说明（本环境无 Docker 守护进程，未实际执行 docker build）

本工作区没有安装 Docker CLI/守护进程（`which docker` 为空、无 `/var/run/docker.sock`），因此未实际执行 `docker build`/`docker compose up`。为给出可信证据，已按 Dockerfile 运行阶段的等价方式验证：

- `npm run build`（含 `tsc --noEmit`）在本容器实际成功，产出 `dist/`（JS ~327 KB / gzip ~102 KB，CSS ~122 KB，含子集化 Noto Sans SC 字体）。
- 运行阶段使用的零依赖 `server.mjs` 正是当前验证所用服务：`node server.mjs` 监听 `0.0.0.0:4173`，`curl http://127.0.0.1:4173/` 返回 `HTTP 200` 且标题正确；上述全部浏览器 e2e 都打在该服务上。
- Dockerfile 构建阶段命令（`npm ci` + `npm run build`）与本机一致；本次功能**未新增任何运行时/构建依赖**（撤销栈与门链合成均为项目内纯 TS），`package.json`/锁文件依赖集合未变。

请在有 Docker 的环境按第 4 节命令构建运行；Compose 已配置 `4173:4173` 端口、`restart: unless-stopped` 与健康检查。

### 6.4 需要手动确认的交互

- **拖动机关**：在画布拖动线段/圆盘；选中后拖端点、圆盘边缘手柄。
- **编辑后新一局**：拖动机关后点「发射」用新桌面开局；「重开本局」按冻结桌面重放（工具栏显示「冻结桌面 v{版本}」）。
- **调整发射角**：修改角度/速度输入，或拖画布上的发射角手柄（发射点右侧 90 单位处的绿色手柄）。
- **同刻接触 / 端点命中**：新增两条水平线段，令其纵坐标相差 1e-10 并让弹珠竖直撞上；或让弹珠正对线段端点发射，都会进入「接触未定」暂停并列出候选。
- **传送门**：切到「传送门循环」关卡直接发射（默认预算 12；可在「物理与播放」把穿门预算改成 3 快速看到预算停止），观察日志中每次「门 N · #序号」的入/出位置、s 与速度变换，以及画布上的品红虚线瞬移链；用「新传送门对」在空白处拖出门 A 可创建第二对（若与障碍/出口重叠会被拒绝并 toast 提示）；选中门后可改中心/切向角/半宽、翻转触发侧；`Ctrl+Z` 撤销创建。把两块门调成严格闭合的对称回路时，运行会在重复门状态处暂停（`portal-cycle`）。

---

## 7. 数据模型（存档字段）

`SaveRecord` 保存：

| 字段 | 含义 |
| --- | --- |
| `state.time` | 物理时间（秒） |
| `state.pos` / `state.vel` | 位置与速度（unit 与 unit/s） |
| `state.nextContactIndex` | 下一统一事件序号（接触与穿门共用） |
| `state.contacts[]` | 完整事件日志（序号、时刻、机关/门、点、法线、入射/出射、tangent、success；穿门行带 `portal: PortalTransit`） |
| `state.portalTransits` / `state.skipPortalId` / `state.portalCycle` | 穿门计数、出口门零时刻回穿排除、循环检测信息 |
| `state.status` | `flying / won / undetermined / contact-limit / portal-limit / portal-cycle` |
| `table` | **冻结桌面**（本局开始时的几何快照，含 `portals: PortalPair[]`） |
| `emitter` | 发射设置 |
| `levelVersion` | 存档时的关卡版本 |
| `options` | 固定步长、宽相、`maxContactsPerTick`、`maxPortalTransits` |

`Table.portals` 为 `PortalPair[]`：`{ id, name, doors: [PortalDoor, PortalDoor] }`，`PortalDoor = { id, pairId, slot: 0|1, name?, center, u, n, a }`（`u/n` 单位正交，`a` 为正半宽，同对相等）。旧存档/旧工程缺少 `portals` 时按空数组处理，`cloneSimState` 对新增字段均有默认值，恢复旧档不会崩溃。

恢复时用冻结桌面重建引擎；因物理确定性（精确求交 + 固定步长 + 固定事件序号 + 纯函数传送变换），从存档继续与从开局跑到同一时刻的球路、门序与出口结果一致（见 `advanced.test.ts`、`storage.test.ts`、`portal-workflow.test.ts`）。

---

## 8. 目录结构

```
src/
  physics/       几何、求交、引擎（含统一事件查询）、传送门、宽相、试玩生命周期、宽相对比
  state/         编辑器状态（useLab）、纯函数编辑操作（edits，含传送门）、撤销栈（history）
  render/        Canvas 渲染（纯显示，不含物理；门/轨迹跳转/事件标记）
  components/    Canvas 编辑器、侧栏（含传送门检查器与事件日志）、工具栏、表单控件
  levels/        内置关卡（含传送门循环）与参考解
  storage/       IndexedDB（idb）
  runtime/       渲染帧循环（与物理分离）
tests/           Vitest 单元测试（9 个文件、46 例，含 portal / portal-workflow）
e2e/             真实 Chromium 端到端脚本（playwright / scenarios / portals / undetermined，开发期）
server.mjs     生产静态服务（零依赖，与 Docker 一致）
Dockerfile / docker-compose.yml
```

---

## 9. 内部 API

纯前端项目不提供 HTTP API / Swagger（约束仅要求后端提供 OpenAPI）。前端内部关键接口与数据格式见 `docs/api.md`。

---

## 10. 技术栈

React 19 · TypeScript 5.9（strict）· Vite 8 · Canvas 2D · idb 8（IndexedDB）· Vitest 5 · 内置 Noto Sans SC 网页字体（中文在无中文系统字体的环境下也能正常显示）。
