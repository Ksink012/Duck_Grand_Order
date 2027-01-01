import { useEffect, useState } from 'react'
import type { RoomView } from '../../protocol/types'
import { getEngines } from '../../runtime/engineBridge'
import { getActiveSession } from '../../runtime/sessionController'
import { run } from '../common/Controls'

export type DraftCardData = {
  id: string
  name: string
  type: string
  body: string
  character: string
  source?: string
  hr?: boolean
  kind?: string[]
}
export type ClassDef = { id: string; zh?: string; abilities?: { name: string; text: string }[] }

export const roomAct = (action: Record<string, unknown>) => run(() => getActiveSession().roomAct!(action))
export const classDef = (id?: string): ClassDef | undefined =>
  (getEngines().R.classes as ClassDef[]).find((c) => c.id === id)

const digits = '零一二三四五六七八九十'
/** 第几抓用中文数字：11 → 十一，20 → 二十 */
export function cn(n = 0): string {
  if (n <= 10) return digits[n] ?? String(n)
  if (n < 20) return '十' + digits[n - 10]
  return digits[Math.floor(n / 10)] + '十' + (n % 10 ? digits[n % 10] : '')
}

/** 选到一半的内容留在这个标签页里，刷新或断线重连后还在 */
export function useRemembered<T>(key: string, initial: T) {
  const id = 'dgoDraft:' + key
  const [value, set] = useState<T>(() => {
    try {
      const saved = sessionStorage.getItem(id)
      return saved ? (JSON.parse(saved) as T) : initial
    } catch {
      return initial
    }
  })
  useEffect(() => {
    try {
      sessionStorage.setItem(id, JSON.stringify(value))
    } catch {
      /* 存不了就只在这次打开时有效 */
    }
  }, [id, value])
  return [value, set] as const
}

// 层数效果：认出卡上叠层的效果名，帮抓牌的人看清自己已经攒了哪些
const notStacks = new Set(['临时', '白', '黑', '红色', '蓝色', '绿色', '无色', '万色', '自由', '被动'])
const stackPatterns = [
  /层\[([^\][]{1,8})\]/g,
  /\[([^\][]{1,8})\](?:的)?层数/g,
  /层【([^】]{1,8})】/g,
  /\d+层([\u4e00-\u9fa5]{1,4})>/g,
]
const stackCache = new Map<string, string[]>()
export function stackTags(card?: DraftCardData): string[] {
  if (!card) return []
  const key = card.id + ':' + card.body?.length
  const known = stackCache.get(key)
  if (known) return known
  const found = new Set<string>()
  for (const pattern of stackPatterns)
    for (const m of (card.body ?? '').matchAll(pattern)) if (!notStacks.has(m[1])) found.add(m[1])
  const tags = [...found]
  stackCache.set(key, tags)
  return tags
}
export function stacksOf(d: RoomView, ids: string[]) {
  const by = new Map<string, string[]>()
  for (const id of ids)
    for (const tag of stackTags(d.cards?.[id])) by.set(tag, [...(by.get(tag) ?? []), id])
  return by
}
/** 从卡面里找这个层数效果自己的规则说明 */
export function stackRule(d: RoomView, name: string, ids: string[]) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const rule = new RegExp('[\\[【]' + escaped + '[\\]】][：:][^\\n]+')
  for (const id of ids) {
    const m = (d.cards?.[id]?.body ?? '').match(rule)
    if (m) return m[0]
  }
  return ''
}

/** 一张牌的一种抓法。trim 是去掉第几项（null = 原样抓），rows 是那一项在正文里占的行 */
export type PickWay = { trim: number | null; rare: boolean; ok: boolean; rows?: number[] }
type PackRead = { legal: boolean; reason: string; rare: boolean; masked: boolean; ways: PickWay[] }

/** 当前这一抓，某个座位看到的包：能不能拿、为什么不能拿、是否按高稀有算、有没有被隐藏、有几种抓法 */
export function readPack(d: RoomView, seat: number, ids: string[]) {
  const { E } = getEngines()
  const usable = d.seats?.[seat] && d.packs && d.phase === 'drafting'
  const zone = usable ? E.fxZone(d, seat) : null
  const blocked = zone && E.mustRare(d, seat, zone) ? '这一抓必须拿 ★' : '这一抓不能拿 ★'
  return new Map(
    ids.map((id): [string, PackRead] => {
      const masked = zone ? !!E.fxMasked(d, seat, id, zone) : false
      const all: PickWay[] = zone ? E.pickWays(d, seat, id, zone) : [{ trim: null, rare: !!d.cards?.[id]?.hr, ok: true }]
      const ways = masked ? all.slice(0, 1) : all // 看不到正文就没法选去掉哪一项
      const legal = ways.some((w) => w.ok)
      return [id, { legal, reason: legal ? '' : (zone?.locked?.[id] ?? blocked), rare: all[0].rare, masked, ways }]
    }),
  )
}

export function openPoolOf(d: RoomView): string[] {
  const ids: string[] = d.openPool?.cardIds ?? d.witch?.publicCardIds ?? []
  return ids.filter((id) => d.cards?.[id])
}
