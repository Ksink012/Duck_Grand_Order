import * as T from 'three'
import { zh } from '../../ui/common/labels'
import type { StageActorSpec } from '../../protocol/types'
import { brass, emblem, painted, plane, ring } from '../utils/graphics'
import { ActorView } from './ActorView'

function keyCrest() {
  return plane(1.08, 1.08, painted(320, 320, c => {
    c.translate(160, 160)
    const gilt = c.createLinearGradient(0, -130, 0, 130)
    gilt.addColorStop(0, '#b37a35')
    gilt.addColorStop(0.4, '#ffedac')
    gilt.addColorStop(1, '#ca9342')
    c.strokeStyle = gilt
    c.fillStyle = '#18131c'
    c.lineWidth = 4
    c.beginPath()
    c.arc(0, 0, 132, 0, Math.PI * 2)
    c.fill()
    c.stroke()
    for (const sign of [-1, 1]) {
      c.save()
      c.scale(sign, 1)
      c.beginPath()
      c.moveTo(18, 106)
      c.lineTo(98, 26)
      c.lineTo(98, -46)
      c.lineTo(48, 4)
      c.lineTo(48, 42)
      c.lineTo(26, 64)
      c.stroke()
      c.restore()
    }
    c.lineWidth = 12
    c.beginPath()
    c.moveTo(0, -119)
    c.lineTo(63, -56)
    c.lineTo(0, 7)
    c.lineTo(-63, -56)
    c.closePath()
    c.moveTo(0, 7)
    c.lineTo(0, 118)
    c.moveTo(0, 81)
    c.lineTo(28, 81)
    c.lineTo(28, 94)
    c.stroke()
    c.translate(0, -56)
    c.rotate(Math.PI / 4)
    c.fillStyle = '#cd3924'
    c.fillRect(-21, -21, 42, 42)
    c.lineWidth = 5
    c.strokeRect(-21, -21, 42, 42)
  }))
}

function drawName(c: CanvasRenderingContext2D, name: string) {
  const text = name.replace(/(?:\s*[（(][^（）()]*[）)])+\s*$/, '').trim() || name
  c.fillStyle = '#fff0d4'
  c.font = 'bold 32px "Microsoft YaHei", serif'
  if (c.measureText(text).width <= 262) return c.fillText(text, 160, 422)
  const letters = Array.from(text)
  const split = Math.ceil(letters.length / 2)
  c.font = 'bold ' + (split > 9 ? 24 : 27) + 'px "Microsoft YaHei", serif'
  let end = split
  while (end > 1 && c.measureText(letters.slice(0, end).join('')).width > 266) end--
  c.fillText(letters.slice(0, end).join(''), 160, 402)
  const rest = letters.slice(end)
  while (rest.length > 1 && c.measureText(rest.join('')).width > 266) rest.splice(-2, 2, '…')
  c.fillText(rest.join(''), 160, 440)
}

export class PortraitActor extends ActorView {
  private readonly shadow = plane(2.06, 1.24, painted(96, 96, ctx => {
    const shade = ctx.createRadialGradient(48, 48, 0, 48, 48, 48)
    shade.addColorStop(0, '#090409ed')
    shade.addColorStop(0.48, '#09040999')
    shade.addColorStop(1, '#09040900')
    ctx.fillStyle = shade
    ctx.fillRect(0, 0, 96, 96)
  }))
  private readonly halo = ring(0.73, 0.025, brass)
  private turnLit = false
  private breath = 0
  private readonly slab = new T.MeshStandardMaterial({ color: 0x28202a, emissive: 0xd6453a, emissiveIntensity: 0 })
  private readonly shield = ring(0.94, 0.055, 0xffdc87)
  private readonly flare = plane(2.4, 3.2, painted(128, 128, ctx => {
    const glow = ctx.createRadialGradient(64, 64, 0, 64, 64, 64)
    glow.addColorStop(0, '#fff0ad')
    glow.addColorStop(0.4, '#ffb93099')
    glow.addColorStop(1, '#ffbe3900')
    ctx.fillStyle = glow
    ctx.fillRect(0, 0, 128, 128)
  }))
  private readonly layers: T.Material[] = []

  constructor(spec: StageActorSpec) {
    super(spec)
    this.shadow.rotation.x = this.halo.rotation.x = -Math.PI / 2
    this.shadow.position.y = 0.012
    this.halo.position.y = 0.026
    this.halo.material.blending = T.AdditiveBlending
    this.shadow.raycast = this.halo.raycast = () => {}
    this.group.add(this.shadow, this.halo)
    const frame = new T.Mesh(new T.BoxGeometry(1.4, 2.12, 0.115),
      new T.MeshStandardMaterial({ color: brass, metalness: 0.78, roughness: 0.28 }))
    const slab = new T.Mesh(new T.BoxGeometry(1.355, 2.075, 0.12), this.slab)
    frame.position.y = slab.position.y = 1.14
    const master = spec.role === 'usurper'
    const crest = master ? keyCrest() : emblem(spec.cls, 1.08)
    crest.position.set(0, 1.32, 0.075)
    const caption = plane(1.33, 2.05, painted(320, 492, ctx => {
      ctx.strokeStyle = '#ba934c'
      ctx.lineWidth = 2
      ctx.strokeRect(14, 14, 292, 464)
      ctx.beginPath()
      ctx.arc(160, 205, 120, 0, Math.PI * 2)
      ctx.stroke()
      ctx.textAlign = 'center'
      ctx.fillStyle = '#c6a04b'
      ctx.font = '20px serif'
      ctx.fillText('✦   ' + (master ? '御主印记' : (spec.cls ?? spec.role).toUpperCase()) + '   ✦', 160, 58, 258)
      drawName(ctx, zh(spec.name))
      ctx.fillRect(127, 361, 66, 2)
    }))
    caption.position.set(0, 1.14, 0.07)
    this.body.add(frame, slab, caption, crest)
    this.body.rotation.x = -0.17
    this.body.traverse(child => {
      if (child instanceof T.Mesh) {
        child.material.transparent = true
        this.layers.push(child.material)
      }
    })
    // Preserve depth order during the dissolve even when viewed from below.
    frame.renderOrder = 1
    slab.renderOrder = 2
    caption.renderOrder = crest.renderOrder = 3
    this.shield.position.set(0, 1.14, 0.22)
    this.shield.material.blending = T.AdditiveBlending
    this.shield.renderOrder = this.flare.renderOrder = 4
    this.flare.material.blending = T.AdditiveBlending
    this.body.add(this.shield, this.flare)
    this.pose(0)
    this.setDead(spec.dead)
  }

  override setActiveTurn(on: boolean) {
    super.setActiveTurn(on)
    this.turnLit = on
    this.halo.visible = on && this.clip !== 'defeat'
  }

  protected pose(t: number, dt = 0) {
    const pulse = Math.sin(Math.PI * t)
    // Contact is sampled at 3/8 by ActorView and the Director.
    const strike = t - 0.375
    const lunge = this.clip === 'attack' ? Math.exp(-(strike < 0 ? 128 : 22) * strike ** 2)
      - 0.14 * Math.exp(-110 * (t - 0.17) ** 2) : 0
    const hit = this.clip === 'hit' ? Math.exp(-(strike < 0 ? 190 : 27) * strike ** 2) : 0
    const flash = this.clip === 'hit' ? Math.exp(-100 * strike ** 2) : 0
    const fall = this.clip === 'defeat' ? t * t : 0
    const rise = this.clip === 'ultimate' ? pulse : 0
    this.body.position.set(this.facing * (1.04 * lunge - 0.48 * hit),
      0.035 * Math.sin(2 * Math.PI * t) + 0.38 * rise + 0.09 * hit, 0)
    this.body.rotation.z = this.facing * (hit * 0.24 - lunge * 0.2 - fall * 0.95)
    this.shadow.position.x = this.body.position.x
    this.shadow.material.opacity = (1 - 0.58 * rise) * (1 - 0.87 * fall)
    this.halo.visible = this.turnLit && this.clip !== 'defeat'
    this.breath += dt * 3.2
    this.halo.material.opacity = 0.56 + 0.22 * Math.sin(this.breath)
    this.slab.emissiveIntensity = flash * 3.6
    this.shield.visible = this.clip === 'guard'
    this.shield.material.opacity = Math.min(1, t * 12, (1 - t) ** 2 * 2.4)
    this.shield.scale.setScalar(0.56 + 0.85 * Math.sqrt(t))
    this.flare.visible = rise + flash > 0.001
    this.flare.material.color.setHex(flash ? 0xff3418 : 0xffffff)
    this.flare.material.opacity = rise + flash
    this.flare.position.set(0, flash ? 1.14 : t * 2.6, 0.16)
    for (const layer of this.layers) layer.opacity = 1 - 0.87 * fall
  }
}
