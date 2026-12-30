import * as T from 'three'
import { disposeTree, emblem, painted, plane, ring } from '../utils/graphics'

const size = 0.46
export const spiritTint = 0x7ff2dc
const lit = new T.Color(0xc9fff2), dim = new T.Color(0x1b3a3b)

function halo() {
  const mesh = plane(size * 2.3, size * 2.3, painted(128, 128, c => {
    const glow = c.createRadialGradient(64, 64, 14, 64, 64, 64)
    glow.addColorStop(0, '#8ffbe6d9')
    glow.addColorStop(0.45, '#43cdbd70')
    glow.addColorStop(1, '#1d7f8000')
    c.fillStyle = glow
    c.fillRect(0, 0, 128, 128)
  }))
  mesh.material.blending = T.AdditiveBlending
  return mesh
}

/** 地图开局自带的灵基不知道是谁的，画一颗星 */
function star() {
  return plane(size * 0.8, size * 0.8, painted(96, 96, c => {
    c.translate(48, 48)
    c.fillStyle = '#d9fff6'
    c.beginPath()
    for (let i = 0; i < 8; i++) {
      const r = i % 2 ? 10 : 40, a = i * Math.PI / 4
      c.lineTo(Math.sin(a) * r, -Math.cos(a) * r)
    }
    c.fill()
  }))
}

function orb(cls: string | null) {
  const group = new T.Group()
  const disc = new T.Mesh(new T.CircleGeometry(size / 2, 40), new T.MeshBasicMaterial({ color: 0x0d2529, transparent: true }))
  const rim = ring(size / 2 + 0.012, 0.022, spiritTint)
  const icon = cls ? emblem(cls, size * 0.88) : star()
  disc.position.z = 0.002
  rim.position.z = 0.004
  icon.position.z = 0.006
  group.add(halo(), disc, rim, icon)
  return group
}

/** 一个地点上的灵基：阵亡从者的职阶图标，外面一圈光；自己在吸收时，外圈分格亮起 */
export class SpiritMark {
  readonly group = new T.Group()
  private readonly orbs: T.Group[]
  private cells: T.Mesh<T.RingGeometry, T.MeshBasicMaterial>[] = []
  private progress = 0
  private leaving = -1
  private readonly baseY: number
  private readonly phase: number

  constructor(readonly key: string, owners: (string | null)[], at: T.Vector3) {
    const shown = owners.slice(0, 3)
    this.orbs = shown.map((cls, i) => {
      const item = orb(cls)
      item.position.set((i - (shown.length - 1) / 2) * size * 0.86, 0, (shown.length - i) * 0.01)
      this.group.add(item)
      return item
    })
    if (owners.length > shown.length) {
      const more = plane(0.3, 0.2, painted(96, 64, c => {
        c.font = 'bold 50px sans-serif'
        c.textAlign = 'center'
        c.lineWidth = 9
        c.strokeStyle = '#0d1c20'
        c.fillStyle = '#d9fff6'
        c.strokeText('×' + owners.length, 48, 50)
        c.fillText('×' + owners.length, 48, 50)
      }))
      more.position.set(shown.length * size * 0.43 + 0.1, 0.16, 0.05)
      this.group.add(more)
    }
    this.group.position.copy(at)
    this.baseY = at.y
    this.phase = at.x * 2 + at.y
  }

  /** n = 已经吸了几个行动点，need = 一共要几个；need 为 0 表示自己没在吸 */
  setProgress(n: number, need: number) {
    this.progress = need ? n / need : 0
    if (this.cells.length !== need) {
      this.cells.forEach(disposeTree)
      this.cells = Array.from({ length: need }, (_, i) => {
        const gap = need > 1 ? 0.2 : 0, span = 2 * Math.PI / need
        const cell = new T.Mesh(
          new T.RingGeometry(size * 0.6, size * 0.72, 32, 1, Math.PI / 2 - (i + 1) * span + gap / 2, span - gap),
          new T.MeshBasicMaterial({ color: dim, transparent: true, depthWrite: false }))
        cell.position.copy(this.orbs[0].position).setZ(0.06)
        this.group.add(cell)
        return cell
      })
    }
    this.cells.forEach((cell, i) => { cell.userData.lit = i < n })
  }

  leave() {
    this.leaving = 0
    this.cells.forEach(cell => { cell.userData.lit = true })
  }

  /** 返回 false 表示已经散尽，可以清掉 */
  update(dt: number, time: number) {
    const k = 1 - Math.exp(-5 * dt)
    this.group.position.y = this.baseY + Math.sin(time * 3.1 + this.phase) * 0.02
    this.orbs.forEach((item, i) => {
      // 越吸越小；先吸最前面这一个
      item.scale.setScalar(T.MathUtils.lerp(item.scale.x, i ? 1 : 1 - 0.55 * this.progress, k))
      const glow = item.children[0] as T.Mesh<T.PlaneGeometry, T.MeshBasicMaterial>
      glow.material.opacity = 0.72 + 0.28 * Math.sin(time * 2.4 + this.phase + i)
    })
    for (const cell of this.cells) {
      cell.material.color.lerp(cell.userData.lit ? lit : dim, k)
    }
    if (this.leaving < 0) return true
    this.leaving += dt
    const fade = Math.max(0, 1 - this.leaving / 0.32)
    this.group.scale.setScalar(1 + (1 - fade) * 0.5)
    this.group.traverse(o => { if (o instanceof T.Mesh) (o.material as T.MeshBasicMaterial).opacity = fade })
    return fade > 0
  }

  dispose() { disposeTree(this.group) }
}
