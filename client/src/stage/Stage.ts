import * as T from 'three'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js'
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js'
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js'
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js'
import type {
  ActorClip, ActorRendererMode, GameView, MapDef, ScreenPos, StageActorSpec, StageAPI, StageMode, VfxSpec,
} from '../protocol/types'
import { CameraRig } from './CameraRig'
import { CoordinateBridge } from './CoordinateBridge'
import { Scenery } from './Scenery'
import type { ActorView, PlayOptions } from './actors/ActorView'
import { GltfActor } from './actors/GltfActor'
import { PortraitActor } from './actors/PortraitActor'
import { SpriteSheetActor } from './actors/SpriteSheetActor'
import { VfxManager } from './effects/VfxManager'
import { MapStage } from './map/MapStage'
import { disposeTree } from './utils/graphics'

type Listener = (id: string) => void
type Layout = { position: T.Vector3; size: number }
const tilt = 0.44
const backends = { portrait: PortraitActor, sprite: SpriteSheetActor, gltf: GltfActor }

function roster(view: GameView | null) {
  const specs: StageActorSpec[] = []
  const battles = view?.battles ?? []
  const own = view?.groups.find(g => g.id === view.me)
  const battle = battles.find(b => b.id === own?.battle)
    ?? battles.find(b => view?.me && b.groups.includes(view.me) && (!b.over || b.post?.[view.me]))
    ?? (!own ? battles.find(b => !b.over) : undefined)
  const strike = view?.strikes?.find(s => !s.over)
  const ids = battle?.groups ?? strike?.groups
  const groups = view?.groups.filter(g => !ids || ids.includes(g.id)) ?? []
  const ally = own && groups.includes(own) ? own.id : groups[0]?.id
  for (const g of groups) {
    for (const key of ['s', 'u'] as const) {
      const unit = g.units?.[key]
      if (!unit?.ref) continue
      specs.push({
        ref: unit.ref, groupId: g.id, name: unit.name, cls: unit.cls ?? (key === 's' ? g.cls : undefined),
        role: key === 's' ? 'servant' : 'usurper', side: g.id === ally ? 'ally' : 'enemy', dead: unit.dead,
      })
    }
  }
  const pending = battle?.pending ?? strike?.pending
  const targets = new Set(pending?.targets)
  if (pending?.target) targets.add(pending.target)
  const responding = pending?.queue?.[pending.idx ?? 0] ?? pending?.unit
  if (typeof responding === 'string') targets.add(responding)
  // Older engine snapshots carry the turn index in cur.
  const cur = battle?.cur
  const turn = typeof cur === 'string' ? cur : battle?.order?.[cur ?? battle.turnIdx ?? 0]
  return { specs, turn, targets }
}

const lobbyColor = 0x12132a

export class Stage implements StageAPI {
  private readonly scene = new T.Scene()
  private readonly renderer?: T.WebGLRenderer
  private readonly motion = window.matchMedia?.('(prefers-reduced-motion: reduce)')
  private reduced = this.motion?.matches ?? false
  private room?: RoomEnvironment
  private pmrem?: T.PMREMGenerator
  private envRT?: T.WebGLRenderTarget
  private composer?: EffectComposer
  private renderPass?: RenderPass
  private bloom?: UnrealBloomPass
  private output?: OutputPass
  private readonly rig = new CameraRig()
  private readonly bridge: CoordinateBridge
  private readonly battleGroup = new T.Group()
  private readonly actors = new Map<string, ActorView>()
  // Imported blob URLs can be revoked by the caller immediately after loading.
  private readonly imported = new Map<string, GltfActor>()
  private readonly layout = new Map<string, Layout>()
  private readonly effects = new VfxManager()
  private readonly scenery?: Scenery
  private readonly nodeListeners = new Set<Listener>()
  private readonly actorListeners = new Set<Listener>()
  private readonly observer?: ResizeObserver
  private mapStage?: MapStage
  private map: MapDef | null = null
  private mode: StageMode = 'lobby'
  private actorMode: ActorRendererMode = 'portrait'
  private width = 1
  private height = 1
  private raf = 0
  // 大厅用接近黑的冷色，衬出标题；进了战场还是原来的暖褐色
  private readonly backdrop = new T.Color(lobbyColor)
  private previous = 0
  private fade = 1
  private selectedTarget: string | null = null
  private disposed = false

  constructor(private readonly container: HTMLElement) {
    this.bridge = new CoordinateBridge(container, () => this.rig.active)
    this.frame()
    this.scene.background = this.backdrop
    try {
      this.renderer = new T.WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'high-performance' })
    } catch (error) {
      console.warn('WebGL unavailable. Using projected stage coordinates only.', error)
    }
    if (this.renderer) {
      const canvas = this.renderer.domElement
      this.renderer.outputColorSpace = T.SRGBColorSpace
      this.renderer.toneMapping = T.ACESFilmicToneMapping
      this.renderer.toneMappingExposure = 1.08
      this.setupLighting(this.renderer)
      canvas.style.cssText = 'display:block;width:100%;height:100%'
      container.appendChild(canvas)
      this.scenery = new Scenery()
      this.battleGroup.add(this.scenery.arena)
      this.battleGroup.visible = false
      const sun = new T.DirectionalLight(0xffe4bf, 2.6)
      sun.position.set(-4,8,6)
      const rim = new T.DirectionalLight(0x9db4ed, 2)
      rim.position.set(4,3,-5)
      this.scene.add(this.scenery.lobby, this.battleGroup, this.effects.group,
        new T.HemisphereLight(0xfff5ef,0x745052,1.65), sun, rim)
    }
    this.resize()
    if (typeof ResizeObserver !== 'undefined') {
      this.observer = new ResizeObserver(this.resize)
      this.observer.observe(container)
    }
    window.addEventListener('resize', this.resize)
    this.motion?.addEventListener('change', this.motionChanged)
    document.addEventListener('visibilitychange', this.visibilityChanged)
    if (this.renderer) this.raf = requestAnimationFrame(this.tick)
  }

  private motionChanged = () => { this.reduced = this.motion?.matches ?? false }
  private visibilityChanged = () => { this.previous = 0 }

  private setupLighting(renderer: T.WebGLRenderer) {
    if (!renderer.extensions.has('EXT_color_buffer_float') &&
        !renderer.extensions.has('EXT_color_buffer_half_float')) return
    let target: T.WebGLRenderTarget | undefined
    try {
      this.room = new RoomEnvironment()
      this.pmrem = new T.PMREMGenerator(renderer)
      this.envRT = this.pmrem.fromScene(this.room)
      this.scene.environment = this.envRT.texture
      this.scene.environmentIntensity = 0.65

      target = new T.WebGLRenderTarget(1, 1, { type: T.HalfFloatType })
      this.composer = new EffectComposer(renderer, target)
      this.renderPass = new RenderPass(this.scene, this.rig.active)
      this.bloom = new UnrealBloomPass(new T.Vector2(1, 1), 0.34, 0.32, 0.94)
      this.output = new OutputPass()
      this.composer.addPass(this.renderPass)
      this.composer.addPass(this.bloom)
      this.composer.addPass(this.output)
    } catch (error) {
      if (!this.composer) target?.dispose()
      this.disablePost(renderer, error)
    }
  }

  private disposePost() {
    this.renderPass?.dispose()
    // r175 omits this material from UnrealBloomPass.dispose().
    this.bloom?.materialHighPassFilter.dispose()
    this.bloom?.dispose()
    this.output?.dispose()
    this.composer?.dispose() // owns both the supplied target and its clone
    this.composer = this.renderPass = this.bloom = this.output = undefined
  }

  private disablePost(renderer: T.WebGLRenderer, error: unknown) {
    renderer.setRenderTarget(null)
    renderer.autoClear = true
    renderer.toneMapping = T.ACESFilmicToneMapping
    this.disposePost()
    console.warn('HDR pipeline unavailable. Rendering directly.', error)
  }

  private mapInsets: [number, number] = [44, 0]
  private lobbyFocus: [number, number] = [0, 0]
  private resize = () => {
    this.width = this.container.clientWidth
    this.height = this.container.clientHeight
    const css = this.container.ownerDocument?.defaultView?.getComputedStyle(this.container)
    this.rig.setBattleInsets((parseFloat(css?.getPropertyValue('--bar') ?? '') || 44) + 116,
      parseFloat(css?.getPropertyValue('--rail') ?? '') || 216)
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    this.renderer?.setPixelRatio(dpr)
    this.renderer?.setSize(this.width, this.height, false)
    if (this.composer && this.renderer) {
      try {
        this.composer.setPixelRatio(dpr)
        this.composer.setSize(Math.max(1, this.width), Math.max(1, this.height))
        this.bloom?.resolution.set(Math.max(1, this.width), Math.max(1, this.height))
      } catch (error) { this.disablePost(this.renderer, error) }
    }
    this.rig.update(0, this.width, this.height)
  }

  private tick = (now: number) => {
    if (this.disposed || !this.renderer) return
    this.raf = requestAnimationFrame(this.tick)
    if (document.hidden) {
      this.previous = 0
      return
    }
    const dt = this.previous ? Math.min(0.05, Math.max(0, (now - this.previous) / 1000)) : 0
    this.previous = now
    this.rig.update(dt, this.width, this.height)
    if (this.mode === 'lobby') this.scenery?.updateLobby(dt, this.bridge.screenToWorldOnPlane(...this.lobbyFocus))
    if (this.mode === 'map') this.mapStage?.update(dt)
    if (this.mode === 'battle') {
      this.scenery?.updateArena(dt)
      for (const actor of this.actors.values()) actor.update(dt)
    }
    if (this.disposed) return
    this.effects.update(dt)
    if (this.fade < 1) {
      this.fade = Math.min(1, this.fade + dt * 3)
      this.renderer.domElement.style.opacity = String(1 - 0.55 * (1 - this.fade) ** 3)
    }
    if ((this.mode === 'battle' || this.mode === 'lobby') && !this.reduced && this.composer && this.renderPass) {
      this.renderPass.camera = this.rig.active
      try {
        this.composer.render(dt)
        return
      } catch (error) { this.disablePost(this.renderer, error) }
    }
    this.renderer.render(this.scene, this.rig.active)
  }

  private frame() {
    this.rig.setMapInsets(...(this.mode === 'map' ? this.mapInsets : [0, 0]) as [number, number])
    if (this.mode === 'map' && this.map) this.rig.frame(this.map.w * 0.0107, this.map.h * 0.0103)
    else if (this.mode === 'battle') this.rig.frame(11.4, 7.4, tilt, 0.65)
    else this.rig.frame(10, 8)
  }

  setMode(mode: StageMode) {
    if (this.disposed || mode === this.mode) return
    this.clearHover()
    this.mode = mode
    this.fade = 0
    if (this.renderer) this.renderer.domElement.style.opacity = '0.45'
    this.effects.clear()
    if (this.scenery) this.scenery.lobby.visible = mode === 'lobby'
    this.backdrop.set(mode === 'lobby' ? lobbyColor : 0x1b1517)
    this.battleGroup.visible = mode === 'battle'
    if (this.mapStage) this.mapStage.group.visible = mode === 'map'
    this.frame()
    if (this.renderer) this.rig.easeIn()
  }

  setLobbyFocus(x: number, y: number) { this.lobbyFocus = [x, y] }
  playLobbyIntro() { this.scenery?.playIntro() }
  skipLobbyIntro() { this.scenery?.skipIntro() }

  syncMap(map: MapDef | null, view: GameView | null, highlights?: Parameters<StageAPI['syncMap']>[2]) {
    if (this.disposed) return
    if (this.map?.id !== map?.id || this.map?.w !== map?.w || this.map?.h !== map?.h) {
      this.mapStage?.dispose()
      this.map = map
      this.mapStage = this.renderer && map ? new MapStage(map) : undefined
      if (this.mapStage) {
        this.mapStage.group.visible = this.mode === 'map'
        this.scene.add(this.mapStage.group)
      }
      if (this.mode === 'map') {
        this.frame()
        if (this.renderer && this.fade === 0) this.rig.easeIn()
      }
    }
    this.mapStage?.sync(view, highlights)
    if (!this.mapStage?.hovered) this.container.style.cursor = ''
  }

  syncBattle(view: GameView | null) {
    if (this.disposed) return
    const { specs, turn, targets } = roster(view)
    this.layout.clear()
    for (const side of ['ally', 'enemy'] as const) {
      const team = specs.filter(s => s.side === side)
      if (!team.length) continue
      const sign = side === 'ally' ? -1 : 1
      const columns = Math.min(4, team.length)
      const rows = Math.ceil(team.length / columns)
      const size = Math.min(1, 2.35 / columns, 1.3 / rows)
      team.forEach((spec, i) => {
        const row = Math.floor(i / columns)
        const count = Math.min(columns, team.length - row * columns)
        const f = count === 1 ? 0.5 : (i % columns) / (count - 1)
        const span = columns <= 2 ? 1.9 : 3.25
        const x = sign * (2.6 + (f - 0.5) * span)
        const depth = (side === 'ally' ? 0.85 : 0.95) + 0.7 * f
        // Each additional row needs a full portrait plus clearance in screen space.
        const z = rows === 1 ? -sign * depth :
          ((2.2 + row * 2.6) * size - 2.75) / Math.sin(tilt)
        const position = new T.Vector3(x, 0, z)
        this.layout.set(spec.ref, { position, size })
        if (!this.renderer) return
        let actor = this.actors.get(spec.ref)
        if (!actor || actor.spec.cls !== spec.cls || actor.spec.name !== spec.name || actor.spec.side !== side) {
          this.releaseActor(spec.ref)
          actor = new backends[this.actorMode](spec)
          this.battleGroup.add(actor.group)
          this.actors.set(spec.ref, actor)
        }
        actor.group.scale.setScalar(size)
        actor.moveTo(position)
        actor.setDead(spec.dead)
        actor.setActiveTurn(turn === spec.ref || turn === spec.groupId)
        actor.setTargeted(targets.has(spec.ref) || targets.has(spec.groupId))
        actor.setSelected(spec.ref === this.selectedTarget)
      })
    }
    for (const ref of this.actors.keys()) if (!this.layout.has(ref)) this.releaseActor(ref)
  }

  private releaseActor(ref: string) {
    const actor = this.actors.get(ref)
    const custom = this.imported.get(ref)
    if (custom && actor !== custom) custom.dispose()
    actor?.dispose()
    this.imported.delete(ref)
    this.actors.delete(ref)
  }

  setActorMode(mode: ActorRendererMode) {
    if (this.disposed || this.actorMode === mode) return
    this.actorMode = mode
    for (const [ref, actor] of this.actors) {
      const saved = mode === 'gltf' ? this.imported.get(ref) : undefined
      const next = saved ?? new backends[mode](actor.spec)
      next.moveTo(actor.group.position)
      next.group.scale.copy(actor.group.scale)
      actor.transferTo(next)
      if (actor === this.imported.get(ref)) actor.group.removeFromParent()
      else actor.dispose()
      this.actors.set(ref, next)
      this.battleGroup.add(next.group)
    }
  }

  async loadCustomGltf(unitRef: string, url: string) {
    const actor = this.actors.get(unitRef)
    if (!(actor instanceof GltfActor)) throw new Error('Select gltf mode and sync the actor before loading a model')
    await actor.loadUrl(url)
    if (this.actors.get(unitRef) === actor) this.imported.set(unitRef, actor)
  }

  playActorClip(unitRef: string, clip: ActorClip, opts?: PlayOptions) {
    const actor = this.actors.get(unitRef)
    if (actor) actor.play(clip, opts)
    else if (!this.disposed) opts?.onImpact?.()
  }

  playVfx(spec: VfxSpec) {
    if (!this.renderer || this.disposed) return
    if (spec.kind === 'spiritDrain' || spec.kind === 'spiritBreak') {
      const seconds = (spec.durationMs ?? 1000) / 1000
      const path = this.mode === 'map' && spec.nodeId ? this.mapStage?.absorbPath(spec.nodeId, seconds * 0.62) : null
      if (!path) return
      path.from.z = path.to.z = 0.3
      this.effects.play(spec, path.from, path.to, true)
      return
    }
    const source = spec.fromUnit && this.actors.get(spec.fromUnit)
    const target = (spec.toUnit && this.actors.get(spec.toUnit)) || source
    const ground = ['magicCircle', 'shockwave', 'holyPillar'].includes(spec.kind)
    const node = spec.nodeId && this.mapStage?.getNodeWorldPos(spec.nodeId)
    const to = node || (target ? ground ? target.group.position.clone() : target.getAnchor() : new T.Vector3())
    if (this.mode === 'map') {
      if (spec.kind === 'trueNameReveal' || spec.kind === 'trueNameReject') {
        // 铺满整个地图区域：太小会像落在某个地点上，让人误以为对方在那里
        const { x, y, halfHeight } = this.rig.mapView()
        to.set(x, y, 0)
        spec = { ...spec, scale: halfHeight * (spec.kind === 'trueNameReveal' ? 0.87 : 1.2) }
      }
      to.z += 0.3
    }
    else if (ground) to.y += 0.04
    else to.z += 0.58
    this.effects.play(spec, source ? source.getAnchor() : to, to, this.mode === 'map')
  }

  private anchor(ref: string) {
    const slot = this.layout.get(ref)
    return this.actors.get(ref)?.getAnchor() ?? slot?.position.clone().add(new T.Vector3(0, 1.47 * slot.size, 0))
  }

  cameraFocus(id: string) {
    const p = this.mode === 'map' ? this.mapStage?.getNodeWorldPos(id) : this.anchor(id)
    if (p) this.rig.focus(p.x, p.y - p.z * Math.tan(this.mode === 'battle' ? tilt : 0))
  }

  cameraShake(intensity: number) { if (!this.reduced) this.rig.shake(intensity) }
  cameraUltimate(unitRef: string, durationMs?: number): Promise<void> {
    const p = this.anchor(unitRef)
    return p && this.renderer && !this.disposed ? this.rig.dollyUltimate(p, durationMs) : Promise.resolve()
  }
  cameraRestore() { this.clearHover(); this.rig.restore(); this.rig.reset() }

  getCenterScreenPos(): ScreenPos {
    const r = this.container.getBoundingClientRect()
    return { x: r.left + this.width / 2, y: r.top + this.height / 2, visible: !this.disposed }
  }
  private missing() { return { ...this.getCenterScreenPos(), visible: false } }

  getActorScreenPos(unitRef: string): ScreenPos {
    const p = this.actors.get(unitRef)?.getRestAnchor() ?? this.anchor(unitRef)
    return p && this.mode === 'battle' ? this.bridge.worldToScreen(p) : this.missing()
  }
  getNodeScreenPos(nodeId: string): ScreenPos {
    if (this.mode !== 'map') return this.missing()
    if (this.mapStage) return this.mapStage.getNodeScreenPos(nodeId, this.bridge)
    const n = this.map?.nodes.find(node => node.id === nodeId)
    return n && this.map ? this.bridge.worldToScreen(new T.Vector3(
      (n.x - this.map.w / 2) / 100, (this.map.h / 2 - n.y) / 100, 0,
    )) : this.missing()
  }

  onNodeClick(cb: Listener) {
    this.nodeListeners.add(cb)
    return () => { this.nodeListeners.delete(cb) }
  }
  onActorClick(cb: Listener) {
    this.actorListeners.add(cb)
    return () => { this.actorListeners.delete(cb) }
  }

  setSelectedTarget(unitRef: string | null) {
    this.selectedTarget = unitRef
    for (const actor of this.actors.values()) actor.setSelected(actor.ref === unitRef)
  }

  hover(clientX: number, clientY: number) {
    if (this.disposed || !this.isMap || !this.mapStage) return
    const id = this.mapStage.pickNode(this.bridge.raycaster(clientX, clientY))
    if (id !== this.mapStage.hovered) this.mapStage.setHovered(id)
    this.container.style.cursor = this.mapStage.hovered ? 'pointer' : ''
  }

  clearHover() {
    this.mapStage?.setHovered(null)
    this.container.style.cursor = ''
  }

  click(x: number, y: number) {
    const ray = this.bridge.raycaster(x, y)
    if (this.mode === 'map') {
      const id = this.mapStage?.pickNode(ray)
      if (id) this.nodeListeners.forEach(cb => cb(id))
    } else if (this.mode === 'battle') {
      this.battleGroup.updateMatrixWorld(true)
      const groups = Array.from(this.actors.values(), actor => actor.group)
      for (const hit of ray.intersectObjects(groups, true)) {
        let object = hit.object
        while (object.visible && object.parent && object.parent !== this.battleGroup) object = object.parent
        if (object.visible && object.parent === this.battleGroup) {
          this.actorListeners.forEach(cb => cb(object.name))
          break
        }
      }
    }
  }

  /** 底栏有多高，地图就往上让多少 */
  setMapInset(bottom: number) {
    this.mapInsets = [44, Math.min(bottom, this.height * 0.36)]
    if (this.mode === 'map') this.rig.setMapInsets(...this.mapInsets)
  }
  panBy(dx: number, dy: number) { if (this.mode === 'map') this.rig.panBy(dx,dy) }
  zoomAt(x: number, y: number, factor: number) {
    if (this.mode !== 'map') return
    this.clearHover()
    const rect = this.container.getBoundingClientRect()
    this.rig.zoomAt(x - rect.left, y - rect.top, factor)
  }
  focusOwn() {
    this.clearHover()
    if (this.mode === 'map' && this.mapStage?.current) this.cameraFocus(this.mapStage.current)
  }
  get isMap() { return this.mode === 'map' }

  dispose() {
    if (this.disposed) return
    this.disposed = true
    this.clearHover()
    if (this.renderer) cancelAnimationFrame(this.raf)
    this.observer?.disconnect()
    window.removeEventListener('resize', this.resize)
    this.motion?.removeEventListener('change', this.motionChanged)
    document.removeEventListener('visibilitychange', this.visibilityChanged)
    this.rig.restore()
    this.nodeListeners.clear()
    this.actorListeners.clear()
    this.mapStage?.dispose()
    this.mapStage = undefined
    this.map = null
    for (const ref of this.actors.keys()) this.releaseActor(ref)
    this.layout.clear()
    this.effects.dispose()
    this.scenery?.dispose()
    this.disposePost()
    this.scene.environment = null
    this.envRT?.dispose()
    this.pmrem?.dispose()
    this.room?.dispose()
    disposeTree(this.scene)
    this.renderer?.dispose()
    this.renderer?.domElement.remove()
  }
}
