import { zh } from '../common/labels'
import { useState } from 'react'
import { ruleOf } from '../common/abilityBook'
import { RuleText } from '../common/RuleText'
import type { GameView, PendingAttackView, UnitRole } from '../../protocol/types'
import { findMyGroup, targetOf, unitName, colorClass } from '../common/uiHelpers'
import { Cards, Modal, RoleSwitch, send } from '../common/Controls'
import { response, responseHint } from '../battle/responses'
import { CardFace } from '../battle/CardFace'
import { DeathModal } from './DeathModal'

export function ResponseButtons({ r }: { r: ReturnType<typeof response> }) {
  return (
    <div className="response-actions">
      <button
        className={r.noOptions ? undefined : 'primary'}
        disabled={r.cards.length < r.need(r.cards)}
        onClick={() => r.play()}
      >
        打出响应 {r.cards.length}/{r.need(r.cards)}
      </button>
      <button
        className={r.noOptions ? 'primary' : undefined}
        ref={(el) => {
          // Native showModal() chooses the autofocus element when opening a field strike.
          if (el) el.autofocus = r.noOptions
        }}
        onClick={r.take}
      >
        承受伤害
      </button>
      <button
        disabled={!r.counter}
        title="消耗一枚秘钥反制"
        onClick={() => send({ type: 'respond', counter: true })}
      >
        特殊响应
      </button>
      <button disabled={!r.style || r.cards.length < r.extra} onClick={() => r.play(r.cards, true)}>
        战术风格响应{r.extra > 0 ? '（补' + r.extra + '张）' : ''}
      </button>
      {r.noOptions && <small>无可用响应 · 点此承受伤害（Enter）</small>}
    </div>
  )
}
/** 小屏的窗口矮，点开的正文滚到看得见 */
const intoView = (el: HTMLElement | null) => el?.scrollIntoView({ block: 'nearest' })
/** explained：下面已经写了这个能力的正文，名字就不用再点开 */
export function Clash({ v, p, count, explained }: { v: GameView; p: PendingAttackView; count?: number; explained?: boolean }) {
  const bonus = p.bonus ?? p.rawBonus ?? 0
  const name = p.name || p.src || '攻击'
  const rule = explained ? undefined : ruleOf(v, name)
  const [reading, read] = useState(false)
  return (
    <>
    <div className="clash-detail">
      <div className={'mini-card engraved paper ' + colorClass(p.color)}>
        <CardFace name={name} color={p.color} dmg={p.base} />
      </div>
      <div className="clash-copy">
        <small>
          {unitName(v, p.from)} → {unitName(v, targetOf(p))}
        </small>
        <strong>
          {rule ? (
            <button type="button" className="rule-link" aria-expanded={reading} onClick={() => read(!reading)}>{zh(name)}</button>
          ) : zh(name)} · 伤害 {p.base}
          {bonus ? (bonus > 0 ? ' +' : ' ') + bonus : ''}
          {rule && (
            <button type="button" className="clash-read" aria-expanded={reading} onClick={() => read(!reading)}>
              {reading ? '收起效果' : '看效果'}
            </button>
          )}
        </strong>
        <span>{responseHint(p, count)}</span>
        {p.note && <small>{zh(p.note)}</small>}
      </div>
    </div>
    {rule && reading && <p ref={intoView} className="rule-text"><RuleText text={rule.body} /></p>}
    </>
  )
}
export function StrikeModal({ v, p }: { v: GameView; p: PendingAttackView }) {
  const me = findMyGroup(v)!
  const [role, setRole] = useState<UnitRole>(targetOf(p).endsWith(':s') ? 's' : (v.role ?? 'u'))
  const [selected, select] = useState<string[]>([])
  if (p.type === 'death') return <DeathModal v={v} p={p} />
  const r = response(v, p, role, selected)
  const rule = ruleOf(v, p.name || p.src)
  return (
    <Modal title="战斗外攻击" peek>
      <Clash v={v} p={p} count={r.need(r.cards)} explained={!!rule} />
      {rule && <div className="ask-source"><p className="rule-text"><RuleText text={rule.body} /></p></div>}
      {targetOf(p).endsWith(':u') && (
        <RoleSwitch
          role={role}
          onChange={(k) => {
            setRole(k)
            select([])
          }}
        />
      )}
      <Cards v={v} ids={me.units[role].hand ?? []} selected={selected} onChange={select} legal={r.legal} />
      <ResponseButtons r={r} />
    </Modal>
  )
}
