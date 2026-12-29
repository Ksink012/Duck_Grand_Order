import * as T from 'three'
import type { GameView, MapDef, MapNode, StageAPI } from '../../protocol/types'
import type { CoordinateBridge } from '../CoordinateBridge'
import { brass, disposeTree, emblem, painted, plane, replaceImage, ring } from '../utils/graphics'

type Highlights = NonNullable<Parameters<StageAPI['syncMap']>[2]>
type Plate = ReturnType<typeof plane>
type Token = { group: T.Group; target: T.Vector3; key: string }
const scale = 0.01

function route(map: MapDef, a: MapNode, b: MapNode) {
  // Long horizontal links wrap around the row.
  const bypass = a.y === b.y && map.nodes.some(n =>
    n.y === a.y && (n.x - a.x) * (n.x - b.x) < 0)
  const y = a.y + (a.y > map.h / 2 ? 1 : -1) * Math.min(78, map.h - a.y - 12, a.y - 12)
  return bypass ? [a, { x: a.x, y }, { x: b.x, y }, b] : [a, b]
}

function previewLine() {
  const texture = painted(128, 64, c => {
    c.shadowColor = '#fff'
    c.shadowBlur = 14
    c.fillStyle = '#fffb'
    c.fillRect(-20, 27, 168, 10)
    c.fillStyle = '#fff'
    c.fillRect(-20, 30, 168, 4)
    c.beginPath()
    c.moveTo(44, 16)
    c.lineTo(82, 32)
    c.lineTo(44, 48)
    c.lineTo(54, 32)
    c.fill()
  })
  texture.wrapS = T.RepeatWrapping
  const line = plane(1, 0.26, texture)
  line.material.blending = T.AdditiveBlending
  line.position.z = -0.008
  line.visible = false
  return line
}

function drawLinks(c: CanvasRenderingContext2D, map: MapDef, width: number, height: number) {
  c.scale(2, 2)
  const { w, h } = map
  c.strokeStyle = '#cea567'
  c.lineWidth = 2
  for (const x of [9, w - 9]) for (const y of [9, h - 9]) {
    c.beginPath()
    c.moveTo(x + (x === 9 ? 60 : -60), y)
    c.lineTo(x, y)
    c.lineTo(x, y + (y === 9 ? 60 : -60))
    c.stroke()
  }
  const find = (id: string) => map.nodes.find(n => n.id === id)
  for (const edge of map.edges) {
    const a = find(edge.a), b = find(edge.b)
    if (!a || !b || a === b) continue
    const blocked = edge.type === 'block', fall = edge.type === 'fall'
    const color = blocked ? '#948683' : fall ? '#929ace' : '#e4bb76'
    const points = route(map, a, b)
    for (let i = 1; i < points.length; i++) {
      const start = points[i - 1], end = points[i]
      const dx = end.x - start.x, dy = end.y - start.y
      const len = Math.hypot(dx, dy)
      if (!len) continue
      const trim = Math.min(width * len / (2 * Math.abs(dx)), height * len / (2 * Math.abs(dy)))
      const from = start === a ? trim : 0, to = end === b ? len - trim : len
      if (to <= from) continue
      c.save()
      c.translate(start.x, start.y)
      c.rotate(Math.atan2(dy, dx))
      c.strokeStyle = c.fillStyle = color
      c.lineWidth = blocked ? 1.5 : 2.4
      c.shadowColor = '#120d14'
      c.shadowBlur = 5
      if (fall) c.setLineDash([7, 5])
      c.beginPath()
      if (blocked) {
        for (let x = from + 3; x < to; x += 8) {
          c.moveTo(x - 3, 4)
          c.lineTo(x + 3, -4)
        }
      } else {
        c.moveTo(from, 0)
        c.lineTo(to, 0)
      }
      c.stroke()
      if (end === b && (edge.type === 'one' || fall)) {
        c.beginPath()
        c.moveTo(to, 0)
        c.lineTo(to - 12, 6)
        c.lineTo(to - 12, -6)
        c.fill()
      }
      c.restore()
    }
  }
}

function label(id: string, width: number, height: number, flags: string) {
  return painted(width * 3, height * 3, c => {
    c.scale(3, 3)
    const move = flags.includes('m'), scout = flags.includes('s')
    const current = flags.includes('c')
    const trim = move ? '#ffcf61' : scout ? '#88dbe4' : '#b89a65'
    c.fillStyle = move ? '#48351e' : scout ? '#203541' : '#221b23'
    c.fillRect(0, 0, width, height)
    c.strokeStyle = trim
    c.lineWidth = move || scout ? 3 : 1.4
    c.strokeRect(2, 2, width - 4, height - 4)
    if (current) {
      c.strokeStyle = '#ffdfa3'
      c.lineWidth = 2
      c.beginPath()
      c.ellipse(width / 2, height / 2, width / 2 - 6, height / 2 - 6, 0, 0, Math.PI * 2)
      c.stroke()
    }
    if (scout && move) {
      c.fillStyle = '#88dbe4'
      c.fillRect(width * 0.3, height - 6, width * 0.4, 3)
    }
    c.fillStyle = current || move || scout ? trim : '#ede2cd'
    c.font = 'bold ' + Math.min(24, height * 0.36) + 'px "Microsoft YaHei", serif'
    c.textAlign = 'center'
    c.textBaseline = 'middle'
    c.fillText(id, width / 2, height / 2, width - 23)
  })
}

function token(cls: string | undefined, own: boolean) {
  const group = new T.Group()
  const disc = new T.Mesh(new T.CircleGeometry(0.25, 40), new T.MeshBasicMaterial({ color: 0x211b23 }))
  const rim = ring(0.26, own ? 0.035 : 0.017, own ? 0xffdb86 : brass)
  const icon = emblem(cls, 0.43)
  rim.position.z = 0.005
  icon.position.z = 0.012
  group.add(disc, rim, icon)
  if (own) {
    const badge = plane(0.27, 0.27, painted(80, 80, c => {
      c.fillStyle = '#edca80'
      c.beginPath()
      c.arc(40,40,38,0,Math.PI * 2)
      c.fill()
      c.fillStyle = '#221923'
      c.font = 'bold 54px sans-serif'
      c.textAlign = 'center'
      c.fillText('我', 40, 59)
    }))
    badge.position.set(0.19, 0.19, 0.024)
    group.add(badge)
  }
  return group
}

export class MapStage {
  readonly group = new T.Group()
  private readonly plates: Plate[] = []
  private readonly positions = new Map<string, T.Vector3>()
  private readonly tokens = new Map<string, Token>()
  private readonly links = new T.Group()
  private readonly preview = [previewLine(), previewLine(), previewLine()]
  private hoverPlate?: Plate
  get hovered() { return this.hoverPlate?.name ?? null }
  private readonly marker = emblem(undefined, 0.43, '/assets/class/Akasha-Key.png')
  private activeChain?: string
  private time = 0
  private readonly w: number
  private readonly h: number
  current?: string | null

  constructor(readonly map: MapDef) {
    this.w = Math.min(154, map.nw ?? 122)
    this.h = Math.min(84, map.nh ?? 66)
    const bg = plane(map.w * scale, map.h * scale, painted(512, 512, c => {
      c.fillStyle = '#413543'
      c.fillRect(0,0,512,512)
      c.fillStyle = '#756349'
      for (let x = 0; x < 512; x += 32) {
        c.fillRect(x,0,1,512)
        c.fillRect(0,x,512,1)
      }
    }))
    bg.material.color.setHex(0xcbc0c6)
    bg.material.transparent = false
    bg.material.depthWrite = true
    bg.position.z = -0.06
    replaceImage(bg.material, '/assets/map-bg/' + encodeURIComponent(map.id) + '.jpg')
    const paths = plane(map.w * scale, map.h * scale,
      painted(map.w * 2, map.h * 2, c => drawLinks(c, map, this.w, this.h)))
    paths.position.z = -0.04
    this.group.add(bg, paths, this.links, this.marker, ...this.preview)
    this.marker.visible = false
    for (const n of map.nodes) this.addPlate(n)
  }

  private addPlate(n: MapNode) {
    const p = new T.Vector3((n.x - this.map.w / 2) * scale, (this.map.h / 2 - n.y) * scale, 0)
    this.positions.set(n.id, p)
    const plate = plane(this.w * scale, this.h * scale, label(n.id, this.w, this.h, ''))
    plate.material.transparent = false
    plate.material.depthWrite = true
    plate.name = n.id
    plate.userData.flags = ''
    plate.position.copy(p)
    this.group.add(plate)
    this.plates.push(plate)
  }

  private chain(open: string | null) {
    const key = open == null ? '' : String(open)
    if (key === this.activeChain) return
    this.activeChain = key
    disposeTree(this.links)
    this.group.add(this.links)
    const chain = this.map.chains.find((c, i) => c.name === key || String(i) === key)
    if (!chain) return
    for (const [a,b] of chain.segments) {
      const start = this.positions.get(a), end = this.positions.get(b)
      if (!start || !end) continue
      const length = start.distanceTo(end)
      const link = plane(length, 0.22, painted(Math.ceil(length * 200), 44, c => {
        c.strokeStyle = '#ffd673'
        c.lineWidth = 4
        c.shadowColor = '#ffbd38'
        c.shadowBlur = 10
        for (let x = 0; x < c.canvas.width; x += 26) {
          c.beginPath()
          c.ellipse(x, 22, 17, x % 52 ? 5 : 10, 0, 0, Math.PI * 2)
          c.stroke()
        }
      }))
      link.rotation.z = Math.atan2(end.y - start.y, end.x - start.x)
      link.position.lerpVectors(start, end, 0.5)
      link.position.z = -0.015
      link.material.blending = T.AdditiveBlending
      this.links.add(link)
    }
  }

  sync(view: GameView | null, highlights: Highlights = {}) {
    const me = view?.groups.find(g => g.id === view.me)
    this.current = highlights.current === undefined ? me?.loc ?? me?.here : highlights.current
    const akasha = highlights.akasha === undefined ? view?.akasha?.loc : highlights.akasha
    const point = akasha ? this.positions.get(akasha) : undefined
    this.marker.visible = !!point
    if (point) this.marker.position.copy(point).add(new T.Vector3(this.w * 0.005, -this.h * 0.004, 0.07))
    this.chain(view?.openChain ?? null)
    for (const plate of this.plates) {
      const id = plate.name
      const flags = (this.current === id ? 'c' : '') + (highlights.move?.includes(id) ? 'm' : '') +
        (highlights.scout?.includes(id) ? 's' : '')
      if (plate.userData.flags === flags) continue
      plate.userData.flags = flags
      plate.material.map!.dispose()
      plate.material.map = label(id, this.w, this.h, flags)
    }

    this.setHovered(this.hovered)
    const seen = new Set<string>()
    const at = new Map<string, Token[]>()
    for (const g of view?.groups ?? []) {
      const id = g.loc ?? g.here
      if (!id || !this.positions.has(id) || !g.alive || seen.has(g.id)) continue
      seen.add(g.id)
      const cls = g.cls ?? g.units?.s?.cls
      const own = g.id === view?.me
      const key = cls + '/' + own
      let item = this.tokens.get(g.id)
      if (!item || item.key !== key) {
        const group = token(cls, own)
        group.position.copy(item?.group.position ?? this.positions.get(id)!)
        if (item) disposeTree(item.group)
        item = { group, key, target: new T.Vector3() }
        this.tokens.set(g.id, item)
        this.group.add(group)
      }
      const stack = at.get(id) ?? []
      if (own) stack.unshift(item)
      else stack.push(item)
      at.set(id, stack)
    }
    for (const [id, stack] of at) {
      const size = Math.min(0.86, this.w * scale / (stack.length * 0.54))
      stack.forEach((item, i) => {
        item.group.scale.setScalar(size)
        item.target.copy(this.positions.get(id)!)
        item.target.x += this.w * scale / 2 - (0.04 + i * 0.54) * size
        item.target.y += this.h * scale / 2 + size * 0.15
        item.target.z = 0.1 + i * 0.003
        if (item.group.position.z === 0) item.group.position.copy(item.target)
      })
    }
    for (const [id, item] of this.tokens) if (!seen.has(id)) {
      disposeTree(item.group)
      this.tokens.delete(id)
    }
  }

  setHovered(nodeId: string | null) {
    const plate = this.plates.find(p => p.name === nodeId && /[ms]/.test(p.userData.flags))
    this.hoverPlate = plate
    for (const line of this.preview) line.visible = false
    if (!plate) return
    const start = this.map.nodes.find(n => n.id === this.current)
    const end = this.map.nodes.find(n => n.id === plate.name)
    if (!start || !end || start === end) return
    const points = route(this.map, start, end)
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1], b = points[i], line = this.preview[i - 1]
      const dx = b.x - a.x, dy = a.y - b.y
      line.visible = true
      line.position.x = (a.x + b.x - this.map.w) * scale / 2
      line.position.y = (this.map.h - a.y - b.y) * scale / 2
      line.rotation.z = Math.atan2(dy, dx)
      line.scale.x = Math.hypot(dx, dy) * scale
      line.material.map!.repeat.x = line.scale.x / 0.52
      line.material.color.setHex(plate.userData.flags.includes('s') ? 0x58ecff : 0xffbb42)
    }
  }

  update(dt: number) {
    this.time += dt
    const a = 1 - Math.exp(-9 * dt)
    for (const plate of this.plates) {
      const lift = T.MathUtils.damp(plate.position.z, plate === this.hoverPlate ? 0.06 : 0, 18, dt)
      plate.position.z = lift
      plate.position.y = this.positions.get(plate.name)!.y + lift * this.h * scale / 2
      plate.scale.setScalar(1 + lift * 1.3)
      plate.material.color.setScalar(1 + lift * 13)
    }
    for (const line of this.preview) if (line.visible) {
      line.material.map!.offset.x = -this.time * 1.7
      line.material.opacity = 0.86 + 0.14 * Math.sin(this.time * 6)
    }
    for (const item of this.tokens.values()) item.group.position.lerp(item.target, a)
    for (const link of this.links.children) {
      if (link instanceof T.Mesh) link.material.opacity = 0.78 + 0.22 * Math.sin(5 * this.time)
    }
  }

  pickNode(raycaster: T.Raycaster) {
    this.group.updateMatrixWorld(true)
    return raycaster.intersectObjects(this.plates, false)[0]?.object.name ?? null
  }

  getNodeWorldPos(nodeId: string) { return this.positions.get(nodeId)?.clone() ?? null }
  getNodeScreenPos(nodeId: string, bridge: CoordinateBridge) {
    const p = this.getNodeWorldPos(nodeId)
    return p ? bridge.worldToScreen(p) : { x: 0, y: 0, visible: false }
  }

  dispose() {
    this.tokens.clear()
    this.positions.clear()
    this.plates.length = 0
    disposeTree(this.group)
  }
}
