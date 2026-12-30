/* 每张地图自己的高亮画法：颜色、笔触都取自那张底图，不用统一的 UI 色。
 * move = 能去，scout = 能侦查，pick = 悬停或已选中。 */
export type MarkKind = 'move' | 'scout' | 'pick'
type Ctx = CanvasRenderingContext2D
type Ink = 'gilt' | 'brush' | 'beam' | 'marker' | 'moon' | 'chalk' | 'bulbs' | 'paint'

export interface MapTheme {
  ink: Ink
  move: string
  scout: string
  /** 线和框中间最亮的一道 */
  core: string
  /** 衬在下面的深色，浅底图上靠它把线托出来 */
  under: string
  radius: number
  /** 路线高亮的粗细（底图像素） */
  width: number
  /** 框往配图里收多少，免得压住写在图边上的地名 */
  inset?: number
}

const night: MapTheme = {
  ink: 'gilt', move: '#ff9dbb', scout: '#d8c6f5', core: '#fff0dc', under: '#2a1230', radius: 9, width: 15,
}
const themes: Record<string, MapTheme> = {
  // 星夜大理石：粉白卡片、鎏金纹
  chains: night,
  basic: night,
  // 舆图：金线、朱砂、宣纸白
  jianghu: { ink: 'brush', move: '#ffc52e', scout: '#fff6df', core: '#fff3c4', under: '#3a1d0c', radius: 0, width: 14, inset: 9 },
  // 深空：图里单行道的亮黄和星光白
  ascend: { ink: 'beam', move: '#fff04a', scout: '#eceff4', core: '#fffde0', under: '#14100a', radius: 0, width: 15, inset: 8 },
  // 线索墙：红绳、红色马克笔、白粉笔
  cityboard: { ink: 'marker', move: '#f0201c', scout: '#fffaf0', core: '#ff8a70', under: '#2a0505', radius: 0, width: 13 },
  // 织梦：薄荷绿光带、月白
  dream: { ink: 'moon', move: '#7ff5d4', scout: '#fdfbff', core: '#f1fffa', under: '#06241f', radius: 8, width: 15, inset: 5 },
  // 黑板：黄粉笔、白粉笔
  world: { ink: 'chalk', move: '#ffee58', scout: '#f4f4ee', core: '#fffbd0', under: '#101010', radius: 0, width: 12, inset: 6 },
  // 剧场：灯泡招牌、追光
  theater: { ink: 'bulbs', move: '#ffd84a', scout: '#fff8ea', core: '#fffbe2', under: '#1a0806', radius: 0, width: 13, inset: 10 },
  // 泰拉：厚涂白线配暖金
  terra: { ink: 'paint', move: '#ffd98a', scout: '#ffffff', core: '#fffaf0', under: '#0b1546', radius: 7, width: 17, inset: 7 },
}
export const themeFor = (id: string): MapTheme => themes[id] ?? night

export const framePad = 26

// 固定的伪随机，手绘感的抖动每次画出来都一样
function wobble(seed: number) {
  let n = seed
  return () => {
    n = (n * 16807) % 2147483647
    return n / 2147483647 - 0.5
  }
}

function box(c: Ctx, x: number, y: number, w: number, h: number, r: number) {
  c.beginPath()
  c.roundRect(x, y, w, h, r)
}

function star(c: Ctx, x: number, y: number, r: number) {
  c.beginPath()
  for (let i = 0; i < 8; i++) {
    const a = (i * Math.PI) / 4, d = i % 2 ? r * 0.16 : r
    c.lineTo(x + Math.cos(a) * d, y + Math.sin(a) * d)
  }
  c.fill()
}

/** 手绘的一条边：分段抖动，roughness 是抖动幅度 */
function sketch(c: Ctx, points: number[][], roughness: number, rand: () => number) {
  c.beginPath()
  for (let i = 1; i < points.length; i++) {
    const [x0, y0] = points[i - 1], [x1, y1] = points[i]
    const steps = Math.max(2, Math.round(Math.hypot(x1 - x0, y1 - y0) / 14))
    for (let k = i === 1 ? 0 : 1; k <= steps; k++) {
      const t = k / steps
      c.lineTo(x0 + (x1 - x0) * t + rand() * roughness, y0 + (y1 - y0) * t + rand() * roughness)
    }
  }
  c.stroke()
}

function corners(c: Ctx, x: number, y: number, w: number, h: number, len: number) {
  for (const [cx, cy, sx, sy] of [[x, y, 1, 1], [x + w, y, -1, 1], [x, y + h, 1, -1], [x + w, y + h, -1, -1]]) {
    c.beginPath()
    c.moveTo(cx + sx * len, cy)
    c.lineTo(cx, cy)
    c.lineTo(cx, cy + sy * len)
    c.stroke()
  }
}

/** 在 (0,0,w,h) 的配图外面画一圈标记，四周留 framePad */
export function drawFrame(c: Ctx, theme: MapTheme, w: number, h: number, kind: MarkKind, scoutPick = false) {
  const pick = kind === 'pick'
  const scout = kind === 'scout' || scoutPick
  const color = scout ? theme.scout : theme.move
  const rand = wobble(Math.round(w * 31 + h * 17))
  const inset = theme.inset ?? 0
  c.translate(inset, inset)
  w -= inset * 2
  h -= inset * 2
  c.lineCap = c.lineJoin = 'round'
  c.strokeStyle = c.fillStyle = color
  const glow = (blur: number, tint = color) => { c.shadowColor = tint; c.shadowBlur = blur * 3 }
  // 所有画法共用：选中时配图外先铺一层光
  if (pick && theme.ink !== 'marker') {
    c.save()
    glow(inset ? 10 : 17)
    c.globalAlpha = 0.6
    c.lineWidth = 2.5
    box(c, -2, -2, w + 4, h + 4, theme.radius)
    c.stroke()
    c.stroke()
    c.restore()
  }
  switch (theme.ink) {
    case 'gilt': {
      const gold = c.createLinearGradient(0, 0, w, h)
      gold.addColorStop(0, '#ffe7b8')
      gold.addColorStop(0.45, color)
      gold.addColorStop(1, '#ffdf9e')
      c.strokeStyle = scout ? color : gold
      glow(pick ? 9 : 5)
      c.lineWidth = pick ? 4 : 2.6
      if (scout) c.setLineDash([9, 7])
      box(c, -3, -3, w + 6, h + 6, theme.radius + 3)
      c.stroke()
      c.setLineDash([])
      if (!scout || pick) {
        c.fillStyle = '#fff2d6'
        star(c, w + 2, -2, pick ? 15 : 9)
        star(c, -2, h + 2, pick ? 12 : 7)
        if (pick) star(c, w - 14, h + 7, 6)
      }
      break
    }
    case 'brush': {
      // 双线框加四角回纹；选中时四角换成朱砂
      c.shadowColor = '#1d0f06'
      c.shadowBlur = 9
      c.lineWidth = pick ? 4.4 : 3
      if (scout) c.setLineDash([11, 6, 3, 6])
      sketch(c, [[-4, -4], [w + 4, -4], [w + 4, h + 4], [-4, h + 4], [-4, -4]], 1.3, rand)
      c.setLineDash([])
      if (!scout || pick) {
        c.strokeStyle = pick ? '#d63a22' : color
        c.lineCap = 'butt'
        c.lineJoin = 'miter'
        c.lineWidth = pick ? 3.6 : 2.2
        for (const [x, y, sx, sy] of [[-10, -10, 1, 1], [w + 10, -10, -1, 1], [-10, h + 10, 1, -1], [w + 10, h + 10, -1, -1]]) {
          c.beginPath()
          c.moveTo(x + sx * 27, y)
          c.lineTo(x, y)
          c.lineTo(x, y + sy * 27)
          c.moveTo(x + sx * 14, y)
          c.lineTo(x + sx * 14, y + sy * 14)
          c.lineTo(x, y + sy * 14)
          c.stroke()
        }
      }
      break
    }
    case 'beam': {
      glow(pick ? 10 : 6)
      if (!scout) {
        c.lineWidth = pick ? 3.4 : 2
        c.strokeRect(-3, -3, w + 6, h + 6)
      }
      c.lineWidth = pick ? 4.4 : 3
      corners(c, -8, -8, w + 16, h + 16, scout ? 22 : 15)
      break
    }
    case 'marker': {
      // 马克笔随手圈两圈，侦查用粉笔虚线
      c.shadowColor = theme.under
      c.shadowBlur = 8
      const loop = (grow: number, turn: number) => {
        c.beginPath()
        for (let i = 0; i <= 44; i++) {
          const a = turn + (i / 40) * Math.PI * 2
          const p = 3.4
          const ex = Math.sign(Math.cos(a)) * Math.abs(Math.cos(a)) ** (2 / p)
          const ey = Math.sign(Math.sin(a)) * Math.abs(Math.sin(a)) ** (2 / p)
          c.lineTo(w / 2 + ex * (w / 2 + grow) + rand() * 2.4, h / 2 + ey * (h / 2 + grow) + rand() * 2.4)
        }
        c.stroke()
      }
      if (scout) c.setLineDash([15, 10])
      c.lineWidth = pick ? 6.5 : 4
      loop(7, -2.3)
      if (pick) {
        c.lineWidth = 4
        loop(13, -1.2)
      }
      break
    }
    case 'moon': {
      glow(pick ? 12 : 7)
      c.lineWidth = pick ? 4.4 : 3
      if (scout) c.setLineDash([1, 9])
      if (scout) c.lineWidth += 1.4
      box(c, -4, -4, w + 8, h + 8, theme.radius + 4)
      c.stroke()
      c.setLineDash([])
      c.fillStyle = theme.core
      star(c, -4, -4, pick ? 14 : 8)
      star(c, w + 4, h + 4, pick ? 14 : 8)
      if (pick) {
        star(c, w + 9, -9, 7)
        star(c, -10, h + 9, 7)
      }
      break
    }
    case 'chalk': {
      const loop = [[-5, -5], [w + 5, -5], [w + 5, h + 5], [-5, h + 5], [-5, -7]]
      if (scout) c.setLineDash([13, 9])
      c.lineWidth = pick ? 5 : 3.4
      sketch(c, loop, 2, rand)
      c.lineWidth = pick ? 3 : 1.6
      c.globalAlpha = 0.75
      sketch(c, loop.map(([x, y]) => [x + 1.5, y + 2]), 3.4, rand)
      c.globalAlpha = 1
      c.setLineDash([])
      c.shadowBlur = 0
      // 粉笔的颗粒：擦掉一些小点
      c.globalCompositeOperation = 'destination-out'
      for (let i = 0; i < 520; i++) {
        const t = rand() + 0.5, side = i % 4
        const x = side < 2 ? t * w : side === 2 ? -5 : w + 5
        const y = side < 2 ? (side ? h + 5 : -5) : t * h
        c.fillRect(x + rand() * 9, y + rand() * 9, 1.2, 1)
      }
      c.globalCompositeOperation = 'source-over'
      break
    }
    case 'bulbs': {
      if (scout) {
        glow(pick ? 10 : 6)
        c.lineWidth = pick ? 4.4 : 3
        corners(c, -7, -7, w + 14, h + 14, 19)
        break
      }
      c.strokeStyle = '#7c1f16'
      c.lineWidth = 8.5
      c.strokeRect(-6, -6, w + 12, h + 12)
      const across = Math.round(w / 11), down = Math.round(h / 11)
      const bulb = (x: number, y: number, i: number) => {
        const lit = pick || i % 2 === 0
        c.fillStyle = lit ? theme.core : '#e0a53a'
        glow(lit ? (pick ? 6 : 4) : 0)
        c.beginPath()
        c.arc(x, y, pick ? 2.9 : 2.3, 0, Math.PI * 2)
        c.fill()
        if (lit) c.fill()
      }
      for (let i = 0; i <= across; i++) {
        bulb(-6 + ((w + 12) * i) / across, -6, i)
        bulb(-6 + ((w + 12) * i) / across, h + 6, i + 1)
      }
      for (let i = 1; i < down; i++) {
        bulb(-6, -6 + ((h + 12) * i) / down, i)
        bulb(w + 6, -6 + ((h + 12) * i) / down, i + 1)
      }
      break
    }
    case 'paint': {
      c.save()
      c.shadowColor = theme.under
      c.shadowBlur = 12
      c.lineWidth = pick ? 7.5 : 5
      if (scout) c.setLineDash([16, 11])
      box(c, -4, -4, w + 8, h + 8, theme.radius + 2)
      c.stroke()
      c.restore()
      if (!scout) {
        c.strokeStyle = theme.core
        c.lineWidth = 1.8
        box(c, -5, -5, w + 10, h + 10, theme.radius + 3)
        c.stroke()
      }
      break
    }
  }
}

/** 自己所在的地点：一圈素净的描边，和「能去」的花框分开 */
export function drawCurrent(c: Ctx, theme: MapTheme, w: number, h: number) {
  c.shadowColor = theme.under
  c.shadowBlur = 12
  c.strokeStyle = theme.core
  c.lineWidth = 2.4
  const out = theme.inset ? 0 : 4
  box(c, -out, -out, w + out * 2, h + out * 2, theme.radius && theme.radius + out)
  c.stroke()
}

export const bannerSize = { w: 40, h: 52 }
/** 据点旗：自己的是浅底「据」，侦查到的别组据点是深底「敌」，颜色仍取自这张图 */
export function drawBanner(c: Ctx, theme: MapTheme, own: boolean) {
  const { w, h } = bannerSize
  const ink = own ? theme.under : '#ff6a50'
  c.lineJoin = 'round'
  c.shadowColor = '#000000b0'
  c.shadowBlur = 9
  c.shadowOffsetY = 3
  c.beginPath()
  c.moveTo(6, 7)
  c.lineTo(w - 6, 7)
  c.lineTo(w - 6, h - 5)
  c.lineTo(w / 2, h - 13)
  c.lineTo(6, h - 5)
  c.closePath()
  c.fillStyle = own ? theme.core : theme.under
  c.fill()
  c.shadowColor = 'transparent'
  c.strokeStyle = own ? theme.move : ink
  c.lineWidth = 2.4
  c.stroke()
  c.fillStyle = own ? theme.under : theme.core
  c.fillRect(2, 4, w - 4, 4.5)
  c.fillStyle = ink
  c.font = '900 20px "Microsoft YaHei", serif'
  c.textAlign = 'center'
  c.fillText(own ? '据' : '敌', w / 2, 30)
}

export const lineTile = { w: 512, h: 64 }

/** 沿路平铺的一段笔触，横向首尾相接 */
export function drawLine(c: Ctx, theme: MapTheme, scout: boolean) {
  const { w, h } = lineTile, mid = h / 2
  const color = scout ? theme.scout : theme.move
  const rand = wobble(scout ? 97 : 41)
  const band = (thick: number, style: string, alpha = 1) => {
    c.globalAlpha = alpha
    c.fillStyle = style
    c.fillRect(0, mid - thick / 2, w, thick)
    c.globalAlpha = 1
  }
  const soft = (reach: number, strength: number, tint = color) => {
    for (let r = reach; r > 0; r -= 2) band(r * 2, tint, (strength * 2) / reach)
  }
  switch (theme.ink) {
    case 'marker':
      // 两股拧在一起的红绳
      band(30, theme.under, 0.45)
      band(20, color)
      c.lineWidth = 4
      for (let x = -32; x < w + 32; x += 16) {
        c.strokeStyle = theme.core
        c.beginPath()
        c.moveTo(x, mid + 9)
        c.quadraticCurveTo(x + 10, mid + 2, x + 13, mid - 9)
        c.stroke()
      }
      break
    case 'brush':
      band(30, theme.under, 0.5)
      band(19, color)
      band(6, theme.core, 0.8)
      // 飞白
      c.globalCompositeOperation = 'destination-out'
      for (let i = 0; i < 110; i++) {
        const y = mid + (rand() < 0 ? -1 : 1) * (7 + (rand() + 0.5) * 9)
        c.fillRect((rand() + 0.5) * w, y, 14 + (rand() + 0.5) * 34, 1.6)
      }
      c.globalCompositeOperation = 'source-over'
      break
    case 'chalk':
      soft(20, 0.16)
      band(20, color)
      c.globalCompositeOperation = 'destination-out'
      for (let i = 0; i < 1500; i++) c.fillRect((rand() + 0.5) * w, mid + rand() * 24, 3, 2)
      c.globalCompositeOperation = 'source-over'
      break
    case 'paint':
      band(38, theme.under, 0.4)
      band(26, color)
      band(9, theme.core)
      break
    default:
      soft(30, 0.62)
      band(15, color)
      band(7, theme.core)
  }
}

/** 沿路流动的光点，表示走的方向 */
export function drawFlow(c: Ctx, theme: MapTheme) {
  const { w, h } = lineTile, mid = h / 2
  const tail = c.createLinearGradient(0, 0, w, 0)
  tail.addColorStop(0, '#ffffff00')
  tail.addColorStop(0.3, '#ffffff00')
  tail.addColorStop(0.72, '#ffffffd0')
  tail.addColorStop(0.76, '#ffffff00')
  c.fillStyle = tail
  c.fillRect(0, mid - 5, w, 10)
  c.shadowColor = theme.ink === 'marker' ? '#ffffff' : theme.move
  c.shadowBlur = 22
  c.fillStyle = '#ffffff'
  c.beginPath()
  c.moveTo(w * 0.79, mid)
  c.lineTo(w * 0.72, mid - 15)
  c.lineTo(w * 0.738, mid)
  c.lineTo(w * 0.72, mid + 15)
  c.fill()
  c.fill()
}
