import * as T from 'three'
import { sealGeometry } from './effects/VfxManager'
import { brass, painted, plane, ring } from './utils/graphics'

export class Scenery {
  readonly lobby = new T.Group()
  readonly arena = new T.Group()
  private readonly hoops = new T.Group()
  private readonly dial = new T.Mesh(sealGeometry(), new T.MeshBasicMaterial({
    color: brass, side: T.DoubleSide, transparent: true, opacity: 0.42, depthWrite: false,
  }))
  private readonly motes: T.Points
  private readonly embers: T.Points

  constructor() {
    for (let i = 0; i < 6; i++) {
      const hoop = new T.Mesh(new T.TorusGeometry(2.2 + i * 0.39, i % 2 ? 0.022 : 0.011, 6, 128),
        new T.MeshStandardMaterial({ color: brass, metalness: 0.58, roughness: 0.32, emissive: 0x402209 }))
      hoop.rotation.set(0.6 * i, i * 1.4, i)
      const gem = new T.Mesh(new T.OctahedronGeometry(0.1), new T.MeshBasicMaterial({ color: 0xffdb8c }))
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
    this.embers = new T.Points(new T.BufferGeometry().setAttribute('position',
      new T.BufferAttribute(sparks, 3).setUsage(T.DynamicDrawUsage)), new T.PointsMaterial({
      color: 0xffc568, size: 4, sizeAttenuation: false, transparent: true, opacity: 0.72,
      depthWrite: false, blending: T.AdditiveBlending,
      map: painted(32, 32, c => {
        const g = c.createRadialGradient(16,16,0,16,16,16)
        g.addColorStop(0, '#fff')
        g.addColorStop(0.3, '#fffc')
        g.addColorStop(1, '#fff0')
        c.fillStyle = g
        c.fillRect(0,0,32,32)
      }),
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
    this.arena.add(floor, this.dial)
    for (const radius of [4.2, 7.14, 8.35, 8.46]) {
      const line = ring(radius, 0.025, brass, 0.52)
      line.rotation.x = -Math.PI / 2
      line.position.y = 0.01
      this.arena.add(line)
    }
  }

  updateLobby(dt: number) {
    this.hoops.rotation.y += dt * 0.13
    this.hoops.rotation.z += dt * 0.07
    this.motes.rotation.z -= dt * 0.024
    for (let i = 0; i < this.hoops.children.length; i++) {
      this.hoops.children[i].rotation.x += dt * (0.09 + i * 0.03)
    }
  }

  updateArena(dt: number) {
    this.dial.rotation.z -= dt * 0.022
    this.embers.rotation.y += dt * 0.035
    const p = this.embers.geometry.getAttribute('position')
    for (let i = 0; i < p.count; i++) p.setY(i, (p.getY(i) + dt * (0.08 + i % 7 * 0.025)) % 2)
    p.needsUpdate = true
  }
}
