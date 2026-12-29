import type { CardView, GameView, PendingAttackView, UnitRole } from '../../protocol/types'
import { getEngines } from '../../runtime/engineBridge'
import { colorLabel, findMyGroup, targetOf } from '../common/uiHelpers'
import { send } from '../common/Controls'
export const difficulty = (p: PendingAttackView): number => p.difficulty ?? p.needN ?? 1
export function responseHint(p: PendingAttackView, count = difficulty(p)) {
  if (p.responded) return '已响应'
  if (p.unblockable || p.unrespondable || p.canRespond === false) return '不可出牌响应'
  const colors = ['r', 'g', 'b'].filter((color) => getEngines().Gm.respCard(p, { color }).ok)
  const hue =
    p.color === 'black'
      ? '不同颜色的有色'
      : colors.length === 3
        ? p.color === 'none'
          ? '任意颜色'
          : '有色'
        : colors.length
          ? colors.map(colorLabel).join('或') + '色'
          : '符合条件的'
  return `需 ${count} 张${hue}牌响应${p.sameCol && count > 1 ? ' · 须同色' : ''}`
}
function beats(p: PendingAttackView) {
  const table: Record<string, string> = p.rev ? { r: 'g', g: 'b', b: 'r' } : { r: 'b', g: 'r', b: 'g' }
  return [...p.color].map((c) => table[c]).filter(Boolean)
}
export function declaration(p: PendingAttackView, c: CardView) {
  return [...beats(p), 'r', 'g', 'b'].find((d) => getEngines().Gm.respCard(p, c, d).ok)
}
export function response(v: GameView, p: PendingAttackView, role: UnitRole, ids: string[]) {
  const me = findMyGroup(v)!,
    u = me.units[role],
    us = me.units.u
  const available = !p.unblockable && !p.unrespondable && p.canRespond !== false && !p.responded
  function legal(c: CardView) {
    return (
      available &&
      !u.dead &&
      !(role === 'u' && targetOf(p).endsWith(':s')) &&
      !(role === 's' && p.noMate != null && p.noMate === p.idx && targetOf(p).endsWith(':u')) &&
      !c.lock &&
      !c.payOnly &&
      !(c.respMp > (u.mp ?? 0) + (u.extraMp ?? 0)) &&
      !(v.round <= me.noCardsUntil) &&
      c.kind !== 'burden' &&
      (c.kind !== 'loc' || !!c.hued) &&
      !c.frozen &&
      !c.st?.includes('冻结') &&
      !(p.noShield && (c.shield || c.st?.includes('护盾'))) &&
      !(p.noRv && (c.revealed || c.st?.includes('揭示'))) &&
      !!declaration(p, c)
    )
  }
  const cards = ids.filter((id) => u.hand?.includes(id) && v.cards[id] && legal(v.cards[id]))
  function need(selected: string[]): number {
    return p.color === 'black'
      ? difficulty(p)
      : getEngines().Gm.needN(
          difficulty(p),
          selected.map((id) => v.cards[id]),
        )
  }
  const style =
    available &&
    !p.handOnly &&
    !us.dead &&
    !us.styleUsed &&
    beats(p).some((c) => c === us.style || us.style === 'rainbow')
  const counter =
    available && !p.handOnly && !!me.counterKey && (!us.dead || us.ghostKey) && (us.keys ?? 0) > 0
  const noOptions = !style && !counter && !u.hand?.some((id) => v.cards[id] && legal(v.cards[id]))
  return {
    noOptions,
    legal,
    cards,
    need,
    style,
    counter,
    extra: us.styleOne ? difficulty(p) - 1 : 0,
    play: (selected = cards, style = false) =>
      send({
        type: 'respond',
        unit: role,
        cards: selected,
        declared: selected.map((id) => declaration(p, v.cards[id])),
        style,
      }),
    take: () => send({ type: 'respond', take: true }),
  }
}
