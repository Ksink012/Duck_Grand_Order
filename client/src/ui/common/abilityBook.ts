import type { GameView, SeenAbility } from '../../protocol/types'
import { zh } from './labels'
import { findMyGroup, roles } from './uiHelpers'

export type Rule = { name: string; type?: string; body: string }

/** 别的组在我面前用过、触发过的能力，最近的在前 */
export const seenAbilities = (v: GameView): SeenAbility[] =>
  (findMyGroup(v)?.saw ?? []).slice().sort((a, b) => b.q - a.q)

/** 我现在看得到正文的能力：自己的、别的组展示过的、奖池里的。键是界面上写的名字 */
export function abilityBook(v: GameView) {
  const old = books.get(v)
  if (old) return old
  const book = new Map<string, Rule>()
  const add = (x?: { name?: string; type?: string; body?: string } | null) => {
    if (x?.name && x.body) book.set(zh(x.name), { name: x.name, type: x.type, body: x.body })
  }
  v.prizes?.forEach(add)
  Object.values(v.offers ?? {}).forEach(add)
  seenAbilities(v).reverse().forEach(add)
  for (const g of v.groups) for (const k of roles) g.units?.[k]?.abilities?.forEach(add)
  books.set(v, book)
  return book
}
/** 攻击、连锁上写的名字对应哪项能力；有的带【】和第几段 */
export function ruleOf(v: GameView, label?: string | null) {
  const book = abilityBook(v), name = zh(label)
  return book.get(name) ?? book.get(name.match(/【([^】]+)】/)?.[1] ?? '')
}
const books = new WeakMap<GameView, Map<string, Rule>>()

export const abilityKind = (type?: string) => (type === 'noble' ? '宝具' : type === 'class' ? '职阶技能' : '技能')
