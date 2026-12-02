import { useState } from 'react'
import type { Level, SaveRecord, SimState, UndeterminedInfo, PortalCycleInfo, PortalPair, PortalDoor } from '../physics/types'
import { isSegmentEntity, isDiscEntity } from '../physics/types'
import type { Selection } from '../render/draw'
import type { ComparisonReport } from '../physics/diagnostics'
import type { EditMode, SpeedPreset } from '../state/useLab'
import { NumberField, TextField } from './fields'
import { validateEntity } from '../physics/engine'
import { findPortalDoor, portalValidationErrors, type PortalPatch } from '../state/edits'

interface SidebarProps {
  level: Level
  levels: Level[]
  selection: Selection
  editMode: EditMode
  showGrid: boolean
  tickSeconds: number
  broadPhase: 'scan' | 'bvh'
  speed: SpeedPreset
  portalBudget: number
  saves: SaveRecord[]
  comparison: ComparisonReport | null
  phase: string
  hasSession: boolean
  snapshot: SimState | null
  stepCount: number
  engineStats: { exactTests: number; broadPhaseCandidates: number; events: number; portalTests?: number } | null
  undetermined: UndeterminedInfo | null
  portalCycle: PortalCycleInfo | null
  portalTransits: number
  canUndo: boolean
  canRedo: boolean
  onRename: (name: string) => void
  onDescription: (description: string) => void
  onSetEmitter: (patch: Record<string, unknown>) => void
  onUpdateObstacle: (id: string, patch: Record<string, unknown>) => void
  onMoveExit: (center: { x: number; y: number }, radius?: number) => void
  onDeleteSelected: () => void
  onSetEditMode: (mode: EditMode) => void
  onToggleGrid: () => void
  onSetBroadPhase: (mode: 'scan' | 'bvh') => void
  onSetSpeed: (speed: SpeedPreset) => void
  onSetTick: (tick: number) => void
  onSetPortalBudget: (budget: number) => void
  onCompare: (level: Level) => void
  onSave: (label: string) => void
  onRestore: (id: string) => void
  onDeleteSave: (id: string) => void
  onDuplicate: () => void
  onDeleteLevel: () => void
  onAddLevel: (kind: 'empty' | 'template') => void
  onUndo: () => void
  onRedo: () => void
  onSelect: (selection: Selection) => void
  onUpdatePortalDoor: (doorId: string, patch: PortalPatch) => void
  onFlipPortalDoor: (doorId: string) => void
  onRenamePortalPair: (pairId: string, name: string) => void
  onDeletePortalPair: (pairId: string) => void
  onToast: (text: string, kind?: 'ok' | 'error' | 'info') => void
}

export function Sidebar(props: SidebarProps) {
  const { level, selection } = props
  const selectedObstacle =
    selection.id ? level.table.obstacles.find((o) => o.id === selection.id) ?? null : null
  const selectedPortal = selection.type === 'portal' ? findPortalDoor(level, selection.id) ?? null : null
  const [saveLabel, setSaveLabel] = useState('')
  const [editingName, setEditingName] = useState(false)
  const issues: string[] = []
  if (selectedObstacle) {
    const problem = validateEntity(selectedObstacle)
    if (problem) issues.push(problem)
  }
  const portalIssues = portalValidationErrors(level)

  return (
    <aside className="sidebar">
      <LevelCard {...props} editingName={editingName} setEditingName={setEditingName} />
      <EmitterCard {...props} />
      <SelectedCard
        {...props}
        selectedObstacle={selectedObstacle}
        selectedPortal={selectedPortal}
        issues={issues}
        portalIssues={portalIssues}
      />
      <PortalPairsCard {...props} />
      <PlaybackCard {...props} />
      <ContactCard {...props} />
      <DiagnosticsCard {...props} />
      <SaveCard {...props} saveLabel={saveLabel} setSaveLabel={setSaveLabel} />
    </aside>
  )
}

function Card({ title, extra, children }: { title: string; extra?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="card">
      <div className="card-head">
        <h2>{title}</h2>
        {extra}
      </div>
      <div className="card-body">{children}</div>
    </section>
  )
}

function LevelCard({
  level,
  levels,
  onRename,
  onDescription,
  onDuplicate,
  onDeleteLevel,
  onAddLevel,
  editingName,
  setEditingName,
  onSetEditMode,
  editMode,
  showGrid,
  onToggleGrid,
  onUndo,
  onRedo,
  canUndo,
  canRedo,
}: SidebarProps & { editingName: boolean; setEditingName: (v: boolean) => void }) {
  const portalCount = level.table.portals?.length ?? 0
  return (
    <Card
      title="关卡"
      extra={<span className="pill cool">v{level.version}</span>}
    >
      {editingName ? (
        <TextField label="关卡名称" value={level.name} onChange={onRename} wide />
      ) : (
        <div className="hrow" style={{ justifyContent: 'space-between' }}>
          <div>
            <div style={{ fontWeight: 600 }}>{level.name}</div>
            <div className="tiny">
              {tagLabel(level.tag)} · {level.table.obstacles.length} 个机关 · {portalCount} 对传送门
            </div>
          </div>
          <button className="btn small ghost" onClick={() => setEditingName(true)}>
            改名
          </button>
        </div>
      )}
      <TextField label="关卡说明" value={level.description} onChange={onDescription} wide />
      <div className="hrow">
        <button className="btn small" onClick={() => onAddLevel('empty')}>＋ 空白关卡</button>
        <button className="btn small" onClick={() => onAddLevel('template')}>＋ 反弹模板</button>
        <button className="btn small" onClick={onDuplicate}>复制当前</button>
        <button
          className="btn small danger"
          disabled={levels.length <= 1}
          onClick={onDeleteLevel}
        >
          删除
        </button>
      </div>
      <div className="section-title">
        <span>编辑工具</span>
        <span className="hrow" style={{ gap: 4 }}>
          <button className="btn tiny-btn" disabled={!canUndo} onClick={onUndo} title="撤销 (Ctrl+Z)">
            ↶ 撤销
          </button>
          <button className="btn tiny-btn" disabled={!canRedo} onClick={onRedo} title="重做 (Ctrl+Shift+Z)">
            ↷ 重做
          </button>
        </span>
      </div>
      <div className="chips">
        <button className={`tool ${editMode === 'select' ? 'active' : ''}`} onClick={() => onSetEditMode('select')}>
          选择 / 拖动
        </button>
        <button className={`tool ${editMode === 'add-segment' ? 'active' : ''}`} onClick={() => onSetEditMode('add-segment')}>
          新线段
        </button>
        <button className={`tool ${editMode === 'add-disc' ? 'active' : ''}`} onClick={() => onSetEditMode('add-disc')}>
          新圆盘
        </button>
        <button className={`tool portal-tool ${editMode === 'add-portal' ? 'active' : ''}`} onClick={() => onSetEditMode('add-portal')}>
          新传送门对
        </button>
        <button className={`tool ${editMode === 'place-emitter' ? 'active' : ''}`} onClick={() => onSetEditMode('place-emitter')}>
          发射点
        </button>
        <button className={`tool ${editMode === 'place-exit' ? 'active' : ''}`} onClick={() => onSetEditMode('place-exit')}>
          出口
        </button>
      </div>
      <label className="inline-check">
        <input type="checkbox" checked={showGrid} onChange={onToggleGrid} />
        显示网格
      </label>
      <div className="help">
        拖动画布中的线段/圆盘改变位置；选中线段拖端点改长度方向、滚轮旋转。选「新传送门对」后在画布拖出<span className="portal-text">门 A</span>（线段方向即切向 u，半长即 a），自动生成同半宽的<span className="portal-text">门 B</span>；选中门可改中心/方向/半宽、翻转触发侧。所有编辑可用 Ctrl+Z 撤销。
      </div>
    </Card>
  )
}

function EmitterCard({ level, onSetEmitter, onSetEditMode, editMode }: SidebarProps) {
  const e = level.emitter
  return (
    <Card title="发射设置" extra={<span className="pill warm">v = {e.speed}</span>}>
      <div className="field-grid">
        <NumberField label="发射点 x" value={e.x} step={10} min={0} max={level.table.width} onChange={(v) => onSetEmitter({ x: v })} />
        <NumberField label="发射点 y" value={e.y} step={10} min={0} max={level.table.height} onChange={(v) => onSetEmitter({ y: v })} />
        <NumberField label="角度" value={e.angleDeg} step={5} min={0} max={360} unit="deg" onChange={(v) => onSetEmitter({ angleDeg: v })} />
        <NumberField label="速度" value={e.speed} step={10} min={1} max={4000} unit="unit/s" onChange={(v) => onSetEmitter({ speed: v })} />
      </div>
      <div className="hrow">
        <button
          className={`tool ${editMode === 'place-emitter' ? 'active' : ''}`}
          onClick={() => onSetEditMode('place-emitter')}
        >
          在画布上点选发射点
        </button>
        <button
          className="chip"
          onClick={() => onSetEmitter({ angleDeg: Math.round((e.angleDeg + 45) % 360) })}
        >
          角度 +45°
        </button>
      </div>
      <div className="tiny">
        无重力、无摩擦，速度恒定。角度 0° 向右，90° 向下（canvas 坐标）。
      </div>
    </Card>
  )
}

function SelectedCard({
  level,
  selection,
  selectedObstacle,
  selectedPortal,
  issues,
  portalIssues,
  onUpdateObstacle,
  onMoveExit,
  onDeleteSelected,
  onSetEditMode,
  onUpdatePortalDoor,
  onFlipPortalDoor,
  onRenamePortalPair,
  onDeletePortalPair,
}: SidebarProps & {
  selectedObstacle: Level['table']['obstacles'][number] | null
  selectedPortal: { pair: PortalPair; door: PortalDoor } | null
  issues: string[]
  portalIssues: string[]
}) {
  if (selection.type === 'emitter') {
    return (
      <Card title="选中：发射点">
        <div className="kv">
          <span className="k">位置</span>
          <span className="v">{level.emitter.x}, {level.emitter.y}</span>
          <span className="k">角度</span>
          <span className="v">{level.emitter.angleDeg}°</span>
          <span className="k">速度</span>
          <span className="v">{level.emitter.speed} unit/s</span>
        </div>
        <div className="help">在“发射设置”卡片中修改数值，或直接在画布上拖动发射点与角度手柄。</div>
      </Card>
    )
  }
  if (selection.type === 'exit') {
    const ex = level.table.exit
    return (
      <Card title="选中：出口" extra={<span className="pill ok">吸收圆盘</span>}>
        <div className="field-grid">
          <NumberField label="中心 x" value={ex.center.x} step={10} min={0} max={level.table.width} onChange={(v) => onMoveExit({ x: v, y: ex.center.y })} />
          <NumberField label="中心 y" value={ex.center.y} step={10} min={0} max={level.table.height} onChange={(v) => onMoveExit({ x: ex.center.x, y: v })} />
          <NumberField label="半径" value={ex.radius} step={1} min={2} max={300} onChange={(v) => onMoveExit(ex.center, v)} />
        </div>
        <button className="btn small" onClick={() => onSetEditMode('place-exit')}>在画布上重新放置</button>
        <div className="help">碰到出口即成功；若发射点已在出口内部，开局直接判定成功。</div>
      </Card>
    )
  }
  if (selection.type === 'portal' && selectedPortal) {
    const { pair, door } = selectedPortal
    const angleDeg = (Math.atan2(door.u.y, door.u.x) * 180) / Math.PI
    return (
      <Card title={`选中：${door.name ?? (door.slot === 0 ? '门 A' : '门 B')}`} extra={<span className="pill portal-pill">有向传送门</span>}>
        <TextField label="所属门对名称" value={pair.name} onChange={(v) => onRenamePortalPair(pair.id, v)} wide />
        <div className="field-grid">
          <NumberField label="中心 x" value={door.center.x} step={5} min={0} max={level.table.width} onChange={(v) => onUpdatePortalDoor(door.id, { center: { x: v, y: door.center.y } })} />
          <NumberField label="中心 y" value={door.center.y} step={5} min={0} max={level.table.height} onChange={(v) => onUpdatePortalDoor(door.id, { center: { x: door.center.x, y: v } })} />
          <NumberField label="切向角 u (deg)" value={Math.round(angleDeg * 10) / 10} step={5} min={-180} max={180} onChange={(v) => onUpdatePortalDoor(door.id, { angleDeg: v })} />
          <NumberField label="正半宽 a" value={door.a} step={2} min={4} max={400} onChange={(v) => onUpdatePortalDoor(door.id, { a: v })} />
        </div>
        <div className="kv portal-frame">
          <span className="k">切向 u</span>
          <span className="v">({door.u.x.toFixed(3)}, {door.u.y.toFixed(3)})</span>
          <span className="k">法向 n</span>
          <span className="v">({door.n.x.toFixed(3)}, {door.n.y.toFixed(3)})</span>
          <span className="k">配对门</span>
          <span className="v">{pair.doors.find((d) => d.id !== door.id)?.name ?? '—'}（同半宽 {door.a.toFixed(1)}）</span>
        </div>
        {portalIssues.filter((msg) => msg.includes(pair.name)).map((issue) => (
          <div key={issue} className="reason">{issue}</div>
        ))}
        <div className="hrow">
          <button className="btn small" onClick={() => onFlipPortalDoor(door.id)}>翻转触发侧</button>
          <button className="btn small danger" onClick={() => onDeletePortalPair(pair.id)}>删除整对</button>
        </div>
        <div className="help">
          仅当球从 <b>+n 侧</b> 横穿到 <b>−n 侧</b> 且交点在开区间 |s|&lt;a 内才穿门；端点命中按未定暂停，背面通过不触发。
          穿门后位置为「出口中心 + s·u出口」，速度按 v′=(v·u入)u出−(v·n入)n出 变换，速率不变、耗时为零。
        </div>
      </Card>
    )
  }
  if (!selectedObstacle) {
    return (
      <Card title="选中机关">
        <div className="empty">点击画布中的线段、圆盘或传送门编辑；或用「新传送门对」拖出一对门。</div>
      </Card>
    )
  }
  if (isSegmentEntity(selectedObstacle)) {
    return (
      <Card
        title="选中：线段"
        extra={<span className="pill warn">实心线段</span>}
      >
        <div className="field-grid">
          <NumberField label="端点 A · x" value={selectedObstacle.a.x} step={10} min={0} max={level.table.width} onChange={(v) => onUpdateObstacle(selectedObstacle.id, { a: { ...selectedObstacle.a, x: v } })} />
          <NumberField label="端点 A · y" value={selectedObstacle.a.y} step={10} min={0} max={level.table.height} onChange={(v) => onUpdateObstacle(selectedObstacle.id, { a: { ...selectedObstacle.a, y: v } })} />
          <NumberField label="端点 B · x" value={selectedObstacle.b.x} step={10} min={0} max={level.table.width} onChange={(v) => onUpdateObstacle(selectedObstacle.id, { b: { ...selectedObstacle.b, x: v } })} />
          <NumberField label="端点 B · y" value={selectedObstacle.b.y} step={10} min={0} max={level.table.height} onChange={(v) => onUpdateObstacle(selectedObstacle.id, { b: { ...selectedObstacle.b, y: v } })} />
        </div>
        {issues.map((issue) => (
          <div key={issue} className="reason">{issue}</div>
        ))}
        <div className="hrow">
          <button className="btn small danger" onClick={onDeleteSelected}>删除线段</button>
          <span className="tiny">拖 A/B 手柄可改变端点；滚轮绕 B 旋转。</span>
        </div>
      </Card>
    )
  }
  if (isDiscEntity(selectedObstacle)) {
    return (
      <Card title="选中：圆盘" extra={<span className="pill warn">实心圆盘</span>}>
        <div className="field-grid">
          <NumberField label="中心 x" value={selectedObstacle.center.x} step={10} min={0} max={level.table.width} onChange={(v) => onUpdateObstacle(selectedObstacle.id, { center: { ...selectedObstacle.center, x: v } })} />
          <NumberField label="中心 y" value={selectedObstacle.center.y} step={10} min={0} max={level.table.height} onChange={(v) => onUpdateObstacle(selectedObstacle.id, { center: { ...selectedObstacle.center, y: v } })} />
          <NumberField label="半径" value={selectedObstacle.radius} step={1} min={1} max={400} onChange={(v) => onUpdateObstacle(selectedObstacle.id, { radius: v })} />
        </div>
        {issues.map((issue) => (
          <div key={issue} className="reason">{issue}</div>
        ))}
        <button className="btn small danger" onClick={onDeleteSelected}>删除圆盘</button>
      </Card>
    )
  }
  return null
}

function PortalPairsCard({ level, onSelect, onSetEditMode }: SidebarProps) {
  const pairs = level.table.portals ?? []
  return (
    <Card title="传送门对" extra={<span className="pill portal-pill">{pairs.length} 对</span>}>
      {pairs.length === 0 ? (
        <div className="empty">尚无传送门。点「新传送门对」后在画布拖出门 A 线段，自动配对门 B。</div>
      ) : (
        <div className="portal-pair-list">
          {pairs.map((pair, i) => (
            <div key={pair.id} className="portal-pair-row">
              <span className="portal-dot" style={{ background: PORTAL_COLORS[i % PORTAL_COLORS.length] }} />
              <div className="meta">
                <b>{pair.name || `门对 ${i + 1}`}</b>
                <span>
                  {pair.doors.map((d) => `${d.name ?? (d.slot === 0 ? 'A' : 'B')}(${d.center.x.toFixed(0)},${d.center.y.toFixed(0)})`).join(' ↔ ')} · a={pair.doors[0].a.toFixed(0)}
                </span>
              </div>
              <button className="btn small" onClick={() => onSelect({ type: 'portal', id: pair.doors[0].id })}>编辑 A</button>
              <button className="btn small" onClick={() => onSelect({ type: 'portal', id: pair.doors[1].id })}>编辑 B</button>
            </div>
          ))}
        </div>
      )}
      <button className="btn small" onClick={() => onSetEditMode('add-portal')}>＋ 拖出新门对</button>
      <div className="tiny">门不能与实体障碍或出口重叠；编辑时校验并拒绝非法布局。</div>
    </Card>
  )
}

const PORTAL_COLORS = ['#e879f9', '#22d3ee', '#a3e635', '#fb923c']

function PlaybackCard({
  phase,
  hasSession,
  tickSeconds,
  broadPhase,
  speed,
  portalBudget,
  onSetBroadPhase,
  onSetSpeed,
  onSetTick,
  onSetPortalBudget,
  level,
  onToast,
}: SidebarProps) {
  const [tickDraft, setTickDraft] = useState(String(tickSeconds))
  return (
    <Card title="物理与播放" extra={<PhasePill phase={phase} hasSession={hasSession} />}>
      <div className="field">
        <label>
          <span>固定物理步长</span>
          <span className="tiny">秒 / 次单步</span>
        </label>
        <div className="segmented">
          {[1 / 60, 1 / 120, 1 / 240, 1 / 480].map((t) => (
            <button
              key={t}
              className={Math.abs(tickSeconds - t) < 1e-12 ? 'active' : ''}
              onClick={() => {
                onSetTick(t)
                setTickDraft(String(t))
              }}
            >
              {formatFraction(t)}
            </button>
          ))}
        </div>
        <input
          type="number"
          step={0.0001}
          min={0.000001}
          max={0.05}
          value={tickDraft}
          onChange={(e) => setTickDraft(e.target.value)}
          onBlur={() => {
            const parsed = Number(tickDraft)
            if (Number.isFinite(parsed) && parsed > 0) onSetTick(parsed)
            else setTickDraft(String(tickSeconds))
          }}
        />
      </div>
      <NumberField
        label="单局穿门预算（次）"
        value={portalBudget}
        step={1}
        min={1}
        max={200}
        unit="次"
        hint="达到即预算停止"
        onChange={onSetPortalBudget}
      />
      <div className="field">
        <label>
          <span>宽相策略</span>
          <span className="tiny">精确求交前先排除</span>
        </label>
        <div className="segmented">
          <button className={broadPhase === 'scan' ? 'active' : ''} onClick={() => onSetBroadPhase('scan')}>
            逐个扫描
          </button>
          <button className={broadPhase === 'bvh' ? 'active' : ''} onClick={() => onSetBroadPhase('bvh')}>
            空间哈希
          </button>
        </div>
      </div>
      <div className="field">
        <label>
          <span>播放速度</span>
          <span className="tiny">只影响显示频率</span>
        </label>
        <div className="speed-group">
          {([0.5, 1, 2, 4] as SpeedPreset[]).map((s) => (
            <button key={s} className={speed === s ? 'active' : ''} onClick={() => onSetSpeed(s)}>
              {s}×
            </button>
          ))}
        </div>
      </div>
      <div className="help">
        物理时间只按固定步长推进，渲染帧不会改变球路。暂停后连续单步 = 每次恰好推进一个步长。穿门耗时为零、不额外加帧；达到穿门预算报告“预算停止”，重复门状态暂停。
      </div>
      <button
        className="btn small"
        onClick={() => onToast(`当前宽相：${broadPhase === 'bvh' ? '空间哈希' : '逐个扫描'}；穿门预算 ${portalBudget}；关卡 ${level.name}`, 'info')}
      >
        当前配置摘要
      </button>
    </Card>
  )
}

function ContactCard({
  snapshot,
  undetermined,
  portalCycle,
  phase,
  stepCount,
  engineStats,
  portalTransits,
}: SidebarProps) {
  const contacts = snapshot?.contacts ?? []
  const elapsed = snapshot?.time ?? 0
  const status = snapshot?.status ?? 'ready'
  return (
    <Card
      title="事件日志（接触 + 穿门）"
      extra={
        <span className={`pill ${status === 'won' ? 'ok' : status === 'undetermined' || status === 'portal-cycle' ? 'warn' : status === 'portal-limit' ? 'warm' : 'cool'}`}>
          {statusLabel(status)}
        </span>
      }
    >
      <div className="metrics">
        <Metric label="物理时间 t" value={`${elapsed.toFixed(6)} s`} accent />
        <Metric label="单步次数" value={String(stepCount)} />
        <Metric label="接触/事件" value={String(contacts.length)} violet />
        <Metric label="穿门次数" value={String(portalTransits)} portal />
        <Metric label="精确求交" value={String(engineStats?.exactTests ?? 0)} warm wide />
      </div>
      {phase === 'undetermined' && undetermined && <UndeterminedBlock undetermined={undetermined} />}
      {phase === 'portal-cycle' && portalCycle && <PortalCycleBlock info={portalCycle} />}
      {contacts.length === 0 ? (
        <div className="empty">尚无事件。点击“发射”开始试玩；每次穿门都会在这里留下门号、入出位置与物理时刻。</div>
      ) : (
        <div className="contact-list">
          {contacts.map((c) =>
            c.entityKind === 'portal' && c.portal ? (
              <div key={c.index} className="contact portal-contact">
                <span className="idx portal-idx">门{c.portal.portalIndex + 1} · #{c.index}</span>
                <div className="who">
                  <b className="portal-title">
                    {c.portal.doorNumber} · 穿门
                  </b>
                  <span>
                    入口 ({c.portal.entryPoint.x.toFixed(1)}, {c.portal.entryPoint.y.toFixed(1)}) · s={c.portal.s.toFixed(2)} → 出口 ({c.portal.exitPoint.x.toFixed(1)}, {c.portal.exitPoint.y.toFixed(1)})
                  </span>
                  <span>
                    入射 ({fmt0(c.incoming.x)}, {fmt0(c.incoming.y)}) → 出射 ({fmt0(c.outgoing.x)}, {fmt0(c.outgoing.y)}) · t={c.time.toFixed(4)}s
                  </span>
                </div>
                <span className="t portal-t">{c.time.toFixed(4)}s</span>
              </div>
            ) : (
              <div
                key={c.index}
                className={`contact ${c.success ? 'success' : ''} ${c.tangent ? 'tangent' : ''}`}
              >
                <span className="idx">#{c.index}</span>
                <div className="who">
                  <b>
                    {c.entityName}
                    {c.tangent ? ' · 擦过' : c.success ? ' · 命中出口' : ' · 反射'}
                  </b>
                  <span>
                    入射 ({fmt0(c.incoming.x)}, {fmt0(c.incoming.y)}) → 出射 ({fmt0(c.outgoing.x)}, {fmt0(c.outgoing.y)})
                  </span>
                  <span>
                    法线 ({c.normal.x.toFixed(2)}, {c.normal.y.toFixed(2)}) · 求交 {c.exactTests} 次
                  </span>
                </div>
                <span className="t">{c.time.toFixed(4)}s</span>
              </div>
            ),
          )}
        </div>
      )}
    </Card>
  )
}

function PortalCycleBlock({ info }: { info: PortalCycleInfo }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div className="reason cycle">
        <b>检测到重复门状态，已暂停。</b>
        <div style={{ marginTop: 4 }}>{info.reason}</div>
        <div style={{ marginTop: 4, fontFamily: 'var(--mono)', fontSize: 11 }}>
          t = {info.time.toFixed(6)} s · 门序：{info.sequence.join(' → ')}
        </div>
      </div>
      <div className="help">
        重复的门状态意味着后续球路将确定性循环。可调整门的位置/朝向或发射角后重新发射；若只是想限制长度，请调小「单局穿门预算」，达到上限会报告预算停止。
      </div>
    </div>
  )
}

function UndeterminedBlock({ undetermined }: { undetermined: UndeterminedInfo }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div className="reason">
        <b>接触未定，已暂停。</b>
        <div style={{ marginTop: 4 }}>{undetermined.reason}</div>
        <div style={{ marginTop: 4, fontFamily: 'var(--mono)', fontSize: 11 }}>
          t = {undetermined.time.toFixed(9)} s · 窗口 {undetermined.windowSeconds.toExponential(2)} s
        </div>
      </div>
      <div className="cand-list">
        {undetermined.candidates.map((cand, i) => (
          <div key={`${cand.entityId}-${i}`} className="cand">
            <b>{cand.entityName}</b>
            <span>{cand.tangent ? '擦过' : '接触'}</span>
            <span>{cand.point ? `点 (${cand.point.x.toFixed(2)}, ${cand.point.y.toFixed(2)})` : '点未定'}</span>
            <span>t+{cand.time.toExponential(3)}</span>
          </div>
        ))}
      </div>
      <div className="help">
        按题面规则：时间差 ≤ 1e-9、端点命中（含传送门开区间端点）或法线不能确定时不做先后选择。请调整发射角或编辑机关后重新点“发射”。
      </div>
    </div>
  )
}

function DiagnosticsCard({
  level,
  comparison,
  onCompare,
  snapshot,
  broadPhase,
}: SidebarProps) {
  const report = comparison
  return (
    <Card
      title="精确求交对比"
      extra={
        <button className="btn small" onClick={() => onCompare(level)}>
          运行对比
        </button>
      }
    >
      {!report ? (
        <div className="help">
          点击“运行对比”：同一发球分别在“逐个扫描”和“空间哈希”下跑完，比较精确求交次数。当前宽相：{broadPhase === 'bvh' ? '空间哈希' : '逐个扫描'}。
        </div>
      ) : (
        <>
          <div className="hrow" style={{ justifyContent: 'space-between' }}>
            <span className="tiny">{report.levelName} · {report.obstacleCount} 个机关</span>
            <span className={`pill ${report.identical ? 'ok' : 'warn'}`}>
              {report.identical ? '结果一致' : '结果不同'}
            </span>
          </div>
          <table className="diag-table">
            <thead>
              <tr>
                <th>宽相</th>
                <th>精确求交</th>
                <th>候选</th>
                <th>接触</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td className="name">逐个扫描</td>
                <td>{report.scan.exactTests}</td>
                <td>{report.scan.broadPhaseCandidates}</td>
                <td>{report.scan.contacts}</td>
              </tr>
              <tr>
                <td className="name">空间哈希</td>
                <td>{report.bvh.exactTests}</td>
                <td>{report.bvh.broadPhaseCandidates}</td>
                <td>{report.bvh.contacts}</td>
              </tr>
            </tbody>
          </table>
          <div className="bar">
            <i className="scan" style={{ width: `${barShare(report.scan.exactTests, report)}%` }} />
          </div>
          <div className="bar">
            <i className="bvh" style={{ width: `${barShare(report.bvh.exactTests, report)}%` }} />
          </div>
          <div className="help">{report.note}</div>
        </>
      )}
      <div className="tiny">
        本次单发实测：精确求交 {snapshot?.stats.exactTests ?? 0} 次（含传送门求解 {snapshot?.stats.portalTests ?? 0} 次），事件 {snapshot?.contacts.length ?? 0} 次。
      </div>
    </Card>
  )
}

function barShare(value: number, report: ComparisonReport): number {
  const max = Math.max(report.scan.exactTests, report.bvh.exactTests, 1)
  return Math.min(100, Math.max(2, (value / max) * 100))
}

function SaveCard({
  saves,
  onSave,
  onRestore,
  onDeleteSave,
  hasSession,
  saveLabel,
  setSaveLabel,
}: SidebarProps & { saveLabel: string; setSaveLabel: (v: string) => void }) {
  return (
    <Card title="存档与恢复" extra={<span className="pill cool">{saves.length} 条</span>}>
      <div className="hrow">
        <input
          type="text"
          placeholder="存档名称（可选）"
          value={saveLabel}
          onChange={(e) => setSaveLabel(e.target.value)}
          style={{
            flex: 1,
            background: 'rgba(7,11,20,0.7)',
            border: '1px solid var(--line-strong)',
            borderRadius: 7,
            padding: '6px 8px',
            minWidth: 120,
          }}
        />
        <button className="btn small primary" disabled={!hasSession} onClick={() => { onSave(saveLabel); setSaveLabel('') }}>
          存档
        </button>
      </div>
      <div className="tiny">
        存档写入 IndexedDB：物理时间、位置速度、下一事件序号、完整接触/穿门日志、冻结桌面（含门对）与关卡版本。
      </div>
      {saves.length === 0 ? (
        <div className="empty">暂无存档。</div>
      ) : (
        <div className="contact-list" style={{ maxHeight: 220 }}>
          {saves.map((save) => (
            <div key={save.id} className="save-row">
              <div className="meta">
                <b>{save.label}</b>
                <span>
                  {save.levelName} · v{save.levelVersion} · t={save.state.time.toFixed(3)}s · #{save.state.nextContactIndex} · 穿门 {save.state.portalTransits ?? 0}
                </span>
                <span>{new Date(save.createdAt).toLocaleString()}</span>
              </div>
              <button className="btn small" onClick={() => onRestore(save.id)}>恢复</button>
              <button className="btn small danger" onClick={() => onDeleteSave(save.id)}>删</button>
            </div>
          ))}
        </div>
      )}
    </Card>
  )
}

function Metric({ label, value, accent, warm, rose, violet, ok, portal, wide }: {
  label: string
  value: string
  accent?: boolean
  warm?: boolean
  rose?: boolean
  violet?: boolean
  ok?: boolean
  portal?: boolean
  wide?: boolean
}) {
  const cls = accent ? 'accent' : warm ? 'warm' : rose ? 'rose' : violet ? 'violet' : ok ? 'ok' : portal ? 'portal' : ''
  return (
    <div className={`metric${wide ? ' wide' : ''}`}>
      <div className="label">{label}</div>
      <div className={`value ${cls}`}>{value}</div>
    </div>
  )
}

function PhasePill({ phase, hasSession }: { phase: string; hasSession: boolean }) {
  if (!hasSession) return <span className="pill">待发射</span>
  const map: Record<string, [string, string]> = {
    ready: ['待发射', 'cool'],
    playing: ['飞行中', 'cool'],
    paused: ['已暂停', 'warm'],
    won: ['已成功', 'ok'],
    undetermined: ['接触未定', 'warn'],
    'contact-limit': ['接触过多', 'warn'],
    'portal-limit': ['穿门预算', 'warm'],
    'portal-cycle': ['门链循环', 'warn'],
  }
  const [text, cls] = map[phase] ?? ['未知', 'cool']
  return <span className={`pill ${cls}`}>{text}</span>
}

function statusLabel(status: string): string {
  switch (status) {
    case 'won':
      return '成功'
    case 'undetermined':
      return '未定'
    case 'contact-limit':
      return '过多接触'
    case 'portal-limit':
      return '预算停止'
    case 'portal-cycle':
      return '循环暂停'
    case 'flying':
      return '飞行中'
    default:
      return '待发射'
  }
}

function tagLabel(tag: Level['tag']): string {
  switch (tag) {
    case 'direct':
      return '直接到达'
    case 'bank':
      return '反弹到达'
    case 'dense':
      return '密集测试'
    case 'portal':
      return '传送门循环'
  }
}

function formatFraction(t: number): string {
  if (Math.abs(t - 1 / 60) < 1e-12) return '1/60'
  if (Math.abs(t - 1 / 120) < 1e-12) return '1/120'
  if (Math.abs(t - 1 / 240) < 1e-12) return '1/240'
  if (Math.abs(t - 1 / 480) < 1e-12) return '1/480'
  return String(t)
}

/** Integer-style formatting that renders trig noise like -1e-16 as "0". */
function fmt0(n: number): string {
  const rounded = Math.round(n)
  return Object.is(rounded, -0) ? '0' : String(rounded)
}
