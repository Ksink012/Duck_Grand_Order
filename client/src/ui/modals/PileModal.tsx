import { AnimatePresence } from 'motion/react'
import { useState } from 'react'
import type { CardView, GameView } from '../../protocol/types'
import { useInteractionStore } from '../../stores/interaction'
import { colorClass, findMyGroup, roleName } from '../common/uiHelpers'
import { Modal, InspectCard, RoleSwitch } from '../common/Controls'
import { zh } from '../common/labels'

const filters = [
  ['all', '全部'], ['r', '红'], ['g', '绿'], ['b', '蓝'], ['none', '无色'], ['special', '特殊'],
] as const
type Filter = (typeof filters)[number][0]

function category({ color }: CardView) {
  if (!color || color === 'none') return 'none'
  if (color === 'r' || color === 'g' || color === 'b') return color
  return 'special'
}

function PileCards({ cards }: { cards: CardView[] }) {
  const [filter, setFilter] = useState<Filter>('all')
  const [query, setQuery] = useState('')
  const counts = { all: cards.length, r: 0, g: 0, b: 0, none: 0, special: 0 }
  for (const card of cards) counts[category(card)]++
  const term = query.trim().toLowerCase()
  const visible = cards.filter((card) => {
    if (filter !== 'all' && category(card) !== filter) return false
    if (!term) return true
    const text = [card.name, card.text, card.body, card.desc].join('\n')
    return text.toLowerCase().includes(term) || zh(text).toLowerCase().includes(term)
  })
  return (
    <>
      <div className="pile-filters row" role="group" aria-label="筛选卡牌">
        {filters.map(([key, label]) => (
          <button
            key={key}
            className={key === 'all' ? undefined : colorClass(key === 'special' ? 'rainbow' : key)}
            aria-pressed={filter === key}
            onClick={() => setFilter(key)}
          >
            {label} {counts[key]}
          </button>
        ))}
        <input
          type="search"
          aria-label="搜索牌名或正文"
          placeholder="搜索牌名或正文"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      {!visible.length && (
        <div className="row">
          <p role="status">没有符合条件的牌。</p>
          <button onClick={() => { setFilter('all'); setQuery('') }}>清除筛选</button>
        </div>
      )}
      <div className="inspect-grid">
        <AnimatePresence>
          {visible.map((card, index) => <InspectCard key={card.id} card={card} index={index} />)}
        </AnimatePresence>
      </div>
    </>
  )
}

export function PileModal({ v }: { v: GameView }) {
  const { pileView: p, setPileView: set } = useInteractionStore()
  if (!p) return null
  const draw = p.kind === 'deck'
  const unit = findMyGroup(v)?.units[p.unit]
  const cards = (unit?.[p.kind] ?? []).map((id) => v.cards[id]).filter(Boolean).map((card) => {
    if (card.body || !card.abilityId) return card
    return { ...card, body: unit?.abilities?.find((ab) => ab.id === card.abilityId)?.body }
  })
  if (draw) cards.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
  return (
    <Modal
      title={roleName(p.unit) + ' · ' + (draw ? '牌堆' : '弃牌堆') + '（' + cards.length + '）'}
      close={() => set(null)}
    >
      <div className="row">
        <RoleSwitch role={p.unit} onChange={(unit) => set({ ...p, unit })} />
        <button onClick={() => set({ ...p, kind: draw ? 'discard' : 'deck' })}>
          查看{draw ? '弃牌堆' : '牌堆'}
        </button>
      </div>
      {cards.length ? (
        <>
          {draw && <small>按牌名排序，实际抽取顺序未知。</small>}
          <PileCards key={p.unit + p.kind} cards={cards} />
        </>
      ) : (
        <p role="status">{draw ? '牌堆为空。点击「查看弃牌堆」检查已用的牌。' : '弃牌堆为空。点击「查看牌堆」查看剩余的牌。'}</p>
      )}
    </Modal>
  )
}
