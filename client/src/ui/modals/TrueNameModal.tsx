import { motion, useReducedMotion } from 'motion/react'
import { useState } from 'react'
import type { GameView, GroupView, SeenAbility } from '../../protocol/types'
import { useInteractionStore as ui } from '../../stores/interaction'
import { colorLabel, findMyGroup } from '../common/uiHelpers'
import { zh } from '../common/labels'
import { seenAbilities } from '../common/abilityBook'
import { SeenList } from '../battle/FoeAbilities'
import { Modal, send } from '../common/Controls'

type Guess = { ok?: boolean; name?: string; wrong?: string[] }
type Reveal = {
  trueName: string
  cls?: string
  attrs: Array<{ k: string; n: string; d: string; lv: string; v: number }>
  tactic: Record<'r' | 'g' | 'b', number>
}
function Foe({ o, tn, index, shown }: { index: number; o: GroupView; tn?: Guess; shown: SeenAbility[] }) {
  const reduce = useReducedMotion()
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
    <motion.article
      className="foe-name dossier-foe"
      initial={reduce ? false : { opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: reduce ? 0 : 0.22, delay: reduce ? 0 : Math.min(index, 6) * 0.045 }}
    >
      <div className="row">
        <span className="badge">{o.cls ?? '职阶未知'}</span>
        <b>{zh(o.name)}</b>
        <span className="spacer" />
        <small className="foe-life" data-alive={o.alive}>{o.alive ? '存活' : '已退场'}</small>
      </div>
      {seen ? (
        <>
          <strong className="reveal-title">真名 · {zh(seen.trueName)}</strong>
          <div className="attr-grid">
            {seen.attrs.map((a) => (
              <div key={a.k}><small>{a.n}</small><b>{a.lv}</b><small>{a.d} {a.v}</small></div>
            ))}
          </div>
          <div className="tactic-bar" aria-hidden="true">
            {(['r', 'g', 'b'] as const).map((c) => (
              <span key={c} className={'color-' + c} style={{ flex: seen.tactic[c] }} />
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
            placeholder="猜对方从者的真名"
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
      {!!tn?.wrong?.length && (
        <div className="foe-chips wrong">猜错过{tn.wrong.map((w, i) => <span key={i}>{zh(w)}</span>)}</div>
      )}
      {!!o.art?.length && (
        <div className="foe-chips">人造物范型{o.art.map((t, i) => <span key={i}>{zh(t.replace(/。$/, ''))}</span>)}</div>
      )}
      {!!o.revealed?.length && (
        <div className="foe-chips">已展示{o.revealed.map((c, i) => <span key={i}>{zh(c.name)}</span>)}</div>
      )}
      {!!shown.length && (
        <details className="foe-shown">
          <summary>展示过的能力 · {shown.length}</summary>
          <SeenList list={shown} />
        </details>
      )}
    </motion.article>
  )
}
export function TrueNameModal({ v }: { v: GameView }) {
  const me = findMyGroup(v)!
  const seen = seenAbilities(v)
  return (
    <Modal title="真名看破" side close={() => ui.getState().setTrueNameOpen(false)}>
      <small>猜错可以再猜。猜中后能一直看到对方从者的属性和战术牌分布。</small>
      {v.groups
        .filter((o) => o.id !== me.id)
        .map((o, index) => (
          <Foe index={index} key={o.id} o={o} tn={(me.tn as Record<string, Guess> | undefined)?.[o.id]}
            shown={seen.filter((x) => x.u.split(':')[0] === o.id)} />
        ))}
    </Modal>
  )
}
