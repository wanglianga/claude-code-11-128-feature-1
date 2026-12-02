# 内部 API 说明

本项目仅为浏览器前端，不暴露 HTTP API，因此**不提供 OpenAPI/Swagger 文档**（约束要求：仅当项目类型为“后端”时提供）。作为参考，下列是前端内部的关键接口（TypeScript）：

## 物理引擎（src/physics）

```ts
// 创建一局（冻结桌面副本）
function startShot(opts: { level: Level; emitter?: EmitterSettings; options?: Partial<EngineOptions> }): StartShotResult

// 从冻结桌面重开
function restartShot(session: ShotSession, options?: Partial<EngineOptions>): StartShotResult

// 固定物理步长推进一次
function stepSession(session: ShotSession): { contact: ContactRecord | null; undetermined: UndeterminedInfo | null }

// 引擎层：任意 dt（秒）推进；接触在精确时刻解析
function advanceBy(engine: Engine, dt: number): AdvanceResult

// 精确求交查询（宽相 -> 精确求交），返回最近接触或未定信息
function findNextContact(table: Table, state: SimState, index: BroadPhaseIndex): NextContactResult

// 统一事件查询：实体接触 + 传送门有向穿越（同刻/端点/未定共享规则）
function findNextEvent(table: Table, state: SimState, index: BroadPhaseIndex): NextEventResult

// 发射校验（实体内/边界拒绝；出口内/边界直接成功）
function validateLaunch(table: Table, pos: Vec2, vel: Vec2): { ok: boolean; errors: string[]; startsInExit: boolean }

// 存档 / 恢复
function makeSave(session: ShotSession, label: string, createdAt: number): SaveRecord
function restoreSession(save: SaveRecord, phase: PlayPhase): ShotSession

// 宽相对比
function compareBroadPhases(level: Level, options?: Partial<EngineOptions>): ComparisonReport
```

## IndexedDB（src/storage）

```ts
loadProject(): Promise<Project | null>
storeProject(project: Project): Promise<void>
loadSaves(): Promise<SaveRecord[]>
putSave(save: SaveRecord): Promise<void>
getSave(id: string): Promise<SaveRecord | null>
deleteSave(id: string): Promise<void>
exportAll(): Promise<{ project: Project | null; saves: SaveRecord[] }>
```

## 数据格式摘要

- `Level`: `{ id, name, version, tag: 'direct'|'bank'|'dense', description, table, emitter }`
- `Table`: `{ width, height, exit: { center, radius }, obstacles: (Segment|Disc)[] }`
  - `Segment`: `{ id, kind: 'segment', a: {x,y}, b: {x,y} }`
  - `Disc`: `{ id, kind: 'disc', center: {x,y}, radius }`
  - `PortalPair`: `{ id, name, doors: [PortalDoor, PortalDoor] }`（`Table.portals?: PortalPair[]`）
  - `PortalDoor`: `{ id, pairId, slot: 0|1, name?, center: {x,y}, u: {x,y}, n: {x,y}, a }`
    - `u` 为单位切向（命中偏移 `s = (p-center)·u`），`n` 为与之垂直的单位法向；`a` 为正半宽，同一对两扇门相同。
- `EmitterSettings`: `{ x, y, angleDeg, speed }`
- `SimState`: `{ time, pos, vel, status, contacts[], nextContactIndex, undetermined, stats, skipEntityId, skipAtTime, skipWindow, startedInExit, limitReason, portalTransits, skipPortalId, portalCycle }`
  - `status` 新增 `'portal-limit'`（达到 `EngineOptions.maxPortalTransits` 的预算停止）与 `'portal-cycle'`（重复门状态/无限零时间门链暂停）。
  - `stats` 新增 `portalTests`。
- `ContactRecord`: `{ index, time, entityId, entityKind, entityName, point, normal, incoming, outgoing, tangent, success, exactTests, broadPhaseCandidates, portal? }`
  - 穿门事件 `entityKind: 'portal'`，`portal: PortalTransit` 含 `{ portalIndex, pairId, pairName, entryDoorId, exitDoorId, entryLabel, exitLabel, doorNumber, s, halfWidth, entryPoint, exitPoint, chainDepth }`。
- `SaveRecord`: `{ id, createdAt, label, levelId, levelName, levelVersion, table, emitter, state, options, snapshotFrozen }`

## 传送门（src/physics/portals.ts）

```ts
// 有向横穿求解：仅 +n 侧 -> -n 侧、开区间 |s| < a 才返回；端点返回 endpoint:true；共线返回 collinear:true
solvePortalCrossing(origin: Vec2, vel: Vec2, door: PortalDoor, minT?: number): PortalCross | null

// 规定的速度变换：v' = (v·u入) u出 - (v·n入) n出（速率不变）
portalVelocityTransform(v: Vec2, entry: PortalDoor, exit: PortalDoor): Vec2

// 几何/校验/构造
doorEndpoints(door): { a: Vec2; b: Vec2 }          // center ± a·u
offsetS(p, door): number                           // (p-center)·u
pointAtS(door, s): Vec2                            // center + s·u
frameFromAngle(angleDeg): { u: Vec2; n: Vec2 }     // n = perp(u)
createPortalPair(input): PortalPair               // 由拖拽线段造门 A，自动配对门 B
validatePortalPair(pair, table): string[]          // 正交单位帧/同半宽/在桌面内/不与实体或出口重叠
validateTablePortals(table): string[]

// 重复门链的合成刚性变换（可选快路径）与晚到预计算的代际守卫
portalVelocityMatrix(entry, exit): PortalMatrix    // M = u出⊗u入 - n出⊗n入
composeChainFromEvents(table, events): ComposedChain  // 用逐门事件独立合成并核对速度
new ChainPrecomputeGuard<T>()                     // begin()/commit(token,value)：旧代际结果返回 null
```

引擎统一事件查询 `findNextEvent(table, state, index)` 在原有实体接触之外合并传送门穿越，共享 `CONTACT_TIME_TOLERANCE` 的同刻/端点/未定判定；`advanceBy` 对穿门以零耗时在同一物理时刻完成“记录事件 →  relocation 到出口同 s → 变换速度 → 预算/循环检测”。出口门的零时刻回穿由 `state.skipPortalId` 与方向规则双重忽略，之后真实横穿仍生效。

编辑器纯函数在 `src/state/edits.ts`：`addPortalPairFromSegment`（非法重叠返回 errors 且不改关卡）、`updatePortalDoor`（半宽改动同步整对）、`movePortalDoorBy`（夹紧桌面）、`resizePortalDoorEndpoint`、`flipPortalDoorDirection`、`removePortalPair`、`renamePortalPair`、`findPortalDoor`、`portalValidationErrors`；撤销/重做栈在 `src/state/history.ts`（`EditHistory`，支持拖拽合并）。

