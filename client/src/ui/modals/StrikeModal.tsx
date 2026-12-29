import { zh } from '../common/labels'
import { useState } from 'react'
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
export function Clash({ v, p, count }: { v: GameView; p: PendingAttackView; count?: number }) {
  const bonus = p.bonus ?? p.rawBonus ?? 0
  const name = p.name || p.src || '攻击'
  return (
    <div className="clash-detail">
      <div className={'mini-card engraved paper ' + colorClass(p.color)}>
        <CardFace name={name} color={p.color} dmg={p.base} />
      </div>
      <div className="clash-copy">
        <small>
          {unitName(v, p.from)} → {unitName(v, targetOf(p))}
        </small>
        <strong>
          {zh(name)} · 伤害 {p.base}
          {bonus ? (bonus > 0 ? ' +' : ' ') + bonus : ''}
        </strong>
        <span>{responseHint(p, count)}</span>
        {p.note && <small>{zh(p.note)}</small>}
      </div>
    </div>
  )
}
export function StrikeModal({ v, p }: { v: GameView; p: PendingAttackView }) {
  const me = findMyGroup(v)!
  const [role, setRole] = useState<UnitRole>(targetOf(p).endsWith(':s') ? 's' : (v.role ?? 'u'))
  const [selected, select] = useState<string[]>([])
  if (p.type === 'death') return <DeathModal v={v} p={p} />
  const r = response(v, p, role, selected)
  return (
    <Modal title="战斗外攻击" peek>
      <Clash v={v} p={p} count={r.need(r.cards)} />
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
