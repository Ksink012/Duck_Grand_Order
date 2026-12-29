import type { GroupView } from '../../protocol/types'
import { useInteractionStore as ui } from '../../stores/interaction'
import { usePresentationStore as presentation } from '../../stores/presentation'
import { getDisplayHp, roleName, roles, statusText } from '../common/uiHelpers'
import { zh } from '../common/labels'

/** 地图底栏里两名角色的血量、魔力和手牌数，点开看手牌和全部状态 */
export function UnitStrip({ g }: { g: GroupView }) {
  const { unitHpOverride, unitMpOverride } = presentation()
  const open = ui((s) => s.unitPanel)
  return (
    <div className="unit-strip">
      {roles.map((k) => {
        const u = g.units[k]
        const hp = getDisplayHp(u, unitHpOverride) ?? 0
        const max = u.hpMax ?? 1
        const pct = 100 * Math.max(0, Math.min(1, hp / Math.max(1, max)))
        const status = statusText(u)
        return (
          <button
            key={k}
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
                <span className={'hp-text' + (pct <= 30 ? ' low' : '')}>
                  生命 {hp}/{max}
                  <i>
                    <i style={{ width: pct + '%' }} />
                  </i>
                </span>
                <span>
                  魔力 {unitMpOverride[u.ref] ?? u.mp}/{u.mpMax}
                  {u.extraMp ? ' +' + u.extraMp : ''}
                </span>
                {!!u.ac && <span>护甲 {u.ac}</span>}
                {!!u.dr && <span>减伤 {u.dr}</span>}
                <span>
                  手牌 {u.hand?.length ?? 0}/{u.handLimit}
                </span>
                {status && <span className="status">{status}</span>}
                <em>看手牌</em>
              </>
            )}
          </button>
        )
      })}
    </div>
  )
}
