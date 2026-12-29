import { motion, useReducedMotion } from 'motion/react'
import type { GroupView } from '../../protocol/types'
import { useAuthoritativeStore } from '../../stores/authoritative'
import { useInteractionStore as ui } from '../../stores/interaction'
import { usePresentationStore as presentation } from '../../stores/presentation'
import { classIconUrl, getDisplayHp, roleName, roles, statusText, targetOf } from '../common/uiHelpers'
import { zh } from '../common/labels'

/** 地图底栏里两名角色的血量、魔力和手牌数，点开看手牌和全部状态 */
export function UnitStrip({ g }: { g: GroupView }) {
  const reduced = useReducedMotion()
  const { unitHpOverride, unitMpOverride, displayView } = presentation()
  const game = useAuthoritativeStore((s) => s.gameView)
  const view = displayView?.id === game?.id ? displayView : game
  const open = ui((s) => s.unitPanel)
  const active = view?.phase === 'action' && g.alive && !g.engaged && !!g.ap && !g.submitted
  const selected = ui((s) => s.selectedTargetRef)
  return (
    <div className="unit-strip">
      {roles.map((k) => {
        const u = g.units[k]
        const hp = getDisplayHp(u, unitHpOverride) ?? 0
        const max = u.hpMax ?? u.maxHp ?? 1
        const target = selected === u.ref ||
          view?.strikes?.some((strike) => !strike.over && targetOf(strike.pending) === u.ref)
        const fraction = Math.max(0, Math.min(1, hp / Math.max(1, max)))
        const mp = unitMpOverride[u.ref] ?? u.mp
        const mpMax = u.mpMax ?? u.maxMp
        const mana = Math.max(0, Math.min(1, (mp ?? 0) / Math.max(1, mpMax ?? 1)))
        const status = statusText(u)
        return (
          <motion.button
            key={k}
            whileHover={reduced ? undefined : { y: -2 }}
            whileTap={reduced ? undefined : { scale: 0.985, y: 1 }}
            transition={{ type: 'spring', stiffness: 480, damping: 30 }}
            data-state={u.dead ? 'dead' : target ? 'target' : active ? 'active' : 'idle'}
            aria-pressed={open === k}
            onClick={() => ui.getState().setUnitPanel(open === k ? null : k)}
          >
            {k === 's' ? (
              <img className="unit-crest" src={classIconUrl(u.cls)} alt="" />
            ) : (
              <svg className="unit-crest" aria-hidden="true" viewBox="0 0 32 32" fill="none"
                stroke="currentColor" strokeWidth="1.7">
                <path d="M16 2 23 9 16 16 9 9ZM16 16v14m0-7h6v4h-6M12 19h8" />
                <circle cx="16" cy="9" r="1.6" />
              </svg>
            )}
            <b>{roleName(k)} · {zh(u.cls || u.arch || u.name)}</b>
            {u.dead ? (
              <span>已退场</span>
            ) : (
              <>
                {(target || active) && <span className="unit-action">{target ? '目标' : '可行动'}</span>}
                <span className={'unit-meter' + (fraction <= 0.3 ? ' low' : '')}>
                  生命 {hp}/{max}
                  <i aria-hidden="true"><i style={{ transform: `scaleX(${fraction})` }} /></i>
                </span>
                <span className="unit-meter unit-mp">
                  魔力 {mp ?? '—'}/{mpMax ?? '—'}{u.extraMp ? ' +' + u.extraMp : ''}
                  <i aria-hidden="true"><i style={{ transform: `scaleX(${mana})` }} /></i>
                </span>
                {!!u.ac && <span>护甲 {u.ac}</span>}
                {!!u.dr && <span>减伤 {u.dr}</span>}
              </>
            )}
            <span className="unit-hand">手牌 {u.hand?.length ?? u.handCount ?? 0}/{u.handLimit ?? '—'}</span>
            <em>{open === k ? '收起' : '看手牌'}</em>
            {!u.dead && status && <span className="status">{status}</span>}
          </motion.button>
        )
      })}
    </div>
  )
}
