import { drawCurrent, drawFrame, framePad, themeFor, type MarkKind } from '../../stage/map/mapThemes'

// 小地图缩得厉害，同样的笔触放粗一些才看得清
const bold = 1.35
export const markPad = framePad * bold
const cache = new Map<string, string>()

/** 主地图上同一套地点高亮，画成图片给弹窗里的小地图用。四周比配图多出 markPad */
export function markImage(mapId: string, w: number, h: number, kind: MarkKind | 'current') {
  const key = [mapId, w, h, kind].join('/')
  let url = cache.get(key)
  if (url) return url
  const canvas = document.createElement('canvas')
  canvas.width = Math.round((w + markPad * 2) * 2)
  canvas.height = Math.round((h + markPad * 2) * 2)
  const c = canvas.getContext('2d')!
  c.scale(2 * bold, 2 * bold)
  c.translate(framePad, framePad)
  const base = themeFor(mapId)
  // 织梦的薄荷绿缩小后看着发青，改用同一张图的月白
  const theme = { ...base, move: base.ink === 'moon' ? base.scout : base.move, inset: base.inset && base.inset / bold }
  if (kind === 'current') drawCurrent(c, theme, w / bold, h / bold)
  else drawFrame(c, theme, w / bold, h / bold, kind)
  cache.set(key, url = canvas.toDataURL())
  return url
}
