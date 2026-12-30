import type { FlowModule, SoloGameOptions } from '../../protocol/types'
import { getEngines } from '../../runtime/engineBridge'

export type Slot = 'martial' | 'spell' | 'item' | 'eye' | 'obsess' | 'nobleLv'
/** 和旧版界面「御主建卡」是同一份草稿，两边填的互通 */
export interface UsurperDraft {
  title: string
  name: string
  arch: string
  attrs: Record<string, number>
  style: string
  choice: { lose?: Slot; any?: Slot }
  /** 键是槽位加序号，如 martial0 */
  abil: Record<string, string>
  artRoll: number[]
  artPick: number[]
}
type SlotOp = ['add', Slot, number] | ['zero', Slot] | ['loseChoice'] | ['anyChoice', number]

const KEY = 'sg.usurper'
export const slotNames: Record<Slot, string> = {
  martial: '武术',
  spell: '魔术',
  item: '礼装',
  eye: '魔眼',
  obsess: '执念',
  nobleLv: '宝具级能力',
}
export const blankUsurper = (): UsurperDraft => ({
  title: '',
  name: '',
  arch: '武术家',
  attrs: { str: 1, end: 1, mag: 1, act: 2 },
  style: 'r',
  choice: {},
  abil: {},
  artRoll: [],
  artPick: [],
})
export function loadUsurper(): UsurperDraft | null {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? 'null')
    return saved && typeof saved === 'object' ? { ...blankUsurper(), ...saved } : null
  } catch {
    return null
  }
}
export function saveUsurper(u: UsurperDraft | null) {
  try {
    if (u) localStorage.setItem(KEY, JSON.stringify(u))
    else localStorage.removeItem(KEY)
  } catch {
    /* 存不了就只在这次打开时有效 */
  }
}

const picked = (u: UsurperDraft, n: number) => u.arch === '人造物' && u.artPick.includes(n)
function ops(u: UsurperDraft): SlotOp[] {
  const { R } = getEngines()
  return [
    ...(R.archSlots[u.arch] ?? []),
    ...(u.arch === '人造物' ? u.artPick.flatMap((n) => R.artSlots[n] ?? []) : []),
  ]
}
export const needs = (u: UsurperDraft) => ({
  lose: ops(u).some(([op]) => op === 'loseChoice'),
  any: ops(u).some(([op]) => op === 'anyChoice'),
})
export function slotsOf(u: UsurperDraft): Record<Slot, number> {
  const slots: Record<Slot, number> = { ...getEngines().R.slotBase }
  const lost = new Set<Slot>()
  for (const op of ops(u)) {
    if (op[0] === 'zero') lost.add(op[1])
    else if (op[0] === 'loseChoice') lost.add(u.choice.lose ?? 'martial')
    else if (op[0] === 'add') slots[op[1]] += op[2]
    else slots[u.choice.any ?? 'martial'] += op[1]
  }
  // 失去的槽位最优先，加多少都是 0
  for (const k of Object.keys(slots) as Slot[]) slots[k] = lost.has(k) ? 0 : Math.max(0, slots[k])
  return slots
}
export const highAttrs = (u: UsurperDraft): boolean =>
  getEngines().R.unlockArch.includes(u.arch) || picked(u, 11)
/** 某项属性最后是几级，不超过范型的上限 */
export const attrLevel = (u: UsurperDraft, k: string, max: number) => Math.min(highAttrs(u) ? 6 : max, u.attrs[k] ?? 0)
/** 换上模组以后的卡 */
export const withModule = (u: UsurperDraft, m?: FlowModule | null): UsurperDraft => (m ? { ...u, abil: { ...u.abil, ...m.edits } } : u)
export const styleOf = (u: UsurperDraft): string =>
  u.arch === '魔眼使' || picked(u, 9) ? 'none' : u.arch === '法师' || picked(u, 4) ? 'rainbow' : u.style

/** 引擎只认 [被动]、[CD2]、<2MP> 这类开头；[武术] 之类的分类会挡住后面的标签，去掉 */
export function engineText(tags: string, body: string) {
  return [tags, body]
    .filter(Boolean)
    .join('\n')
    .split('\n')
    .map((line) =>
      line.replace(/^(?:\s*(?:[[［][^\]］]*[\]］]|[<＜][^>＞]*[>＞]))+/, (head) =>
        head.replace(/[[［](?:武术|法术|魔术|道具|礼装|魔眼|执念|宝具级?|宝具级能力|技能|主动|能力)[\]］]/g, ''),
      ),
    )
    .filter((line) => line.trim())
    .join('\n')
}
export function abilitiesOf(u: UsurperDraft) {
  const slots = slotsOf(u)
  return (Object.keys(slots) as Slot[]).flatMap((slot) =>
    Array.from({ length: slots[slot] }, (_, i) => {
      const text = (u.abil[slot + i] ?? '').trim()
      const m = text.match(/^【([^】]*)】([^\n]*)\n?([\s\S]*)$/)
      const [name, tags, body] = m ? [m[1], m[2], m[3]] : ['', '', text]
      return { key: slot + i, slot, name: name || slotNames[slot] + (i + 1), body: engineText(tags, body), text }
    }),
  )
}
export function toEngine(u: UsurperDraft): NonNullable<SoloGameOptions['usurper']> {
  const { R } = getEngines()
  return {
    name: u.name || u.title || '御主',
    title: u.title,
    arch: u.arch,
    artPick: u.arch === '人造物' ? u.artPick.slice(0, 2) : [],
    style: styleOf(u),
    attrs: Object.fromEntries(
      R.usurperAttrs.attrs.map(({ k, max }: { k: string; max: number }) => [
        k,
        attrLevel(u, k, max),
      ]),
    ),
    abilities: abilitiesOf(u)
      .filter((a) => a.text)
      .map(({ slot, name, body }) => ({ slot, name, body })),
  }
}

/** 引擎会怎么结算这段能力，以及哪些话它读不懂 */
export function readAbility(name: string, body: string) {
  const { AN } = getEngines()
  const fx = AN.analyze(name, body, '')
  return {
    scripted: !!fx.script,
    rules: (fx.segs as Record<string, any>[]).map((s) => {
      const free = s.free ? '自由' : ''
      const parts = (s.parts ?? []) as Record<string, any>[]
      const effects = parts.flatMap((p) =>
        p.fx.map((e: { k: string }) => (p.trigLabel || p.when ? (p.trigLabel || p.when) + '，' : '') + AN.fxText(e)),
      )
      return {
        head: [
          s.card ? '打出的牌' : s.passive ? '被动' : free || '主动',
          s.cost && AN.costText(s.cost),
          s.cd && '冷却 ' + s.cd,
        ]
          .filter(Boolean)
          .join(' · '),
        effects: effects as string[],
        unread: (s.cardFx?.gm ?? parts.flatMap((p) => p.gm)) as string[],
      }
    }),
  }
}
