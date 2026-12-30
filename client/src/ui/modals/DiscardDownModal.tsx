import { useState } from 'react'
import type { CardView, GameView, UnitRole } from '../../protocol/types'
import { findMyGroup, roleName } from '../common/uiHelpers'
import { Modal, Cards, send } from '../common/Controls'

const legal = (c: CardView) => !c.frozen && !c.st?.includes('冻结')

export function DiscardDownModal({ v, role }: { v: GameView; role: UnitRole }) {
  const [cards, set] = useState<string[]>([])
  const me = findMyGroup(v)!,
    n = me.pendingDiscard![role]
  const drop = me.drop?.[role]
  const hand = me.units[role].hand ?? []
  const can = (c: CardView) => (drop ? drop.w[c.id] !== undefined : legal(c))
  const legalCards = hand.filter((id) => v.cards[id] && can(v.cards[id]))
  const pick = drop?.pick ?? legalCards.slice(0, n)
  // 一张占几格的牌，弃到不超过就够了，不用凑满 n 张
  const enough = cards.length === n || (!!drop && !!cards.length && cards.length >= drop.must
    && cards.reduce((sum, id) => sum + (drop.w[id] ?? 0), 0) >= drop.over)
  const idle = hand.some((id) => v.cards[id] && legal(v.cards[id]) && !can(v.cards[id]))
  return (
    <Modal title={roleName(role) + ' · 整理手牌'} peek>
      {idle && <p>变灰的牌不占手牌上限，或者不能弃置。</p>}
      <Cards v={v} ids={hand} selected={cards} onChange={set} max={n} legal={can} />
      <div className="row ask-footer">
        {!!pick.length && <button onClick={() => set(pick)}>自动选 {pick.length} 张</button>}
        <button
          className="primary"
          disabled={!enough}
          onClick={() => send({ type: 'discardDown', unit: role, cards })}
        >
          弃置 {enough ? cards.length : cards.length + '/' + n} 张
        </button>
      </div>
    </Modal>
  )
}
