import { useId, useRef, useState, type ChangeEvent, type MouseEvent } from 'react'
import type { MapDef, MapEdge, MapNode } from '../../protocol/types'
import {
  deleteCustomMap, listCustomMaps, saveCustomMap, validateMapDraft, type CustomMapRecord,
} from '../../runtime/customMaps'
import { getMaps } from '../../runtime/engineBridge'
import { Modal } from '../common/Controls'
import { toggle } from '../common/uiHelpers'

const tools = ['地点', '连线', '删除'] as const
type Tool = typeof tools[number]
const layers = ['上', '中', '下']
const routes = { two: '双向', one: '单向', fall: '下坠', block: '阻断' }

function blank(): CustomMapRecord {
  return {
    id: 'custom_' + Date.now().toString(36), name: '未命名地图', w: 1126, h: 700,
    rules: '', nodes: [], edges: [], chains: [], chainPeriod: 3, initialSpirits: [],
    custom: true, updatedAt: Date.now(),
  }
}

function readMap(data: Partial<CustomMapRecord>): CustomMapRecord {
  const { w, h, nodes, edges, chains = [], initialSpirits = [], bgDataUrl, chainPeriod = 3 } = data
  if (typeof w !== 'number' || typeof h !== 'number' || !Number.isFinite(w + h) || w <= 0 || h <= 0 ||
      typeof data.name !== 'string' || typeof data.id !== 'string' ||
      !Array.isArray(nodes) || !Array.isArray(edges) ||
      nodes.some(n => !Number.isFinite(n?.x) || !Number.isFinite(n?.y) || ![0, 1, 2].includes(n.layer)) ||
      !Array.isArray(initialSpirits) || !Array.isArray(chains) ||
      chains.some(c => !Array.isArray(c?.segments) || c.segments.some(s => !Array.isArray(s) || s.length !== 2))) {
    throw new Error('地图格式有误，请检查尺寸、地点和连线。')
  }
  const ids = new Set(nodes.map(n => n.id))
  if (ids.size !== nodes.length || nodes.some(n => typeof n.id !== 'string' || !n.id.trim()) ||
      edges.some(e => !ids.has(e?.a) || !ids.has(e?.b) || e.a === e.b || !Object.hasOwn(routes, e.type)) ||
      initialSpirits.some(id => !ids.has(id)) || chains.some(c => c.segments.some(([a, b]) => !ids.has(a) || !ids.has(b)))) {
    throw new Error('请检查地点 ID、连线、残灵和锁链引用。')
  }
  if (bgDataUrl != null && (typeof bgDataUrl !== 'string' ||
      !/^(data:image\/(jpeg|png|webp|gif);base64,|\/assets\/map-bg\/[^/]+\.jpg$)/i.test(bgDataUrl))) {
    throw new Error('底图格式无效，请使用本地图片。')
  }
  return {
    ...blank(), ...data, w, h, nodes, edges, chains, initialSpirits, custom: true,
    rules: typeof data.rules === 'string' ? data.rules : '',
    chainPeriod: Number.isInteger(chainPeriod) && chainPeriod > 0 ? chainPeriod : 3,
  }
}

async function compressImage(file: File) {
  const image = new Image()
  const url = URL.createObjectURL(file)
  try {
    image.src = url
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = Math.min(1280, image.naturalWidth)
    canvas.height = Math.max(1, Math.round(image.naturalHeight * canvas.width / image.naturalWidth))
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('浏览器无法处理底图。')
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
    const bgDataUrl = canvas.toDataURL('image/jpeg', 0.82)
    if (!bgDataUrl.startsWith('data:image/jpeg')) throw new Error('底图过大，请缩小后重试。')
    return { bgDataUrl, w: canvas.width, h: canvas.height }
  } finally {
    URL.revokeObjectURL(url)
  }
}

function download(map: CustomMapRecord) {
  const file = new Blob([JSON.stringify(map, null, 2)], { type: 'application/json' })
  const link = document.createElement('a')
  link.href = URL.createObjectURL(file)
  link.download = (map.name.trim() || '地图') + '.json'
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 1000)
}

// Keep all references in sync, including the rotating chains on built-in templates.
function changeNodeId(map: CustomMapRecord, id: string, next?: string): Partial<CustomMapRecord> {
  const keep = (name: string) => next !== undefined || name !== id
  const rename = (name: string) => name === id ? next ?? name : name
  return {
    nodes: map.nodes.filter(n => keep(n.id)).map(n => ({ ...n, id: rename(n.id) })),
    edges: map.edges.filter(e => keep(e.a) && keep(e.b)).map(e => ({ ...e, a: rename(e.a), b: rename(e.b) })),
    initialSpirits: map.initialSpirits?.filter(keep).map(rename),
    chains: map.chains.map(c => ({
      ...c,
      segments: c.segments.filter(([a, b]) => keep(a) && keep(b)).map(([a, b]): [string, string] => [rename(a), rename(b)]),
    })).filter(c => c.segments.length),
  }
}

function point(event: MouseEvent<SVGElement>, svg: SVGSVGElement) {
  const matrix = svg.getScreenCTM()
  if (!matrix) return null
  return new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse())
}

function MapCanvas({ map, tool, selected, source, select, add, move, removeEdge }: {
  map: CustomMapRecord
  tool: Tool
  selected: number
  source?: string
  select: (index: number) => void
  add: (x: number, y: number) => void
  move: (index: number, x: number, y: number) => void
  removeEdge: (index: number) => void
}) {
  const uid = useId()
  const drag = useRef<{ pointer: number; dx: number; dy: number } | null>(null)
  const { w, h, nodes, edges } = map
  const scale = w / 1126
  const byId = new Map(nodes.map(n => [n.id, n]))
  const ink = '#261b18', gold = '#efc674', red = '#ed5743', paper = '#fff2d3'
  const colors = { two: paper, one: gold, fall: gold, block: red }
  return (
    <svg className="map-sheet" viewBox={`0 0 ${w} ${h}`} aria-label="地图画布"
      onClick={e => {
        const p = point(e, e.currentTarget)
        if (tool === '地点' && p && p.x >= 0 && p.x <= w && p.y >= 0 && p.y <= h)
          add(Math.round(p.x), Math.round(p.y))
      }}>
      <defs>
        <pattern id={uid + 'grid'} width={32 * scale} height={32 * scale} patternUnits="userSpaceOnUse">
          <path d={`M 0 ${32 * scale} V 0 H ${32 * scale}`} fill="none" stroke="#c6a04b40" strokeWidth={scale} />
        </pattern>
        <marker id={uid + 'arrow'} viewBox="0 0 16 16" refX="8" refY="8" orient="auto"
          markerWidth="6" markerHeight="6">
          <path d="M1 1 L15 8 1 15 5 8Z" fill={gold} stroke={ink} />
        </marker>
      </defs>
      <rect width={w} height={h} fill={ink} />
      {map.bgDataUrl
        ? <image href={map.bgDataUrl} width={w} height={h} opacity=".65" preserveAspectRatio="none" />
        : <rect width={w} height={h} fill={`url(#${uid}grid)`} />}
      {edges.map(({ a, b, type }, i) => {
        const start = byId.get(a), end = byId.get(b)
        if (!start || !end) return null
        // Bend long routes away from intervening nodes, with a midpoint for the arrow.
        const dx = end.x - start.x, dy = end.y - start.y
        const bend = Math.hypot(dx, dy) > 420 * scale ? (start.y > h / 2 ? 0.09 : -0.09) : 0
        const x = start.x + dx / 2 - dy * bend, y = start.y + dy / 2 + dx * bend
        const path = `M${start.x} ${start.y} L${x} ${y} L${end.x} ${end.y}`
        return (
          <g key={i} fill="none" strokeLinejoin="round" className={tool === '删除' ? 'removable' : ''}
            onClick={e => { e.stopPropagation(); if (tool === '删除') removeEdge(i) }}>
            <title>{a} · {routes[type]} · {b}</title>
            <path d={path} stroke="transparent" strokeWidth={20 * scale} />
            <path d={path} stroke={ink} strokeWidth={7 * scale} opacity=".85" />
            <path d={path} stroke={colors[type]} strokeWidth={3.5 * scale}
              strokeDasharray={type === 'fall' ? `${10 * scale} ${7 * scale}` : undefined}
              markerMid={type === 'one' || type === 'fall' ? `url(#${uid}arrow)` : undefined} />
            {type === 'block' && <g transform={`translate(${x} ${y}) scale(${scale})`}>
              <rect x="-12" y="-12" width="24" height="24" fill={ink} />
              <path d="M-8 -8L8 8M8 -8L-8 8" stroke={red} strokeWidth="4" />
            </g>}
          </g>
        )
      })}
      {nodes.map((n, i) => {
        const active = source === n.id || (tool === '地点' && selected === i)
        const spirit = map.initialSpirits?.includes(n.id)
        const width = Math.min(158, Math.max(88, n.id.length * 19 + 40))
        return (
          <g key={i} transform={`translate(${n.x} ${n.y}) scale(${scale})`}
            className={tool === '删除' ? 'removable' : 'map-place'} role="button" tabIndex={0}
            aria-label={n.id + ' · ' + layers[n.layer] + '层'} aria-pressed={active}
            onClick={e => { e.stopPropagation(); select(i) }}
            onKeyDown={e => {
              if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); select(i) }
            }}
            onPointerDown={e => {
              if (tool !== '地点' || e.button !== 0 || !e.isPrimary) return
              const p = point(e, e.currentTarget.ownerSVGElement!)
              if (!p) return
              select(i)
              e.currentTarget.setPointerCapture(e.pointerId)
              drag.current = { pointer: e.pointerId, dx: p.x - n.x, dy: p.y - n.y }
            }}
            onPointerMove={e => {
              const d = drag.current
              if (!d || d.pointer !== e.pointerId || !e.currentTarget.hasPointerCapture(e.pointerId)) return
              const p = point(e, e.currentTarget.ownerSVGElement!)
              if (p) move(i, Math.round(Math.max(0, Math.min(w, p.x - d.dx))), Math.round(Math.max(0, Math.min(h, p.y - d.dy))))
            }}
            onLostPointerCapture={() => { drag.current = null }}>
            <title>{n.id} · {layers[n.layer]}层{spirit ? ' · 残灵' : ''}</title>
            <rect x={-width / 2} y="-21" width={width} height="42" rx="1"
              fill={active ? paper : ink} stroke={active ? gold : '#c6a04b'} strokeWidth={active ? 5 : 2} />
            <rect x={-width / 2 + 4} y="-16" width="24" height="32" fill={active ? ink : gold} />
            <text x={-width / 2 + 16} y="6" fontSize="16" textAnchor="middle" fill={active ? gold : ink}>{layers[n.layer]}</text>
            <text x="13" y="6" fontSize="18" fontWeight="600" textAnchor="middle" fill={active ? ink : paper}
              textLength={n.id.length > 6 ? width - 38 : undefined} lengthAdjust="spacingAndGlyphs">{n.id}</text>
            {spirit && <g transform={`translate(${width / 2 - 10} -19)`}>
              <rect x="-13" y="-13" width="26" height="26" fill="#b8352a" stroke={paper} />
              <text y="6" fontSize="17" textAnchor="middle" fill={paper}>灵</text>
            </g>}
          </g>
        )
      })}
    </svg>
  )
}

export function MapEditorModal({ close, onMapsChanged }: { close: () => void; onMapsChanged?: () => void }) {
  const [map, setMap] = useState(blank)
  const [saved, setSaved] = useState(listCustomMaps)
  const [tool, setTool] = useState<Tool>('地点')
  const [edgeType, setEdgeType] = useState<MapEdge['type']>('two')
  const [selected, setSelected] = useState(-1)
  const [source, setSource] = useState<string>()
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const templates = Object.values(getMaps()).filter(m => !('custom' in m && m.custom))
  const node = map.nodes[selected]
  const spirits = map.initialSpirits ?? []
  const issues = validateMapDraft(map)

  function patch(changes: Partial<CustomMapRecord>) {
    setMessage('')
    setMap(prev => ({ ...prev, ...changes }))
  }
  function open(next: CustomMapRecord) {
    setMap(next)
    setTool('地点')
    setSelected(-1)
    setSource(undefined)
    setMessage('')
  }
  function load(id: string) {
    const local = saved.find(m => m.id === id)
    if (local) return open(local)
    const original = templates.find(m => m.id === id)
    if (original) open({
      ...blank(), ...original, id: 'custom_' + original.id + '_' + Date.now().toString(36),
      name: original.name + ' · 副本', bgDataUrl: '/assets/map-bg/' + encodeURIComponent(original.id) + '.jpg',
    })
  }
  async function upload(e: ChangeEvent<HTMLInputElement>, image: boolean) {
    const file = e.target.files?.[0]
    if (!file) return
    e.target.value = ''
    setBusy(true)
    try {
      if (image) {
        const bg = await compressImage(file)
        patch(map.nodes.length ? { bgDataUrl: bg.bgDataUrl } : bg)
      } else {
        const imported = readMap(JSON.parse(await file.text()))
        if (saved.some(m => m.id === imported.id)) imported.id = blank().id
        open(imported)
      }
    } catch (error) {
      setMessage(error instanceof Error && /[\u4e00-\u9fff]/.test(error.message)
        ? error.message : image ? '无法读取图片。' : '无法读取地图 JSON。')
    } finally {
      setBusy(false)
    }
  }
  function save() {
    try {
      if (!map.name.trim()) throw new Error('请填写地图名称。')
      if (saved.some(m => m.id === map.id.trim()) && !window.confirm('覆盖相同 ID 的本地地图？')) return
      const records = saveCustomMap({ ...map, name: map.name.trim() })
      setSaved(records)
      setMap(records[0])
      setMessage('已保存并启用「' + records[0].name + '」。')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '保存失败。')
      return
    }
    onMapsChanged?.()
  }
  function removeSaved(m: CustomMapRecord) {
    if (!window.confirm(`确认删除本地地图「${m.name}」（${m.id}）？删除后无法恢复。`)) return
    try {
      setSaved(deleteCustomMap(m.id))
      if (map.id === m.id) open(blank())
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '删除失败。')
      return
    }
    onMapsChanged?.()
  }
  function add(x: number, y: number) {
    let i = map.nodes.length + 1
    while (map.nodes.some(n => n.id === '地点' + i)) i++
    setSelected(map.nodes.length)
    patch({ nodes: [...map.nodes, { id: '地点' + i, x, y, layer: Math.min(2, Math.floor(3 * y / map.h)) }] })
  }
  function updateNode(index: number, changes: Partial<MapNode>) {
    patch({ nodes: map.nodes.map((n, i) => i === index ? { ...n, ...changes } : n) })
  }
  function removeNode(id: string) {
    patch(changeNodeId(map, id))
    setSelected(-1)
    setSource(undefined)
  }
  function select(index: number) {
    const id = map.nodes[index].id
    if (tool === '删除') return removeNode(id)
    setSelected(index)
    if (tool !== '连线') return
    if (source === undefined) return setSource(id)
    setSource(undefined)
    if (source === id) return
    const samePair = (e: MapEdge) => (e.a === source && e.b === id) || (e.a === id && e.b === source)
    patch({ edges: [...map.edges.filter(e => !samePair(e)), { a: source, b: id, type: edgeType }] })
  }
  const hint = tool === '地点' ? '点击空白处添加地点，拖动地点可移动。'
    : tool === '删除' ? '点击地点或连线即可删除。'
    : source ? '起点「' + source + '」· 选择终点，再次点击起点取消。' : '依次选择起点、终点。已有连线将被替换。'

  return (
    <Modal title="地图编辑器" close={close}>
      <div className="map-editor stack">
        <style>{styles}</style>
        <fieldset className="row" disabled={busy}>
          <select aria-label="载入模板" value="" onChange={e => load(e.target.value)}>
            <option value="" disabled>载入地图模板…</option>
            <optgroup label="内置地图">
              {templates.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
            </optgroup>
            {!!saved.length && <optgroup label="本地地图">
              {saved.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
            </optgroup>}
          </select>
          <button onClick={() => open(blank())}>新建空白地图</button>
          <span className="spacer" />
          <label className="file">上传底图<input type="file" accept="image/*" onChange={e => upload(e, true)} /></label>
          {map.bgDataUrl && <button onClick={() => patch({ bgDataUrl: undefined })}>清除底图</button>}
          <label className="file">导入 JSON<input type="file" accept=".json,application/json" onChange={e => upload(e, false)} /></label>
          <button onClick={() => download(map)}>导出 JSON</button>
        </fieldset>
        <div className="map-workspace">
          <div className="map-board stack">
            <div className="row">
              <div className="segments" role="group" aria-label="编辑工具">
                {tools.map(t => <button key={t} aria-pressed={tool === t}
                  onClick={() => { setTool(t); setSource(undefined) }}>{t}</button>)}
              </div>
              <select aria-label="连线类型" value={edgeType} onChange={e => {
                setTool('连线')
                setEdgeType(e.target.value as MapEdge['type'])
              }}>
                {Object.entries(routes).map(([id, name]) => <option key={id} value={id}>{name} ({id})</option>)}
              </select>
              <span className="spacer" />
              <span className="badge">{map.nodes.length} 地点 · {map.edges.length} 连线</span>
            </div>
            <MapCanvas map={map} tool={tool} selected={selected} source={source} select={select}
              add={add} move={(i, x, y) => updateNode(i, { x, y })}
              removeEdge={index => patch({ edges: map.edges.filter((_, i) => i !== index) })} />
            <small aria-live="polite">{busy ? '正在读取文件…' : hint}</small>
          </div>
          <aside className="map-details stack">
            <h3>地图设置</h3>
            <label>名称<input value={map.name} onChange={e => patch({ name: e.target.value })} /></label>
            <label>地图 ID<input value={map.id} onChange={e => patch({ id: e.target.value })} /></label>
            <label>规则<textarea rows={2} value={map.rules} onChange={e => patch({ rules: e.target.value })} /></label>
            <div className="row">
              <label><input type="checkbox" checked={!!map.blockScout}
                onChange={e => patch({ blockScout: e.target.checked })} />阻断可侦查</label>
              <label>锁链周期 <input type="number" min={1} value={map.chainPeriod}
                onChange={e => patch({ chainPeriod: Math.max(1, Math.floor(e.target.valueAsNumber) || 1) })} /></label>
            </div>
            {node && <>
              <h3>地点设置 <span className="badge">{node.x}, {node.y}</span></h3>
              <label>地点 ID<input key={selected} value={node.id}
                onChange={e => {
                  const id = e.target.value
                  if (map.nodes.some((n, i) => i !== selected && n.id === id)) return setMessage('此地点 ID 已存在。')
                  patch(changeNodeId(map, node.id, id))
                  if (source === node.id) setSource(id)
                }} /></label>
              <div className="row">
                <select aria-label="地点层级" value={node.layer} onChange={e => updateNode(selected, { layer: +e.target.value })}>
                  {layers.map((l, i) => <option value={i} key={l}>{l}层 ({i})</option>)}
                </select>
                <label><input type="checkbox" checked={spirits.includes(node.id)}
                  onChange={() => patch({ initialSpirits: toggle(spirits, node.id) })} />开局自带残灵</label>
                <button onClick={() => removeNode(node.id)}>删除地点</button>
              </div>
            </>}
            {issues.length > 0 && <div className="map-issues">
              <b>地图检查 · {issues.length}</b>
              <ul>{issues.map((issue, i) => <li key={i}>{issue}</li>)}</ul>
            </div>}
            <button className="primary" disabled={busy} onClick={save}>保存并启用到本地地图</button>
            {message && <div role="status">{message}</div>}
            <h3>本地地图 <span className="badge">{saved.length}</span></h3>
            {!saved.length && <small>暂无本地地图。完成编辑后点击「保存并启用到本地地图」。</small>}
            {saved.map(m => <div className="row" key={m.id}>
              <span className="spacer" title={m.id}>{m.name}</span>
              <button disabled={busy} onClick={() => load(m.id)}>载入</button>
              <button aria-label={`删除本地地图「${m.name}」`} disabled={busy} onClick={() => removeSaved(m)}>删除</button>
            </div>)}
          </aside>
        </div>
      </div>
    </Modal>
  )
}

const styles = `
dialog:has(.map-editor) { width: min(1260px, 96vw); max-height: 94dvh; }
.map-editor .map-workspace { display: grid; grid-template-columns: minmax(0, 1fr) 320px; gap: 18px; align-items: start; }
.map-editor fieldset, .map-editor select { min-width: 0; max-width: 100%; }
.map-editor .map-board, .map-editor .map-details { min-width: 0; gap: 10px; }
.map-editor .map-sheet {
  display: block; width: 100%; max-height: 57dvh; touch-action: none; cursor: crosshair;
  border: 1px solid var(--brass); background: var(--deep); font-family: var(--display);
}
.map-editor .map-place { cursor: pointer; }
.map-editor .map-place:hover > rect:first-of-type, .map-editor .map-place:focus-visible > rect:first-of-type {
  stroke: var(--gold); stroke-width: 5;
}
.map-editor .removable { cursor: pointer; }
.map-editor .removable:hover > path, .map-editor .removable:hover > rect { stroke: #ff624a; }
.map-editor .map-details { background: var(--deep); border: 1px solid var(--line); padding: 14px; }
.map-editor .map-details > label { display: grid; grid-template-columns: 64px 1fr; align-items: center; }
.map-editor .map-details input, .map-editor textarea { background: var(--ink); padding: 5px 7px; }
.map-editor input[type=checkbox] { accent-color: var(--brass); }
.map-editor textarea { resize: vertical; }
.map-editor h3 { margin: 0; padding-bottom: 6px; border-bottom: 1px solid var(--line); }
.map-editor .map-issues, .map-editor [role=status] { color: var(--gold); font-size: 13px; }
.map-editor ul { margin: 4px 0 0; padding-left: 18px; max-height: 90px; overflow: auto; }
@media (min-width: 901px) {
  .map-editor .map-details { max-height: 68dvh; overflow: auto; }
}
@media (max-width: 900px) {
  .map-editor .map-workspace { grid-template-columns: minmax(0, 1fr); }
  dialog:has(.map-editor) .dialog-body { padding: 10px; }
}
`
