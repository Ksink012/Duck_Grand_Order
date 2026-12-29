import type { GameView } from '../../protocol/types'
import { useInteractionStore } from '../../stores/interaction'
import { findMyGroup, roleName } from '../common/uiHelpers'
import { Modal, CardText, RoleSwitch } from '../common/Controls'
import { colorClass } from '../common/uiHelpers'
export function PileModal({ v }: { v: GameView }) {
  const { pileView: p, setPileView: set } = useInteractionStore()
  if (!p) return null
  const draw = p.kind === 'deck'
  const cards = (findMyGroup(v)?.units[p.unit][p.kind] ?? []).map((id) => v.cards[id]).filter(Boolean)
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
      {draw && <small>按牌名排序，实际抽取顺序未知。</small>}
      <div className="cards">
        {cards.map((c) => (
          <article key={c.id} className={'paper ' + colorClass(c.color)}>
            <CardText card={c} />
          </article>
        ))}
      </div>
    </Modal>
  )
}
