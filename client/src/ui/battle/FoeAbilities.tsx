import '../../styles/foe-abilities.css'
import { Fragment, useLayoutEffect, useRef, useState } from 'react'
import { motion, useReducedMotion } from 'motion/react'
import type { BattleView, GameView, SeenAbility } from '../../protocol/types'
import { useInteractionStore as ui } from '../../stores/interaction'
import { abilityKind, seenAbilities } from '../common/abilityBook'
import { RuleText } from '../common/RuleText'
import { Modal } from '../common/Controls'
import { findMyBattle, roleName, roles, unitName } from '../common/uiHelpers'
import { zh } from '../common/labels'

const groupOf = (x: SeenAbility) => x.u.split(':')[0]
const verb = { use: '使用', on: '触发', pub: '公屏展示' }

function Kind({ type }: { type?: string }) {
  return <span className={type === 'noble' ? 'kind-tag noble' : 'kind-tag'}>{abilityKind(type)}</span>
}

/** 展示过的能力，一项一块：名字、第几回合用的、完整正文 */
export function SeenList({ list }: { list: SeenAbility[] }) {
  return (
    <ul className="seen-list">
      {list.map((x) => (
        <li key={x.u + x.id}>
          <header>
            <b>{zh(x.name)}</b>
            <Kind type={x.type} />
            <span>第 {x.r} 回合{verb[x.how]}</span>
          </header>
          <p className="rule-text"><RuleText text={x.body} /></p>
        </li>
      ))}
    </ul>
  )
}

/** 正文先显示两三行，长的点「全文」展开 */
function Clamped({ text }: { text: string }) {
  const box = useRef<HTMLParagraphElement>(null)
  const [full, setFull] = useState(false)
  const [long, setLong] = useState(false)
  useLayoutEffect(() => {
    const el = box.current
    if (!el || full) return
    const measure = () => setLong(el.scrollHeight > el.clientHeight + 2)
    measure()
    const watch = new ResizeObserver(measure)
    watch.observe(el)
    return () => watch.disconnect()
  }, [text, full])
  return (
    <div className="clamped" data-full={full}>
      <p ref={box} className="rule-text"><RuleText text={text} /></p>
      {(long || full) && (
        <button type="button" className="rule-link" aria-expanded={full} onClick={() => setFull(!full)}>
          {full ? '收起全文' : '全文'}
        </button>
      )}
    </div>
  )
}

/** 对手刚用的能力，直接写在对手名字下面；收起后还留一个按钮，随时能查全部 */
export function FoeCast({ v, b }: { v: GameView; b: BattleView }) {
  const reduced = useReducedMotion()
  const theirs = seenAbilities(v).filter((x) => groupOf(x) !== v.me && b.groups.includes(groupOf(x)))
  const here = theirs.filter((x) => x.k.split('/')[1] === b.id)
  const turn = here.filter((x) => x.k === here[0].k)
  const main = turn.find((x) => x.how === 'use') ?? turn[0]
  // 收起以后，对手再用新的能力才重新弹开；只是触发被动的不弹
  const fresh = (here.find((x) => x.how === 'use') ?? here.at(-1))?.q ?? 0
  const [closed, close] = useState(0)
  const [picked, pick] = useState<{ on: number; id: string }>()
  const shown = (picked?.on === main?.q && turn.find((x) => x.u + x.id === picked?.id)) || main
  const all = (
    <button type="button" className="foe-cast-all" onClick={() => ui.getState().setFoeAbilityOpen(true)}>
      对手能力{!!theirs.length && <b>{theirs.length}</b>}
    </button>
  )
  if (!shown || closed >= fresh) return <div className="foe-cast-closed">{all}</div>
  return (
    <motion.section
      key={main.q} className="foe-cast" aria-label="对手刚用的能力" aria-live="polite"
      initial={reduced ? false : { opacity: 0, y: -14 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: reduced ? 0 : 0.24, ease: 'easeOut' }}
    >
      <header>
        <span className="foe-cast-who">{unitName(v, shown.u)} {verb[shown.how]}</span>
        <strong>{zh(shown.name)}</strong>
        <Kind type={shown.type} />
        {turn.filter((x) => x !== shown).map((x) => (
          <button type="button" key={x.u + x.id} className="foe-cast-pick"
            onClick={() => pick({ on: main.q, id: x.u + x.id })}>
            {zh(x.name)}
          </button>
        ))}
        <span className="spacer" />
        {all}
        <button type="button" className="foe-cast-close" onClick={() => close(fresh)}>收起</button>
      </header>
      <Clamped key={shown.u + shown.id} text={shown.body} />
    </motion.section>
  )
}

/** 每一组展示过的全部能力，正在交战的排前面 */
export function FoeAbilityDrawer({ v }: { v: GameView }) {
  const list = seenAbilities(v)
  const fighting = findMyBattle(v)?.groups ?? []
  const groups = v.groups
    .filter((o) => o.id !== v.me && list.some((x) => groupOf(x) === o.id))
    .sort((x, y) => Number(fighting.includes(y.id)) - Number(fighting.includes(x.id)))
  const unknown = list.filter((x) => !x.u)
  return (
    <Modal title="对手能力" side close={() => ui.getState().setFoeAbilityOpen(false)}>
      {!list.length && <p>对手在你面前用过、触发过的能力会记在这里，现在还没有。</p>}
      {groups.map((o) => (
        <section key={o.id} className="seen-group">
          <h3>{zh(o.name)}{o.cls && !o.name.includes(o.cls) && <span>{o.cls}</span>}</h3>
          {roles.map((k) => {
            const own = list.filter((x) => x.u === o.id + ':' + k)
            return !!own.length && (
              <Fragment key={k}>
                <h4>{roleName(k)}</h4>
                <SeenList list={own} />
              </Fragment>
            )
          })}
        </section>
      ))}
      {!!unknown.length && (
        <section className="seen-group">
          <h3>公屏展示过，不知道是谁的</h3>
          <SeenList list={unknown} />
        </section>
      )}
    </Modal>
  )
}
