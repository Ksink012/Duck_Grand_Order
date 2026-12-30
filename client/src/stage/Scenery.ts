import * as T from 'three'
import { sealGeometry } from './effects/VfxManager'
import { brass, disposeTree, painted, plane, ring } from './utils/graphics'

export class Scenery {
  readonly lobby = new T.Group()
  readonly arena = new T.Group()
  private readonly hoops = new T.Group()
  private readonly metal: T.Material[] = []
  /** 开场动画播到第几秒，没在播就是 null */
  private intro: number | null = null
  private readonly glide = new T.Vector3()
  private readonly dial = new T.Mesh(sealGeometry(), new T.MeshBasicMaterial({
    color: brass, side: T.DoubleSide, transparent: true, opacity: 0.42, depthWrite: false,
  }))
  private readonly motes: T.Points
  private readonly inner = new T.Mesh(sealGeometry(), new T.MeshBasicMaterial({
    color: brass,
    transparent: true, opacity: 0.28, depthWrite: false,
  }))
  private readonly embers: T.Points
  private readonly clock = { value: 0 }

  constructor() {
    for (let i = 0; i < 6; i++) {
      const hoop = new T.Mesh(new T.TorusGeometry(2.2 + i * 0.39, i % 2 ? 0.022 : 0.011, 6, 128),
        new T.MeshStandardMaterial({ color: brass, metalness: 0.58, roughness: 0.32, emissive: 0x402209, transparent: true }))
      hoop.rotation.set(0.6 * i, i * 1.4, i)
      const gem = new T.Mesh(new T.OctahedronGeometry(0.1), new T.MeshBasicMaterial({ color: 0xffdb8c, transparent: true }))
      this.metal.push(hoop.material, gem.material)
      gem.position.x = 2.2 + i * 0.39
      hoop.add(gem)
      this.hoops.add(hoop)
    }
    const dust = new Float32Array(110 * 3)
    for (let i = 0; i < dust.length; i += 3) {
      const angle = Math.random() * 2 * Math.PI, r = Math.sqrt(Math.random()) * 4.5
      dust.set([Math.cos(angle) * r, Math.sin(angle) * r, Math.random() * 2 - 1], i)
    }
    this.motes = new T.Points(new T.BufferGeometry().setAttribute('position', new T.BufferAttribute(dust, 3)),
      new T.PointsMaterial({ color: 0xffda8c, size: 2, sizeAttenuation: false, transparent: true, opacity: 0.58 }))
    this.lobby.add(this.hoops, this.motes)

    const sparks = new Float32Array(108 * 3)
    for (let i = 0; i < sparks.length; i += 3) {
      const angle = Math.random() * 2 * Math.PI, r = Math.sqrt(Math.random()) * 6.8
      sparks.set([Math.cos(angle) * r, Math.random() * 2, Math.sin(angle) * r], i)
    }
    const seeds = Float32Array.from({ length: sparks.length / 3 }, (_, i) => i)
    this.embers = new T.Points(new T.BufferGeometry().setAttribute('position',
      new T.BufferAttribute(sparks, 3)).setAttribute('aSeed', new T.Float32BufferAttribute(seeds, 1)), new T.ShaderMaterial({
      uniforms: { uTime: this.clock },
      transparent: true, depthWrite: false, blending: T.AdditiveBlending,
      vertexShader: `
        uniform float uTime;
        attribute float aSeed;
        varying float vFade;
        void main() {
          vec3 p = position;
          float speed = 0.08 + mod(aSeed, 7.0) * 0.025;
          p.y = mod(p.y + uTime * speed, 2.0);
          vFade = smoothstep(0.0, 0.36, p.y) * (1.0 - smoothstep(1.35, 2.0, p.y));
          gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
          gl_PointSize = 3.0 + 9.0 * speed;
        }`,
      fragmentShader: `
        varying float vFade;
        void main() {
          float r = length(gl_PointCoord * 2.0 - 1.0);
          float glow = 1.0 - smoothstep(0.0, 1.0, r);
          gl_FragColor = vec4(vec3(1.4, 0.64, 0.16), glow * vFade * 0.72);
        }`,
    }))
    this.arena.add(this.embers)

    const floor = plane(46,46,painted(1024,1024,c => {
      const glow = c.createRadialGradient(512,512,0,512,512,495)
      glow.addColorStop(0,'#564044')
      glow.addColorStop(0.32,'#362938')
      glow.addColorStop(0.62,'#21191f')
      glow.addColorStop(1,'#1b1517')
      c.fillStyle = glow
      c.fillRect(0,0,1024,1024)
      c.translate(512,512)
      c.strokeStyle = '#d3ab6c33'
      for (let i = 0; i < 72; i++) {
        c.rotate(Math.PI / 36)
        c.beginPath()
        c.moveTo(160, 0)
        c.lineTo(i % 3 ? 169 : 185, 0)
        c.stroke()
      }
    }))
    floor.material.transparent = false
    floor.material.depthWrite = true
    floor.rotation.x = -Math.PI / 2
    this.dial.rotation.x = -Math.PI / 2
    this.dial.position.y = 0.008
    this.dial.scale.setScalar(6.94)
    this.inner.rotation.x = -Math.PI / 2
    this.inner.position.y = 0.006
    this.inner.scale.setScalar(3.85)
    this.arena.add(floor, this.dial, this.inner)
    for (const radius of [4.2, 7.14, 8.35, 8.46]) {
      const line = ring(radius, 0.025, brass, 0.52)
      line.rotation.x = -Math.PI / 2
      line.position.y = 0.01
      this.arena.add(line)
    }
  }

  playIntro() { this.intro = 0 }
  skipIntro() { this.intro = null }

  /** aim 是标题徽记所在的位置：平时星盘在它后面暗着转，开场时先在正中展开、最亮 */
  updateLobby(dt: number, aim: T.Vector3) {
    let size = 1, spin = 1, light = 0.17, away = 1
    if (this.intro !== null) {
      const t = this.intro += dt
      const open = 1 - (1 - T.MathUtils.clamp((t - 0.75) / 1.5, 0, 1)) ** 4
      away = T.MathUtils.smootherstep(t, 2.7, 3.8)
      size = 0.04 + 0.96 * open
      spin = 1 + 22 * (1 - open)
      light = T.MathUtils.lerp(open, light, away)
      if (t > 4) this.intro = null
    }
    this.glide.copy(aim).multiplyScalar(away)
    this.lobby.position.copy(this.glide)
    this.hoops.scale.setScalar(size)
    for (const m of this.metal) m.opacity = light
    ;(this.motes.material as T.PointsMaterial).opacity = 0.58 * Math.min(1, light * 1.6)
    dt *= spin
    this.hoops.rotation.y += dt * 0.13
    this.hoops.rotation.z += dt * 0.07
    this.motes.rotation.z -= dt * 0.024
    for (let i = 0; i < this.hoops.children.length; i++) {
      this.hoops.children[i].rotation.x += dt * (0.09 + i * 0.03)
    }
  }

  updateArena(dt: number) {
    this.dial.rotation.z -= dt * 0.022
    this.inner.rotation.z += dt * 0.038
    this.embers.rotation.y += dt * 0.035
    this.clock.value += dt
  }

  dispose() {
    disposeTree(this.lobby)
    disposeTree(this.arena)
  }
}
