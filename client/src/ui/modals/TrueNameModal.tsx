import { useState } from 'react'
import type { GameView, GroupView } from '../../protocol/types'
import { useInteractionStore as ui } from '../../stores/interaction'
import { colorLabel, findMyGroup } from '../common/uiHelpers'
import { classes, zh } from '../common/labels'
import { Modal, send } from '../common/Controls'

type Guess = { ok?: boolean; name?: string; wrong?: string[] }
type Reveal = {
  trueName: string
  cls?: string
  attrs: Array<{ k: string; n: string; d: string; lv: string; v: number }>
  tactic: Record<'r' | 'g' | 'b', number>
}
function Foe({ o, tn }: { o: GroupView; tn?: Guess }) {
  const [name, setName] = useState('')
  const [sure, setSure] = useState(false)
  const seen = o.reveal as Reveal | undefined
  async function guess() {
    if (!name.trim()) return
    if (!sure) return setSure(true)
    setSure(false)
    if (await send({ type: 'trueName', target: o.id, name: name.trim() })) setName('')
  }
  return (
    <article className="foe-name">
      <div className="row">
        <b>{zh(o.name)}</b>
        <small>
          {classes[o.cls ?? ''] ?? o.cls ?? '职阶未知'}
          {!o.alive && ' · 已退场'}
        </small>
      </div>
      {seen ? (
        <>
          <strong>{seen.trueName}</strong>
          <div className="attr-grid">
            {seen.attrs.map((a) => (
              <div key={a.k}><small>{a.n}</small><b>{a.lv}</b><small>{a.d} {a.v}</small></div>
            ))}
          </div>
          <small className="tactic">
            战术牌
            {(['r', 'g', 'b'] as const).map((c) => (
              <span key={c} className={'color-' + c}>
                {colorLabel(c)} {seen.tactic[c]}
              </span>
            ))}
          </small>
        </>
      ) : (
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault()
            void guess()
          }}
        >
          <input
            aria-label={o.name + '的真名'}
            placeholder="猜对方幻身的真名"
            maxLength={40}
            value={name}
            onChange={(e) => {
              setName(e.target.value)
              setSure(false)
            }}
          />
          <button className={sure ? 'primary' : ''} disabled={!name.trim()}>
            {sure ? '再点一次，确认看破' : '看破'}
          </button>
        </form>
      )}
      {!!tn?.wrong?.length && !seen && <small>猜错过：{tn.wrong.join('、')}</small>}
      {!!o.art?.length && (
        <small>人造物范型：{o.art.map((t) => t.replace(/。$/, '')).join(' + ')}</small>
      )}
      {!!o.revealed?.length && <small>揭示的牌：{o.revealed.map((c) => zh(c.name)).join('、')}</small>}
    </article>
  )
}
export function TrueNameModal({ v }: { v: GameView }) {
  const me = findMyGroup(v)!
  return (
    <Modal title="真名看破" side close={() => ui.getState().setTrueNameOpen(false)}>
      <small>猜错可以再猜。猜中后能一直看到对方幻身的属性和战术牌分布。</small>
      {v.groups
        .filter((o) => o.id !== me.id)
        .map((o) => (
          <Foe key={o.id} o={o} tn={(me.tn as Record<string, Guess> | undefined)?.[o.id]} />
        ))}
    </Modal>
  )
}
