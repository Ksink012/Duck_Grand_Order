import * as T from 'three'
import type { ActorClip, StageActorSpec } from '../../protocol/types'
import { painted, plane, replaceImage } from '../utils/graphics'
import { ActorView } from './ActorView'

// Atlas spans are [row from top, first column, frame count]. The two full
// action strips strike on zero-based frames 3 and 5 respectively.
export const spriteSpans: Record<ActorClip, [number, number, number]> = {
  idle: [0, 0, 4], guard: [0, 4, 4], attack: [1, 0, 8],
  hit: [2, 0, 4], defeat: [2, 4, 4], ultimate: [3, 0, 8],
}

function paintPose(c: CanvasRenderingContext2D, clip: ActorClip, frame: number, count: number) {
  const t = frame / (count - 1)
  const swing = clip === 'attack' ? [-0.2, -0.6, -0.95, 1, 0.86, 0.7, 0.4, 0][frame] : 0
  const cast = clip === 'ultimate' ? Math.sin(t * Math.PI) : 0
  const guard = clip === 'guard' ? Math.sin(t * Math.PI) : 0
  const fall = clip === 'defeat' ? t : 0
  const hit = clip === 'hit' ? Math.sin(t * Math.PI) * (1.4 - t) : 0
  const ink = '#211c28', gold = '#e2b65e', paper = '#fff1cf'
  function shape(fill: string, ...points: number[]) {
    c.beginPath()
    for (let i = 0; i < points.length; i += 2) c.lineTo(points[i], points[i + 1])
    c.closePath()
    c.fillStyle = fill
    c.fill()
    c.strokeStyle = gold
    c.lineWidth = 1.6
    c.stroke()
  }
  c.translate(104 + swing * 12 - hit * 16, 226 - cast * 12)
  c.scale(0.89, 0.94)
  c.rotate(-fall * 0.52)
  c.scale(1, 1 - fall * 0.54)
  c.globalAlpha = 1 - fall * 0.7
  // Greaves, split mantle and articulated cuirass.
  shape(ink, -16,-85, 10,-65, -37,-3, -64,-1, -46,-18)
  shape(paper, 6,-81, 42 + swing * 10,-52, 48,-12, 64,0, 33,0, 21,-38, -8,-52)
  c.translate(0, Math.sin(frame * Math.PI / 2) * 3)
  c.rotate(0.2 * swing - hit * 0.32 + fall * 0.8)
  shape('#803131', -12,-143, -64,-110, -96,-33 + swing * -46, -63,-53, -81,-23, 8,-67)
  shape(ink, -29,-137, 19,-147, 32,-109, 15,-84, 34,-48, -44,-63, -16,-97)
  shape(paper, -24,-137, 20,-140, 13,-108, 2,-94)
  shape(gold, -19,-91, 21,-101, 19,-91, -17,-84)
  shape(ink, -16,-145, -29,-170, -6,-193, 22,-181, 30,-150, 10,-133)
  shape(paper, -19,-176, -7,-195, 26,-177, 27,-168)
  shape(gold, 1,-183, -10,-204, -51,-211, -24,-190)
  shape('#fff', 1,-161, 33,-165, 10,-155)
  c.save()
  c.translate(-24 + guard * 56, -115 - guard * 12)
  shape(ink, -28,-16, 6,-28, 32,-10, 20,23, 0,40, -22,16)
  shape(gold, -10,0, 3,-20, 12,2, 1,26)
  c.restore()
  c.translate(23, -128)
  c.rotate(-cast * 0.56 - swing * 0.38)
  shape(ink, -9,-7, 18,-8, 36,24, 28,35, 4,18)
  c.translate(33, 26)
  c.rotate(0.33 + swing * 1.8 - cast * 0.16)
  if (swing > 0.65 || cast > 0.6) {
    c.strokeStyle = '#ffe9a2bd'
    c.lineWidth = 8
    c.beginPath()
    c.arc(0, 0, 74, -3.8, -1.58)
    c.stroke()
  }
  shape(paper, -6,-11, -4,-75, 0,-89, 6,-72, 5,-11)
  shape(gold, -19,-13, 20,-13, 9,-6, -10,-6)
}

function paintAtlas() {
  const texture = painted(2048, 1024, ctx => {
    for (const clip of Object.keys(spriteSpans) as ActorClip[]) {
      const [row, start, count] = spriteSpans[clip]
      for (let i = 0; i < count; i++) {
        ctx.save()
        ctx.translate((start + i) * 256, row * 256)
        ctx.beginPath()
        ctx.rect(0, 0, 256, 256)
        ctx.clip()
        paintPose(ctx, clip, i, count)
        ctx.restore()
      }
    }
  })
  prepare(texture)
  return texture
}

// Clones share one pixel source and GPU upload while retaining independent UVs.
let source: T.CanvasTexture | undefined
let users = 0
function atlas() {
  source ??= paintAtlas()
  const texture = source.clone()
  users++
  const release = () => {
    texture.removeEventListener('dispose', release)
    if (--users === 0) {
      source?.dispose()
      source = undefined
    }
  }
  texture.addEventListener('dispose', release)
  return texture
}

function prepare(texture: T.Texture) {
  texture.repeat.set(1 / 8, 1 / 4)
  texture.generateMipmaps = false
  texture.minFilter = T.LinearFilter
}

export class SpriteSheetActor extends ActorView {
  private readonly sprite = plane(2.85, 2.85, atlas())

  constructor(spec: StageActorSpec, url?: string) {
    super(spec)
    this.sprite.position.y = 1.12
    this.sprite.scale.x = this.facing
    this.sprite.material.alphaTest = 0.03
    this.body.add(this.sprite)
    if (url) replaceImage(this.sprite.material, url, texture => {
      prepare(texture)
      texture.offset.copy(this.sprite.material.map!.offset)
    })
    this.setDead(spec.dead)
    this.pose(0)
  }

  protected pose(t: number) {
    const [row, start, count] = spriteSpans[this.clip]
    const index = Math.min(count - 1, Math.floor(t * count))
    this.sprite.material.map!.offset.set((start + index) / 8, (3 - row) / 4)
    this.sprite.material.color.setHex(this.clip === 'hit' && index === 1 ? 0xff6955 : 0xffffff)
  }
}
