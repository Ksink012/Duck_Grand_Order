import { useState } from 'react'
import type { CardView, GameView, UnitRole } from '../../protocol/types'
import { findMyGroup, roleName } from '../common/uiHelpers'
import { Modal, Cards, send } from '../common/Controls'

const legal = (c: CardView) => !c.frozen && !c.st?.includes('冻结')

export function DiscardDownModal({ v, role }: { v: GameView; role: UnitRole }) {
  const [cards, set] = useState<string[]>([])
  const me = findMyGroup(v)!,
    n = me.pendingDiscard![role]
  const hand = me.units[role].hand ?? []
  const legalCards = hand.filter((id) => v.cards[id] && legal(v.cards[id]))
  return (
    <Modal title={roleName(role) + ' · 整理手牌'} peek>
      <Cards v={v} ids={hand} selected={cards} onChange={set} max={n} legal={legal} />
      {legalCards.length >= n && (
        <button onClick={() => set(legalCards.slice(0, n))}>自动选前 {n} 张</button>
      )}
      <button
        className="primary"
        disabled={cards.length !== n}
        onClick={() => send({ type: 'discardDown', unit: role, cards })}
      >
        弃置 {cards.length}/{n} 张
      </button>
    </Modal>
  )
}
