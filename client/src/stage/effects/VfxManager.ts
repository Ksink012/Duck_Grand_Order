import * as T from 'three'
import type { VfxSpec } from '../../protocol/types'
import { colorHex } from '../utils/classIcons'
import { disposeTree } from '../utils/graphics'

type Kind = VfxSpec['kind']
const lifetimes: Record<Kind, number> = {
  slash: 340, projectile: 460, magicCircle: 1100, guardSpark: 480,
  shockwave: 530, holyPillar: 1050, spiritWisp: 1450,
}

// Tessellate the seal and tapered strokes once per pooled layer.
export function sealGeometry() {
  const vertices: number[] = []
  function stroke(radius: number, width: number, sides: number, angle = 0) {
    for (let i = 0; i < sides; i++) {
      const a = angle + 2 * Math.PI * i / sides, b = a + 2 * Math.PI / sides
      for (const [r, t] of [[radius,a],[radius,b],[radius-width,a],[radius-width,a],[radius,b],[radius-width,b]]) {
        vertices.push(r * Math.cos(t), r * Math.sin(t), 0)
      }
    }
  }
  for (const r of [1,0.94,0.73,0.42,0.39]) stroke(r, 0.012, 96)
  for (let i = 0; i < 3; i++) stroke(0.92, 0.014, 4, i * Math.PI / 6)
  return new T.BufferGeometry().setAttribute('position', new T.Float32BufferAttribute(vertices, 3))
}

function crescent(width: number) {
  const points: T.Vector3[] = []
  for (let i = 0; i <= 40; i++) {
    const angle = i * 0.085 - 1.7
    points.push(new T.Vector3(Math.cos(angle), Math.sin(angle), 0))
  }
  for (let i = 39; i >= 1; i--) {
    const angle = i * 0.085 - 1.7, r = 1 - width * Math.sin(Math.PI * i / 40)
    points.push(new T.Vector3(r * Math.cos(angle), r * Math.sin(angle), 0))
  }
  return new T.ShapeGeometry(new T.Shape(points.map(p => new T.Vector2(p.x, p.y))))
}

// A band of cut diamonds and radial strokes, kept separate from the rotating seal.
function runes() {
  const vertices: number[] = []
  for (let i = 0; i < 32; i++) {
    const a = Math.PI * i / 16
    const point = (x: number, y: number) => vertices.push(
      x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a), 0)
    const w = i % 2 ? 0.022 : 0.06
    for (const side of [-1, 1]) {
      point(0.76, 0); point(0.84, w * side); point(0.92, 0)
      point(0.95, 0.014 * side); point(0.95, 0); point(1, 0)
    }
  }
  return new T.BufferGeometry().setAttribute('position', new T.Float32BufferAttribute(vertices, 3))
}

const whiteGold = 0xfff3bf
type Animate = (t: number, pulse: number, fade: number) => void

class Effect {
  readonly root = new T.Group()
  private readonly from = new T.Vector3()
  private readonly to = new T.Vector3()
  private readonly tinted: T.MeshBasicMaterial[] = []
  private readonly animate: Animate
  private time = 0
  private duration = 1
  private tabletop = false

  constructor(readonly kind: Kind) {
    switch (kind) {
      case 'slash': this.animate = this.slash(); break
      case 'projectile': this.animate = this.bolt(); break
      case 'magicCircle':
      case 'holyPillar': this.animate = this.ritual(); break
      default: this.animate = this.burst()
    }
  }

  private light(color?: number) {
    const material = new T.MeshBasicMaterial({
      blending: T.AdditiveBlending, transparent: true, depthWrite: false, side: T.DoubleSide,
    })
    material.forceSinglePass = true
    if (color == null) this.tinted.push(material)
    else material.color.setHex(color)
    return material
  }

  private layer(geometry: T.BufferGeometry, color?: number) {
    const mesh = new T.Mesh(geometry, this.light(color))
    mesh.renderOrder = 8
    this.root.add(mesh)
    return mesh
  }

  private instances(geometry: T.BufferGeometry, count: number, color?: number) {
    const mesh = new T.InstancedMesh(geometry, this.light(color), count)
    mesh.instanceMatrix.setUsage(T.DynamicDrawUsage)
    mesh.frustumCulled = false
    mesh.renderOrder = 8
    this.root.add(mesh)
    return mesh
  }

  start(spec: VfxSpec, from: T.Vector3, to: T.Vector3, tabletop: boolean) {
    this.time = 0
    this.duration = Math.max(1, spec.durationMs ?? lifetimes[this.kind]) / 1000
    this.from.copy(from)
    this.to.copy(to)
    this.tabletop = tabletop
    for (const material of this.tinted) material.color.setHex(colorHex(spec.color ?? 'gold')).multiplyScalar(1.9)
    this.root.visible = true
    if (this.kind !== 'projectile') this.root.position.copy(to)
    this.tick(0)
  }

  tick(dt: number) {
    this.time += dt
    const t = this.time / this.duration
    if (t >= 1) {
      this.root.visible = false
      return
    }
    this.animate(t, Math.sin(t * Math.PI), Math.min(1, (1 - t) * 2.4))
  }

  private slash(): Animate {
    const blade = this.layer(crescent(0.28))
    const core = this.layer(crescent(0.072), whiteGold)
    core.scale.setScalar(0.97)
    return (t, pulse, fade) => {
      this.root.rotation.set(0.18, 0.2, 2.1 - 4.6 * t)
      this.root.scale.set(0.65 + pulse * 0.5, 0.64 + t, 1)
      blade.material.opacity = 0.74 * fade
      core.material.opacity = fade
    }
  }

  private bolt(): Animate {
    const halo = this.layer(new T.OctahedronGeometry(1, 1))
    const core = this.layer(new T.OctahedronGeometry(), whiteGold)
    const trail = this.instances(new T.CylinderGeometry(1, 0.73, 1, 8, 1, true), 14)
    const part = new T.Object3D(), up = new T.Vector3(0, 1, 0)
    const a = new T.Vector3(), b = new T.Vector3(), delta = new T.Vector3()
    const at = (point: T.Vector3, t: number) => {
      point.lerpVectors(this.from, this.to, t)
      point.y += 0.65 * Math.sin(Math.PI * t)
    }
    return (t, pulse, fade) => {
      at(a, t)
      core.position.copy(a)
      halo.position.copy(a)
      delta.subVectors(this.to, this.from)
      delta.y += 0.65 * Math.PI * Math.cos(Math.PI * t)
      core.quaternion.setFromUnitVectors(up, delta.normalize())
      halo.quaternion.copy(core.quaternion)
      core.scale.set(0.095, 0.28 + 0.34 * pulse, 0.095)
      halo.scale.copy(core.scale).multiplyScalar(1.85)
      halo.material.opacity = 0.58
      // Sample along the actual flight arc so the tail also bends on long shots.
      for (let i = 0; i < trail.count; i++) {
        at(b, Math.max(0, t - (i + 1) * 0.024))
        const length = delta.subVectors(a, b).length()
        const radius = 0.115 * (1 - i / trail.count)
        part.position.lerpVectors(a, b, 0.5)
        part.quaternion.setFromUnitVectors(up, delta.normalize())
        part.scale.set(radius, length * 1.08, radius)
        part.updateMatrix()
        trail.setMatrixAt(i, part.matrix)
        a.copy(b)
      }
      trail.instanceMatrix.needsUpdate = true
      trail.material.opacity = 0.52 * fade
    }
  }

  private ritual(): Animate {
    const seal = this.layer(sealGeometry())
    const outer = this.layer(runes(), 0xffc965)
    const inner = this.layer(runes(), whiteGold)
    const core = this.layer(new T.CylinderGeometry(0.05, 0.14, 1, 16), whiteGold)
    const halo = this.layer(new T.CylinderGeometry(0.31, 0.52, 1, 24, 1, true))
    return (t, pulse, fade) => {
      const radius = 0.6 + pulse * 0.96
      for (const disc of [seal, outer, inner]) {
        disc.rotation.x = this.tabletop ? 0 : -Math.PI / 2
        disc.material.opacity = Math.min(1, t * 8, fade)
      }
      seal.scale.setScalar(radius)
      outer.scale.setScalar(radius)
      inner.scale.setScalar(radius * 0.68)
      seal.rotation.z = t * 1.7
      outer.rotation.z = t * 2.6
      inner.rotation.z = -t * 3.8
      const height = pulse * (this.kind === 'holyPillar' ? 5.6 : 1.35)
      core.position.y = halo.position.y = height / 2
      core.scale.y = halo.scale.y = height
      core.material.opacity = fade
      halo.material.opacity = pulse * 0.23
    }
  }

  private burst(): Animate {
    const guard = this.kind === 'guardSpark', wisp = this.kind === 'spiritWisp'
    const sparks = this.instances(new T.OctahedronGeometry(), 28, wisp ? undefined : 0xffd574)
    const part = new T.Object3D()
    const rim = wisp ? null : this.layer(new T.RingGeometry(0.95, 1, 96), guard ? 0xffac34 : undefined)
    const core = wisp ? null : this.layer(new T.RingGeometry(0.975, 1, 96), whiteGold)
    const glint = guard ? this.layer(new T.OctahedronGeometry(), whiteGold) : null
    return (t, pulse, fade) => {
      if (rim && core) {
        const r = 0.12 + Math.sqrt(t) * (guard ? 1.28 : 2.25)
        rim.rotation.x = core.rotation.x = guard || this.tabletop ? 0 : -Math.PI / 2
        rim.scale.setScalar(r)
        core.scale.setScalar(r * (guard ? 0.94 : 0.72))
        rim.material.opacity = core.material.opacity = fade
      }
      if (glint) {
        glint.scale.set(1.14, 0.14, 0.08).multiplyScalar(Math.max(0, 1 - 2.8 * t))
        glint.rotation.z = 0.36
      }
      sparks.material.opacity = fade
      for (let i = 0; i < sparks.count; i++) {
        const angle = i * 2.39996, k = (i * 17 % 29) / 29
        if (wisp) {
          part.position.set(Math.cos(angle + t * 3) * k * 0.65, t * (1.25 + k * 2.5), Math.sin(angle) * 0.45)
          part.scale.setScalar((0.023 + k * 0.04) * pulse)
          part.scale.y *= 1.9
        } else {
          const r = 0.12 + Math.sqrt(t) * (0.84 + k * 1.27)
          const x = r * Math.cos(angle), y = r * Math.sin(angle)
          if (guard || this.tabletop) part.position.set(x, y, 0.22 * k)
          else part.position.set(x, pulse * (0.2 + k * 0.85), y)
          part.rotation.set(guard || this.tabletop ? 0 : Math.PI / 2, 0, angle - Math.PI / 2)
          part.scale.set(0.037, (guard ? 0.32 : 0.18) * (1 - t), 0.037)
        }
        part.updateMatrix()
        sparks.setMatrixAt(i, part.matrix)
      }
      sparks.instanceMatrix.needsUpdate = true
    }
  }
}

export class VfxManager {
  readonly group = new T.Group()
  private readonly pool = new Map<Kind, Effect[]>()

  play(spec: VfxSpec, from: T.Vector3, to: T.Vector3, tabletop = false) {
    const bucket = this.pool.get(spec.kind) ?? []
    let item = bucket.find(fx => !fx.root.visible)
    if (!item) {
      if (bucket.length >= 12) item = bucket.shift()!
      else {
        item = new Effect(spec.kind)
        this.group.add(item.root)
      }
      bucket.push(item)
      this.pool.set(spec.kind, bucket)
    }
    item.start(spec, from, to, tabletop)
  }

  update(dt: number) {
    for (const effects of this.pool.values()) {
      for (const fx of effects) if (fx.root.visible) fx.tick(dt)
    }
  }

  clear() {
    for (const effects of this.pool.values()) for (const fx of effects) fx.root.visible = false
  }

  dispose() {
    this.pool.clear()
    disposeTree(this.group)
  }
}
