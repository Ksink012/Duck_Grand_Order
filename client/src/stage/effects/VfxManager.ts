import * as T from 'three'
import type { VfxSpec } from '../../protocol/types'
import { colorHex } from '../utils/classIcons'
import { disposeTree } from '../utils/graphics'

type Kind = VfxSpec['kind']
const lifetimes: Record<Kind, number> = {
  trueNameReveal: 1100, trueNameReject: 680,
  slash: 340, projectile: 460, magicCircle: 1100, guardSpark: 480,
  shockwave: 530, holyPillar: 1050, spiritWisp: 1450,
  spiritDrain: 1000, spiritBreak: 1500,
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
  const geom = new T.BufferGeometry().setAttribute('position', new T.Float32BufferAttribute(vertices, 3))
  geom.computeVertexNormals()
  return geom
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
  const geom = new T.BufferGeometry().setAttribute('position', new T.Float32BufferAttribute(vertices, 3))
  geom.computeVertexNormals()
  return geom
}

// Local coordinates keep the plasma attached to each moving shard or blade.
// A single program per vertex layout avoids compiling a variant per effect.
const profile = { seal: 0, blade: 1, wave: 2, shard: 3, trail: 4, pillar: 5, filament: 6 }
const vertexShader = /* glsl */ `
  varying vec3 localPos;
  varying vec2 texCoord;
  void main() {
    localPos = position;
    texCoord = uv;
    vec4 p = vec4(position, 1.0);
    #ifdef USE_INSTANCING
      p = instanceMatrix * p;
    #endif
    gl_Position = projectionMatrix * modelViewMatrix * p;
  }
`
const fragmentShader = /* glsl */ `
  varying vec3 localPos;
  varying vec2 texCoord;
  uniform float age, gain;
  uniform int shape;
  uniform vec3 tint;
  void main() {
    float energy = 0.0;
    float mask = 1.0;
    if (shape == ${profile.blade}) {
      float depth = 1.0 - length(localPos.xy);
      float sweep = localPos.y * 16.0 + age * 36.0;
      float cut = abs(depth - 0.046 - 0.011 * sin(sweep));
      energy = 1.0 - smoothstep(0.005, 0.04, cut);
      mask = (1.0 - smoothstep(0.06, 0.29, depth)) * (0.83 + 0.17 * sin(sweep + depth * 62.0));
    } else if (shape == ${profile.wave}) {
      float crest = abs(length(localPos.xy) - 0.968);
      energy = 1.0 - smoothstep(0.003, 0.021, crest);
      mask = 1.0 - smoothstep(0.012, 0.13, crest);
    } else if (shape == ${profile.shard}) {
      float tip = abs(localPos.y);
      energy = 1.0 - smoothstep(0.0, 0.63, tip);
      mask = 1.0 - smoothstep(0.64, 1.0, tip);
    } else if (shape == ${profile.trail}) {
      float twist = texCoord.x * 18.84956 - age * 41.0;
      energy = pow(max(0.0001, 0.5 + 0.5 * cos(twist)), 6.0);
      mask = 0.38 + 0.62 * energy;
    } else if (shape == ${profile.pillar} || shape == ${profile.filament}) {
      float h = localPos.y + 0.5;
      float spiral = texCoord.x * 37.69911 + h * 8.0 - age * 24.0;
      energy = pow(max(0.0001, 0.5 + 0.5 * cos(spiral)), 8.0);
      mask = smoothstep(0.0, 0.045, h) * (1.0 - smoothstep(0.63, 1.0, h));
      if (shape == ${profile.filament}) energy = 0.85;
      else mask *= 0.24 + 0.76 * energy;
    }
    vec3 core = vec3(3.6, 2.95, 1.92);
    gl_FragColor = vec4(mix(tint * 1.65, core, energy), mask * gain);
  }
`

const whiteGold = 0xfff3bf
type Animate = (t: number, pulse: number, fade: number) => void

class Effect {
  readonly root = new T.Group()
  private readonly from = new T.Vector3()
  private readonly to = new T.Vector3()
  private readonly tint = new T.Color()
  private readonly age = { value: 0 }
  private readonly animate: Animate
  private time = 0
  private duration = 1
  private tabletop = false
  private wide = false // 是否铺满画面

  constructor(readonly kind: Kind) {
    switch (kind) {
      case 'trueNameReveal': {
        const seal = this.ritual(), shards = this.burst()
        this.animate = (t, pulse, fade) => {
          seal(t, pulse, fade)
          const u = Math.max(0, (t - 0.22) / 0.78)
          shards(u, pulse, fade * Math.min(1, u * 14))
        }
        break
      }
      case 'slash': this.animate = this.slash(); break
      case 'projectile': this.animate = this.bolt(); break
      case 'magicCircle':
      case 'holyPillar': this.animate = this.ritual(); break
      case 'spiritDrain':
      case 'spiritBreak': this.animate = this.absorb(); break
      default: this.animate = this.burst()
    }
  }

  private light(shape: number, color?: number) {
    const material = new T.ShaderMaterial({
      vertexShader, fragmentShader,
      uniforms: {
        shape: { value: shape }, gain: { value: 1 }, age: this.age,
        tint: { value: color == null ? this.tint : new T.Color(color) },
      },
      blending: T.AdditiveBlending, transparent: true, depthWrite: false, side: T.DoubleSide,
    })
    material.forceSinglePass = true
    return material
  }

  private layer(geometry: T.BufferGeometry, shape: number, color?: number) {
    const mesh = new T.Mesh(geometry, this.light(shape, color))
    mesh.renderOrder = 8
    this.root.add(mesh)
    return mesh
  }

  private instances(geometry: T.BufferGeometry, count: number, shape: number) {
    const mesh = new T.InstancedMesh(geometry, this.light(shape), count)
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
    this.tint.setHex(this.kind === 'trueNameReject' ? 0xff3214 :
      this.kind === 'trueNameReveal' ? 0xffb72e : colorHex(spec.color ?? 'gold'))
    this.root.visible = true
    this.wide = spec.scale != null
    this.root.scale.setScalar(spec.scale ?? 1)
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
    this.age.value = t
    this.animate(t, Math.sin(t * Math.PI), Math.min(1, (1 - t) * 2.4))
  }

  private slash(): Animate {
    const blade = this.layer(crescent(0.3), profile.blade)
    return (t, pulse, fade) => {
      this.root.rotation.set(0.18, 0.2, 2.1 - 4.6 * t)
      this.root.scale.set(0.65 + pulse * 0.5, 0.64 + t, 1)
      blade.material.uniforms.gain.value = fade
    }
  }

  private bolt(): Animate {
    const halo = this.layer(new T.OctahedronGeometry(1, 1), profile.seal)
    const core = this.layer(new T.OctahedronGeometry(), profile.shard)
    const trail = this.instances(new T.CylinderGeometry(1, 0.73, 1, 8, 1, true), 14, profile.trail)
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
      halo.material.uniforms.gain.value = 0.24 + 0.07 * pulse
      core.material.uniforms.gain.value = 0.6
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
      trail.material.uniforms.gain.value = 0.36 * fade
    }
  }

  private ritual(): Animate {
    const reveal = this.kind === 'trueNameReveal'
    const seal = this.layer(sealGeometry(), profile.seal)
    const outer = this.layer(runes(), profile.seal, 0xffc965)
    const inner = this.layer(runes(), profile.seal, whiteGold)
    const discs = [seal, outer, inner]
    const core = this.layer(new T.CylinderGeometry(0.05, 0.14, 1, 16, 1, true), profile.filament)
    const halo = this.layer(new T.CylinderGeometry(0.31, 0.52, 1, reveal ? 6 : 24, 1, true), profile.pillar)
    return (t, pulse, fade) => {
      const radius = reveal ? 0.18 + 1.54 * (1 - (1 - t) ** 4) : 0.6 + pulse * 0.96
      for (let i = 0; i < discs.length; i++) {
        const disc = discs[i]
        disc.rotation.x = this.tabletop ? 0 : reveal ? -0.46 : -Math.PI / 2
        disc.material.uniforms.gain.value = Math.min(1, t * 8, fade)
      }
      seal.scale.setScalar(radius)
      outer.scale.setScalar(radius)
      inner.scale.setScalar(radius * 0.68)
      seal.rotation.z = t * 1.7
      outer.rotation.z = t * 2.6
      inner.rotation.z = -t * 3.8
      const charge = T.MathUtils.smoothstep(t, 0.12, 0.26)
      const height = charge * (reveal ? 4.6 : this.kind === 'holyPillar' ? 5.6 : 1.35) * Math.min(1, fade * 2)
      if (reveal) halo.rotation.y = t * 4
      // 地图是正俯视的平面，竖直光柱没有透视感，铺满画面时不画
      core.visible = halo.visible = !this.wide
      core.position.y = halo.position.y = height / 2
      core.scale.y = halo.scale.y = height
      core.material.uniforms.gain.value = charge * fade * (0.32 + 0.39 * (1 - t))
      halo.material.uniforms.gain.value = charge * fade * 0.44
    }
  }

  /** 灵基化成光流进从者：drain 是吸走一部分，break 是整颗碎开再汇过去。原点在从者 */
  private absorb(): Animate {
    const shatter = this.kind === 'spiritBreak'
    const motes = this.instances(new T.OctahedronGeometry(), shatter ? 60 : 34, profile.seal)
    const inhale = this.layer(new T.RingGeometry(0.83, 1, 72), profile.wave)
    const arrive = this.layer(new T.RingGeometry(0.83, 1, 72), profile.wave)
    const part = new T.Object3D(), up = new T.Vector3(0, 1, 0)
    const start = new T.Vector3(), bend = new T.Vector3(), here = new T.Vector3(), next = new T.Vector3()
    const curve = (out: T.Vector3, u: number) => out.set(0, 0, 0)
      .addScaledVector(start, (1 - u) ** 2).addScaledVector(bend, 2 * u * (1 - u))
    return (t, _pulse, fade) => {
      const dx = this.from.x - this.to.x, dy = this.from.y - this.to.y
      const far = Math.max(0.5, Math.hypot(dx, dy))
      // 吸：光圈往灵基收；碎：光圈从灵基炸开
      const open = Math.min(1, t / (shatter ? 0.42 : 0.5))
      inhale.position.set(dx, dy, 0)
      inhale.scale.setScalar(shatter ? 0.2 + 1.5 * (1 - (1 - open) ** 3) : 0.95 - 0.72 * open * open)
      inhale.material.uniforms.gain.value = shatter ? (1 - open) * 1.2 : Math.sin(open * Math.PI) * 0.8
      const land = T.MathUtils.clamp((t - 0.6) / 0.4, 0, 1)
      arrive.scale.setScalar(0.2 + (shatter ? 1.5 : 0.62) * (1 - (1 - land) ** 3))
      arrive.material.uniforms.gain.value = land > 0 ? (1 - land) * (shatter ? 1.3 : 0.9) : 0
      motes.material.uniforms.gain.value = Math.min(1, fade * 1.4) * 0.8
      for (let i = 0; i < motes.count; i++) {
        const angle = i * 2.39996, k = (i * 17 % 29) / 29
        const wait = shatter ? 0.24 + k * 0.2 : k * 0.42
        const u = T.MathUtils.clamp((t - wait) / (shatter ? 0.42 : 0.44), 0, 1)
        const spread = shatter ? (0.25 + k * 0.95) * (1 - (1 - Math.min(1, t / 0.3)) ** 3) : 0.17
        start.set(dx + Math.cos(angle) * spread, dy + Math.sin(angle) * spread, 0)
        // 每一缕往两侧鼓出去一点，看得出是流过去的
        const side = (i % 2 ? 1 : -1) * (0.2 + k * 0.75) * Math.min(1.1, far)
        bend.set(start.x / 2 - dy / far * side, start.y / 2 + dx / far * side, 0)
        const eased = u * u * (3 - 2 * u)
        curve(here, eased)
        curve(next, Math.min(1, eased + 0.04))
        part.position.copy(here)
        next.sub(here)
        if (next.lengthSq() > 1e-6) part.quaternion.setFromUnitVectors(up, next.normalize())
        const born = shatter ? Math.min(1, t * 14) : Math.min(1, u * 7)
        const w = (shatter ? 0.022 + k * 0.026 : 0.018 + k * 0.016) * born * (u >= 1 ? 0 : 1 - 0.45 * u)
        part.scale.set(w, w * (2.2 + 5 * Math.sin(u * Math.PI)), w)
        part.updateMatrix()
        motes.setMatrixAt(i, part.matrix)
      }
      motes.instanceMatrix.needsUpdate = true
    }
  }

  private burst(): Animate {
    const reveal = this.kind === 'trueNameReveal', reject = this.kind === 'trueNameReject'
    const guard = this.kind === 'guardSpark', wisp = this.kind === 'spiritWisp'
    const sparks = this.instances(new T.OctahedronGeometry(), 28, wisp ? profile.seal : profile.shard)
    const part = new T.Object3D()
    const radial = guard || reveal || reject
    const crackRing = (inner: number) => this.instances(new T.RingGeometry(inner, 1, 24, 1, 0, 0.72), 8, profile.seal)
    const thick = reject ? crackRing(0.91) : null, thin = reject ? crackRing(0.965) : null
    const rim = wisp || reveal || reject ? null : this.layer(new T.RingGeometry(0.83, 1, 96), profile.wave)
    const glint = guard ? this.layer(new T.OctahedronGeometry(), profile.shard) : null
    return (t, pulse, fade) => {
      const cracks = this.wide ? thin : thick
      if (thick && thin && cracks) {
        thick.visible = cracks === thick
        thin.visible = cracks === thin
        cracks.material.uniforms.gain.value = fade
        for (let i = 0; i < cracks.count; i++) {
          const angle = i * Math.PI / 4, offset = (i % 3 + 1) * t * t * 0.36
          part.position.set(Math.cos(angle + 0.36) * offset, Math.sin(angle + 0.36) * offset, 0)
          part.rotation.set(0, 0, angle + (i % 2 ? t : -t) * 0.24)
          part.scale.setScalar(0.55 + 0.51 * Math.min(1, t * 6))
          part.updateMatrix()
          cracks.setMatrixAt(i, part.matrix)
        }
        cracks.instanceMatrix.needsUpdate = true
      }
      if (rim) {
        const r = 0.12 + Math.sqrt(t) * (guard ? 1.28 : 2.25)
        rim.rotation.x = radial || this.tabletop ? 0 : -Math.PI / 2
        rim.scale.setScalar(r)
        rim.material.uniforms.gain.value = fade * (1 - 0.53 * t)
      }
      if (glint) {
        glint.scale.set(1.14, 0.14, 0.08).multiplyScalar(Math.max(0, 1 - 2.8 * t))
        glint.rotation.z = 0.36
      }
      sparks.material.uniforms.gain.value = fade * (wisp ? 0.5 : 0.62)
      for (let i = 0; i < sparks.count; i++) {
        const angle = i * 2.39996, k = (i * 17 % 29) / 29
        if (wisp) {
          part.position.set(Math.cos(angle + t * 3) * k * 0.65, t * (1.25 + k * 2.5), Math.sin(angle) * 0.45)
          part.scale.setScalar((0.023 + k * 0.04) * pulse)
          part.scale.y *= 1.9
        } else {
          const r = 0.12 + Math.sqrt(t) * (0.84 + k * 1.27)
          const x = r * Math.cos(angle), y = r * Math.sin(angle)
          if (radial || this.tabletop) part.position.set(x, y, 0.22 * k)
          else part.position.set(x, pulse * (0.2 + k * 0.85), y)
          part.rotation.set(radial || this.tabletop ? 0 : Math.PI / 2, 0, angle - Math.PI / 2)
          const width = reveal ? 0.035 + k * 0.055 : 0.037
          part.scale.set(width, (reveal ? 0.2 + k * 0.28 : guard ? 0.32 : 0.18) * (1 - t), width)
        }
        if (this.wide) part.scale.multiplyScalar(0.46) // 碎片铺开但不跟着变大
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
  private readonly effects: Effect[] = []

  play(spec: VfxSpec, from: T.Vector3, to: T.Vector3, tabletop = false) {
    const bucket = this.pool.get(spec.kind) ?? []
    let item: Effect | undefined
    for (let i = 0; i < bucket.length; i++) {
      if (!bucket[i].root.visible) { item = bucket[i]; break }
    }
    if (!item) {
      if (bucket.length >= 12) item = bucket.shift()!
      else {
        item = new Effect(spec.kind)
        this.effects.push(item)
        this.group.add(item.root)
      }
      bucket.push(item)
      this.pool.set(spec.kind, bucket)
    }
    item.start(spec, from, to, tabletop)
  }

  update(dt: number) {
    for (let i = 0; i < this.effects.length; i++) {
      const fx = this.effects[i]
      if (fx.root.visible) fx.tick(dt)
    }
  }

  clear() {
    for (const fx of this.effects) fx.root.visible = false
  }

  dispose() {
    this.pool.clear()
    this.effects.length = 0
    disposeTree(this.group)
  }
}
