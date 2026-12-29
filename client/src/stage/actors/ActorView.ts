import * as T from 'three'
import type { ActorClip, StageActorSpec } from '../../protocol/types'
import { brass, disposeTree, painted, plane, ring } from '../utils/graphics'

export type PlayOptions = { durationMs?: number; onImpact?: () => void }

export interface IActorView {
  readonly ref: string
  readonly group: T.Group
  play(clip: ActorClip, opts?: PlayOptions): void
  moveTo(pos: T.Vector3): void
  getAnchor(): T.Vector3
  getRestAnchor(): T.Vector3
  setTargeted(on: boolean): void
  setSelected(on: boolean): void
  setDead(dead: boolean): void
  setActiveTurn(on: boolean): void
  update(dt: number): void
  dispose(): void
}

const durations: Record<ActorClip, number> = {
  idle: 1600, attack: 540, hit: 380, guard: 600, ultimate: 1400, defeat: 880,
}

function targetingMark() {
  const dial = plane(2.05, 2.05, painted(512, 512, c => {
    c.translate(256, 256)
    for (let i = 0; i < 12; i++) {
      c.rotate(Math.PI / 6)
      c.strokeStyle = '#ff4933'
      c.lineWidth = 21
      c.beginPath()
      c.arc(0, 0, 212, 0.04, 0.49)
      c.stroke()
      c.strokeStyle = '#ffdb77'
      c.lineWidth = 7
      c.beginPath()
      c.arc(0, 0, 232, 0.01, 0.51)
      c.stroke()
      c.fillStyle = '#fff0ac'
      c.fillRect(192, -4, i % 3 ? 20 : 58, 8)
    }
  }))
  dial.rotation.x = -Math.PI / 2
  dial.position.y = 0.035
  const corners = plane(1.82, 2.56, painted(364, 512, c => {
    c.translate(182, 256)
    for (const x of [-1, 1]) for (const y of [-1, 1]) {
      c.save()
      c.scale(x, y)
      c.beginPath()
      c.moveTo(109, 232)
      c.lineTo(161, 232)
      c.lineTo(161, 180)
      c.lineWidth = 19
      c.strokeStyle = '#761916'
      c.stroke()
      c.lineWidth = 13
      c.strokeStyle = '#ff4024'
      c.stroke()
      c.lineWidth = 5
      c.strokeStyle = '#ffe092'
      c.stroke()
      c.restore()
    }
  }))
  corners.position.set(0, 1.21, 0)
  corners.rotation.x = -0.3
  corners.material.depthTest = false
  corners.renderOrder = 6
  // Decorative transparent pixels must not steal a click from a neighbouring actor.
  dial.raycast = corners.raycast = () => {}
  return { dial, corners }
}

// A shared clock keeps sheet frames, mixer actions and director callbacks in sync.
export abstract class ActorView implements IActorView {
  readonly group = new T.Group()
  readonly ref: string
  protected readonly body = new T.Group()
  protected readonly facing: number
  protected clip: ActorClip = 'idle'
  protected seconds = durations.idle / 1000
  protected elapsed = 0
  protected disposed = false
  private impact?: () => void
  private playback = 0
  private dead = false
  private targeted = false
  private active = false
  private mark?: ReturnType<typeof targetingMark>
  private readonly base = ring(0.81, 0.045)

  constructor(readonly spec: StageActorSpec) {
    this.ref = spec.ref
    this.group.name = spec.ref
    this.facing = spec.side === 'ally' ? 1 : -1
    this.base.rotation.x = -Math.PI / 2
    this.base.position.y = 0.018
    this.group.add(this.base, this.body)
    this.indicate()
  }

  moveTo(pos: T.Vector3) { this.group.position.copy(pos) }
  getAnchor() { return this.body.localToWorld(new T.Vector3(0, 1.47, 0)) }
  /** 不受受击、出招动作影响的站位，扣血数字用它，才不会飘到旁边的人身上 */
  getRestAnchor() { return this.group.localToWorld(new T.Vector3(0, 1.47, 0)) }
  setTargeted(on: boolean) { this.targeted = on; this.indicate() }
  setSelected(on: boolean) {
    if (on && !this.mark) {
      this.mark = targetingMark()
      this.group.add(this.mark.dial, this.mark.corners)
    }
    if (this.mark) this.mark.dial.visible = this.mark.corners.visible = on && !this.dead
  }
  setActiveTurn(on: boolean) { this.active = on; this.indicate() }

  private indicate() {
    this.base.material.color.setHex(this.targeted ? 0xe54932 : this.active ? 0xffda75 : brass)
    this.base.material.opacity = this.dead ? 0.15 : this.active || this.targeted ? 1 : 0.42
  }

  setDead(dead: boolean) {
    if (dead === this.dead) return
    this.dead = dead
    if (dead) this.setSelected(false)
    this.indicate()
    if (!dead || this.clip !== 'defeat') this.play(dead ? 'defeat' : 'idle')
  }

  play(clip: ActorClip, opts: PlayOptions = {}) {
    if (this.disposed) return
    this.playback++
    this.clip = clip
    this.elapsed = 0
    this.seconds = Math.max(1, opts.durationMs ?? durations[clip]) / 1000
    this.impact = opts.onImpact
    this.startClip()
    this.pose(0, 0)
  }

  transferTo(next: ActorView) {
    next.dead = this.dead
    next.setActiveTurn(this.active)
    next.setTargeted(this.targeted)
    next.setSelected(!!this.mark?.dial.visible)
    next.play(this.clip, { durationMs: this.seconds * 1000, onImpact: this.impact })
    this.impact = undefined
    next.update(this.elapsed)
  }

  protected startClip() {}
  protected abstract pose(t: number, dt: number): void

  update(dt: number) {
    if (this.disposed) return
    if (this.mark?.dial.visible) {
      this.mark.dial.rotation.z += dt * 1.35
      this.mark.corners.position.x = this.body.position.x
    }
    if (this.clip === 'defeat' && this.elapsed === this.seconds) return
    const marker = this.clip === 'ultimate' ? 5 / 8 : 3 / 8
    const untilImpact = this.seconds * marker - this.elapsed
    // Present the exact key pose to the callback even on a dropped frame.
    // The callback may itself replace the clip or remove the actor.
    if (this.impact && dt + 1e-9 >= untilImpact) {
      const callback = this.impact
      const playback = this.playback
      this.impact = undefined
      this.elapsed = this.seconds * marker
      this.pose(marker, untilImpact)
      callback()
      if (this.disposed || playback !== this.playback) return
      dt = Math.max(0, dt - untilImpact)
    }
    const before = this.elapsed
    this.elapsed += dt
    if (this.clip === 'idle') this.elapsed %= this.seconds
    else this.elapsed = Math.min(this.seconds, this.elapsed)
    const t = this.elapsed / this.seconds
    this.pose(t, this.clip === 'idle' ? dt : this.elapsed - before)
    if (t === 1 && this.clip !== 'defeat') this.play(this.dead ? 'defeat' : 'idle')
  }

  dispose() {
    this.disposed = true
    this.impact = undefined
    disposeTree(this.group)
  }
}
