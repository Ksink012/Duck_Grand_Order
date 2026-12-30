import * as T from 'three'
import type { GameView, MapDef, MapNode, StageAPI } from '../../protocol/types'
import type { CoordinateBridge } from '../CoordinateBridge'
import { brass, disposeTree, emblem, painted, plane, ring } from '../utils/graphics'
import { mapArt } from './mapArt'
import { SpiritMark } from './SpiritMark'
import {
  bannerSize, drawBanner, drawFlow, drawFrame, drawLine, framePad, lineTile, themeFor, type MapTheme, type MarkKind,
} from './mapThemes'

type Highlights = NonNullable<Parameters<StageAPI['syncMap']>[2]>
type Plate = ReturnType<typeof plane>
type Place = {
  id: string
  /** 底图上这个地点的配图，悬停时抬起来的就是它 */
  picture: Plate
  frame: Plate
  hit: Plate
  size: [number, number]
  flags: string
}
type Route = { body: Plate; flow: Plate }
type Token = { group: T.Group; target: T.Vector3; key: string; size: number }
const scale = 0.01

// 沿折线铺一条带子。tile 是贴图一个周期对应的底图像素
function ribbon(points: T.Vector3[], width: number, tile: number, map: T.Texture) {
  const position: number[] = [], uv: number[] = [], index: number[] = []
  let along = 0
  points.forEach((p, i) => {
    const before = points[i - 1], after = points[i + 1]
    const inward = before ? p.clone().sub(before).normalize() : after.clone().sub(p).normalize()
    const outward = after ? after.clone().sub(p).normalize() : inward
    const tangent = inward.clone().add(outward).normalize()
    const miter = width / 2 / Math.max(0.5, tangent.dot(inward))
    if (before) along += p.distanceTo(before)
    for (const side of [1, -1]) {
      position.push(p.x - tangent.y * miter * side, p.y + tangent.x * miter * side, 0)
      uv.push(along / (tile * scale), side > 0 ? 1 : 0)
    }
    if (after) index.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2)
  })
  const geometry = new T.BufferGeometry()
  geometry.setAttribute('position', new T.Float32BufferAttribute(position, 3))
  geometry.setAttribute('uv', new T.Float32BufferAttribute(uv, 2))
  geometry.setIndex(index)
  const mesh: Plate = new T.Mesh(geometry as T.PlaneGeometry,
    new T.MeshBasicMaterial({ map, transparent: true, depthWrite: false, side: T.DoubleSide }))
  mesh.visible = false
  return mesh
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
  private readonly theme: MapTheme
  private readonly places: Place[] = []
  private readonly positions = new Map<string, T.Vector3>()
  private readonly tokens = new Map<string, Token>()
  private readonly routes = new Map<string, Route>()
  private readonly textures = new Map<string, T.Texture>()
  private readonly banners = new Map<string, Plate>()
  private readonly spirits = new Map<string, SpiritMark>()
  /** 被吸走的，散开再消失 */
  private readonly leaving = new Set<SpiritMark>()
  private own?: string
  /** 灵基汇入时自己的棋子鼓一下：还有多久、鼓多久 */
  private bump = { wait: 0, left: 0 }
  private readonly marker = emblem(undefined, 0.43, '/assets/class/Akasha-Key.png')
  private hover: string | null = null
  private selected: string | null = null
  /** 走锁链去的地点 */
  private byChain: string[] = []
  /** 靠地点牌、据点直接到的地点，不走路，所以不亮线 */
  private jump: string[] = []
  private landing = false
  private openChain: [string, string][] = []
  private time = 0
  current?: string | null
  get hovered() { return this.hover }

  constructor(readonly map: MapDef) {
    this.theme = themeFor(map.id)
    const art = this.artwork()
    const bg = plane(map.w * scale, map.h * scale, art)
    bg.material.transparent = false
    bg.material.depthWrite = true
    bg.position.z = -0.06
    this.group.add(bg, this.marker)
    this.marker.visible = false
    for (const n of map.nodes) this.addPlace(n, art)
  }

  private texture(key: string, make: () => T.Texture) {
    let texture = this.textures.get(key)
    if (!texture) this.textures.set(key, texture = make())
    return texture
  }

  // 底图只加载一份，整张背景和每个地点的配图共用。加载失败时退回写着地名的底板
  private artwork() {
    const { map } = this
    const url = (map as { bgDataUrl?: string }).bgDataUrl || '/assets/map-bg/' + encodeURIComponent(map.id) + '.jpg'
    const texture = this.texture('art', () => new T.TextureLoader().load(
      url, undefined, undefined, () => {
        if (!this.textures.size) return
        texture.image = painted(map.w, map.h, c => {
          c.fillStyle = '#2b2229'
          c.fillRect(0, 0, map.w, map.h)
          c.fillStyle = '#ede2cd'
          c.font = 'bold 22px "Microsoft YaHei", serif'
          c.textAlign = 'center'
          for (const n of map.nodes) c.fillText(n.id, n.x, n.y)
        }).image
        texture.needsUpdate = true
      }))
    texture.colorSpace = T.SRGBColorSpace
    texture.anisotropy = 8
    return texture
  }

  private point(x: number, y: number) {
    return new T.Vector3((x - this.map.w / 2) * scale, (this.map.h / 2 - y) * scale, 0)
  }

  private addPlace(n: MapNode, art: T.Texture) {
    const { map } = this
    const nw = map.nw ?? 122, nh = map.nh ?? 66
    const [x, y, w, h] = mapArt[map.id]?.pictures?.[n.id] ?? [n.x - nw / 2, n.y - nh / 2, nw, nh]
    const picture = plane(w * scale, h * scale, art)
    const uv = picture.geometry.getAttribute('uv')
    for (let i = 0; i < uv.count; i++)
      uv.setXY(i, (x + uv.getX(i) * w) / map.w, 1 - (y + (1 - uv.getY(i)) * h) / map.h)
    picture.position.copy(this.point(x + w / 2, y + h / 2))
    this.positions.set(n.id, picture.position.clone())
    const frame = plane((w + framePad * 2) * scale, (h + framePad * 2) * scale, art)
    frame.position.z = 0.012
    frame.visible = false
    picture.add(frame)
    // 点击范围：配图加上写在旁边的地名
    const left = Math.min(x, n.x - nw / 2), right = Math.max(x + w, n.x + nw / 2)
    const top = Math.min(y, n.y - nh / 2), bottom = Math.max(y + h, n.y + nh / 2)
    const hit = plane((right - left) * scale, (bottom - top) * scale, art)
    hit.material.opacity = 0
    hit.name = n.id
    hit.position.copy(this.point((left + right) / 2, (top + bottom) / 2))
    this.group.add(picture, hit)
    this.places.push({ id: n.id, picture, frame, hit, size: [w, h], flags: '' })
  }

  private frameTexture([w, h]: [number, number], kind: MarkKind | 'current', scout: boolean) {
    return this.texture(['frame', w, h, kind, scout].join('/'), () =>
      painted((w + framePad * 2) * 3, (h + framePad * 2) * 3, c => {
        c.scale(3, 3)
        c.translate(framePad, framePad)
        if (kind !== 'current') return drawFrame(c, this.theme, w, h, kind, scout)
        c.shadowColor = this.theme.under
        c.shadowBlur = 12
        c.strokeStyle = this.theme.core
        c.lineWidth = 2.4
        c.beginPath()
        const out = this.theme.inset ? 0 : 4
        c.roundRect(-out, -out, w + out * 2, h + out * 2, this.theme.radius && this.theme.radius + out)
        c.stroke()
      }))
  }

  /** 从 a 到 b 走的是底图上的哪条线；反着走时带 < 前缀 */
  private lineKey(a: string, b: string, chain = false) {
    const lines = mapArt[this.map.id]?.lines ?? {}
    const find = (mark: string) => mark + a + '|' + b in lines ? mark + a + '|' + b
      : mark + b + '|' + a in lines ? '<' + mark + b + '|' + a : null
    const edge = this.map.edges.find(e => (e.a === a && e.b === b) || (e.a === b && e.b === a))
    const open = this.openChain.some(([p, q]) => (p === a && q === b) || (p === b && q === a))
    const against = edge && edge.type !== 'two' && (edge.type === 'block' || edge.a !== a)
    if (open && (chain || !edge || against)) return find('#') ?? find('')
    return find('')
  }

  private route(key: string, scout: boolean) {
    const id = key + (scout ? '/s' : '')
    let route = this.routes.get(id)
    if (route) return route
    const lines = mapArt[this.map.id]?.lines ?? {}
    const flat = lines[key.replace('<', '')]
    if (!flat || flat.length < 4) return
    const points: T.Vector3[] = []
    for (let i = 0; i < flat.length; i += 2) points.push(this.point(flat[i], flat[i + 1]))
    if (key.startsWith('<')) points.reverse()
    let length = 0
    points.forEach((p, i) => { if (i) length += p.distanceTo(points[i - 1]) / scale })
    const width = this.theme.width * (key.includes('#') ? 1.7 : 1)
    const repeat = (name: string, draw: (c: CanvasRenderingContext2D) => void) => this.texture(name, () => {
      const texture = painted(lineTile.w, lineTile.h, draw)
      texture.wrapS = T.RepeatWrapping
      return texture
    })
    const body = ribbon(points, width * scale, width * lineTile.w / lineTile.h,
      repeat(scout ? 'line/s' : 'line', c => drawLine(c, this.theme, scout)))
    const flow = ribbon(points, width * scale, T.MathUtils.clamp(length, 60, 170),
      repeat('flow', c => drawFlow(c, this.theme)))
    // 线索墙的红绳本来就压在照片上面
    body.position.z = this.theme.ink === 'marker' ? 0.08 : -0.03
    flow.position.z = body.position.z + 0.004
    this.group.add(body, flow)
    this.routes.set(id, route = { body, flow })
    return route
  }

  private refresh() {
    const focus = this.hover ?? this.selected
    for (const { body, flow } of this.routes.values()) body.visible = flow.visible = false
    const light = (key: string | null, scout: boolean, opacity: number, moving: boolean) => {
      if (!key) return
      const route = this.route(key, scout)
      if (!route) return
      const { body, flow } = route
      body.visible = true
      body.material.opacity = opacity
      flow.visible = moving
    }
    // 开着的锁链一直微微发亮
    for (const [a, b] of this.openChain)
      light(mapArt[this.map.id]?.lines?.['#' + a + '|' + b] ? '#' + a + '|' + b : null, false, 0.55, false)
    for (const place of this.places) {
      const { id, flags, frame } = place
      const picked = !!flags && (id === this.hover || id === this.selected)
      const scout = flags.includes('s')
      const resting = flags && !this.landing
      const here = id === this.current && !picked
      frame.visible = picked || !!resting || here
      if (frame.visible) {
        const kind = picked ? 'pick' : resting ? scout ? 'scout' : 'move' : 'current'
        frame.material.map = this.frameTexture(place.size, kind, kind !== 'current' && scout)
      }
      if (this.landing) {
        // 选落点：亮出从这里能走出去的路
        if (picked && id === focus) for (const e of this.map.edges) {
          if (e.type === 'block' || (e.a !== id && (e.type !== 'two' || e.b !== id))) continue
          light(this.lineKey(id, e.a === id ? e.b : e.a), false, 1, true)
        }
      } else if (flags && this.current && id !== this.current && !this.jump.includes(id)) {
        light(this.lineKey(this.current, id, this.byChain.includes(id)), scout,
          picked ? 1 : focus && focus !== this.current ? 0.28 : 0.6, picked)
      }
    }
  }

  private syncBanners({ own, foe }: NonNullable<Highlights['strongholds']>) {
    const seen = new Set<string>()
    const add = (id: string, mine: boolean) => {
      const place = this.places.find(p => p.id === id)
      const key = (mine ? 'own/' : 'foe/') + id
      if (!place || seen.has(key)) return
      seen.add(key)
      if (this.banners.has(key)) return
      const [w, h] = place.size
      const size = Math.min(1, w / 110)
      const banner = plane(bannerSize.w * scale * size, bannerSize.h * scale * size,
        this.texture(mine ? 'banner' : 'banner/foe', () => painted(bannerSize.w * 4, bannerSize.h * 4, c => {
          c.scale(4, 4)
          drawBanner(c, this.theme, mine)
        })))
      // 自己的挂左上角，别组的挂左下角；地名写在图里的地图往外挪，别压住字
      const out = this.theme.inset ? 0.42 : 0.1
      banner.position.copy(place.picture.position).add(new T.Vector3(
        (-w / 2 + bannerSize.w * size * (this.theme.inset ? 0.42 : 0)) * scale,
        (mine ? 1 : -1) * (h / 2 - bannerSize.h * size * out) * scale, 0.085))
      this.banners.set(key, banner)
      this.group.add(banner)
    }
    own.forEach(id => add(id, true))
    foe.forEach(id => add(id, false))
    for (const [key, banner] of this.banners) if (!seen.has(key)) {
      this.group.remove(banner)
      banner.geometry.dispose()
      banner.material.dispose()
      this.banners.delete(key)
    }
  }

  sync(view: GameView | null, highlights: Highlights = {}) {
    this.jump = highlights.jump ?? []
    this.syncBanners(highlights.strongholds ?? { own: [], foe: [] })
    this.landing = !!highlights.landing
    this.selected = highlights.selected ?? null
    this.byChain = highlights.chain ?? []
    const me = view?.groups.find(g => g.id === view.me)
    this.current = highlights.current === undefined ? me?.loc ?? me?.here : highlights.current
    const akasha = highlights.akasha === undefined ? view?.akasha?.loc : highlights.akasha
    const point = akasha ? this.positions.get(akasha) : undefined
    this.marker.visible = !!point
    if (point) {
      const [w, h] = this.places.find(p => p.id === akasha)!.size
      this.marker.position.copy(point).add(new T.Vector3(w * scale / 2, -h * scale / 2, 0.09))
    }
    this.openChain = this.map.chains.find((c, i) => c.name === view?.openChain || String(i) === String(view?.openChain ?? ''))
      ?.segments ?? []
    this.own = view?.me ?? undefined
    for (const place of this.places) {
      const { id } = place
      place.flags = (highlights.move?.includes(id) ? 'm' : '') + (highlights.scout?.includes(id) ? 's' : '')
      const count = view?.spirits?.[id] ?? 0
      const owners = Array.from({ length: count }, (_, i) => {
        const from = view?.spiritOf?.[id]?.[i]
        const group = from && view?.groups.find(g => g.id === from)
        return group ? group.cls ?? group.units?.s?.cls ?? 'Unknown' : null
      })
      const key = owners.join('/') + '×' + count
      let mark = this.spirits.get(id)
      if (mark && mark.key !== key) {
        this.spirits.delete(id)
        this.leaving.add(mark)
        mark.leave()
        mark = undefined
      }
      if (count > 0 && !mark) {
        mark = new SpiritMark(key, owners, this.spiritPos(id)!)
        this.spirits.set(id, mark)
        this.group.add(mark.group)
      }
      const drinking = highlights.absorb?.loc === id && highlights.absorb.n > 0 ? highlights.absorb : null
      mark?.setProgress(drinking?.n ?? 0, drinking?.need ?? 0)
    }
    this.setHovered(this.hover)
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
        item = { group, key, target: new T.Vector3(), size: 1 }
        this.tokens.set(g.id, item)
        this.group.add(group)
      }
      const stack = at.get(id) ?? []
      if (own) stack.unshift(item)
      else stack.push(item)
      at.set(id, stack)
    }
    for (const [id, stack] of at) {
      const [w, h] = this.places.find(p => p.id === id)!.size
      const size = Math.min(0.86, w * scale / (stack.length * 0.54))
      stack.forEach((item, i) => {
        item.size = size
        item.group.scale.setScalar(size)
        item.target.copy(this.positions.get(id)!)
        item.target.x += w * scale / 2 - (0.04 + i * 0.54) * size
        // 地名写在图外的地图，棋子往下放一点，别挡住上面那个地点的名字
        item.target.y += h * scale / 2 + size * (this.theme.inset ? -0.22 : 0.15)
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
    this.hover = this.places.find(p => p.id === nodeId && p.flags)?.id ?? null
    this.refresh()
  }

  update(dt: number) {
    this.time += dt
    const a = 1 - Math.exp(-9 * dt)
    const choosing = !this.landing && this.places.some(p => p.flags)
    const breath = 0.86 + 0.14 * Math.sin(this.time * 2.6)
    for (const { id, flags, picture, frame } of this.places) {
      const hot = id === this.hover, picked = !!flags && (hot || id === this.selected)
      // 去不了的地点压暗，能去的保持原画亮度，不靠染色区分
      const shade = !choosing || flags || id === this.current ? 1 : 0.5
      const k = 1 - Math.exp(-14 * dt)
      picture.material.color.lerp(new T.Color(shade, shade, shade), k)
      picture.scale.setScalar(T.MathUtils.lerp(picture.scale.x, hot ? 1.07 : 1, k))
      picture.position.z = T.MathUtils.lerp(picture.position.z, hot ? 0.05 : 0, k)
      frame.material.opacity = picked || !flags ? 1 : breath
    }
    const flow = this.textures.get('flow')
    if (flow) flow.offset.x = -this.time * 0.75
    for (const mark of this.spirits.values()) mark.update(dt, this.time)
    for (const mark of this.leaving) if (!mark.update(dt, this.time)) {
      mark.dispose()
      this.leaving.delete(mark)
    }
    for (const item of this.tokens.values()) item.group.position.lerp(item.target, a)
    const own = this.own && this.tokens.get(this.own)
    if (own && this.bump.wait > 0) this.bump.wait -= dt
    else if (own && this.bump.left > 0) {
      this.bump.left = Math.max(0, this.bump.left - dt)
      own.group.scale.setScalar(own.size * (1 + 0.42 * Math.sin(Math.PI * this.bump.left / 0.5)))
    }
  }

  pickNode(raycaster: T.Raycaster) {
    this.group.updateMatrixWorld(true)
    return raycaster.intersectObjects(this.places.map(p => p.hit), false)[0]?.object.name ?? null
  }

  /** 下沿居中，避开左侧据点旗和右侧秘钥 */
  private spiritPos(id: string) {
    const place = this.places.find(p => p.id === id)
    return place && new T.Vector3(place.picture.position.x, place.picture.position.y - place.size[1] * scale / 2 - 0.13, 0.095)
  }

  /** 从这个地点的灵基到自己的棋子 */
  absorbPath(id: string, arriveIn: number) {
    const from = this.spiritPos(id), own = this.own && this.tokens.get(this.own)
    if (!from || !own) return null
    this.bump = { wait: arriveIn, left: 0.5 }
    return { from, to: own.target.clone() }
  }

  getNodeWorldPos(nodeId: string) { return this.positions.get(nodeId)?.clone() ?? null }
  getNodeScreenPos(nodeId: string, bridge: CoordinateBridge) {
    const p = this.getNodeWorldPos(nodeId)
    return p ? bridge.worldToScreen(p) : { x: 0, y: 0, visible: false }
  }

  dispose() {
    this.tokens.clear()
    this.positions.clear()
    this.places.length = 0
    this.routes.clear()
    this.banners.clear()
    this.spirits.clear()
    this.leaving.clear()
    for (const texture of this.textures.values()) texture.dispose()
    this.textures.clear()
    disposeTree(this.group)
  }
}
