import type { GroupView } from '../../protocol/types'
import { useAuthoritativeStore } from '../../stores/authoritative'
import { useInteractionStore as ui } from '../../stores/interaction'
import { usePresentationStore as presentation } from '../../stores/presentation'
import { getDisplayHp, roleName, roles, statusText, targetOf } from '../common/uiHelpers'
import { zh } from '../common/labels'

/** 地图底栏里两名角色的血量、魔力和手牌数，点开看手牌和全部状态 */
export function UnitStrip({ g }: { g: GroupView }) {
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
        const status = statusText(u)
        return (
          <button
            key={k}
            data-state={u.dead ? 'dead' : target ? 'target' : active ? 'active' : 'idle'}
            aria-pressed={open === k}
            onClick={() => ui.getState().setUnitPanel(open === k ? null : k)}
          >
            <b>
              {roleName(k)} · {zh(u.cls || u.arch || u.name)}
            </b>
            {u.dead ? (
              <span>已退场</span>
            ) : (
              <>
                {(target || active) && <span className="unit-action">{target ? '目标' : '可行动'}</span>}
                <span className={'hp-text' + (fraction <= 0.3 ? ' low' : '')}>
                  生命 {hp}/{max}
                  <i aria-hidden="true">
                    <i style={{ transform: `scaleX(${fraction})` }} />
                  </i>
                </span>
                <span className="unit-mp">
                  魔力 {unitMpOverride[u.ref] ?? u.mp ?? '—'}/{u.mpMax ?? u.maxMp ?? '—'}
                  {u.extraMp ? ' +' + u.extraMp : ''}
                </span>
                {!!u.ac && <span>护甲 {u.ac}</span>}
                {!!u.dr && <span>减伤 {u.dr}</span>}
                <span>
                  手牌 {u.hand?.length ?? u.handCount ?? 0}/{u.handLimit ?? '—'}
                </span>
                {status && <span className="status">{status}</span>}
                <em>{open === k ? '收起' : '看手牌'}</em>
              </>
            )}
          </button>
        )
      })}
    </div>
  )
}
