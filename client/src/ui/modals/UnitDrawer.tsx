import { useState } from 'react'
import type { GameView, UnitRole, UnitView } from '../../protocol/types'
import { getEngines } from '../../runtime/engineBridge'
import { useInteractionStore as ui } from '../../stores/interaction'
import { colorClass, findMyGroup, roleName } from '../common/uiHelpers'
import { zh } from '../common/labels'
import { CardText, Modal, RoleSwitch, send } from '../common/Controls'

function Stat({
  label,
  value,
  onStep,
}: {
  label: string
  value: string | number
  onStep?: (delta: number) => void
}) {
  return (
    <div className="stat">
      <small>{label}</small>
      <b>{value}</b>
      {onStep && (
        <span className="step">
          <button aria-label={label + '减一'} onClick={() => onStep(-1)}>
            −
          </button>
          <button aria-label={label + '加一'} onClick={() => onStep(1)}>
            ＋
          </button>
        </span>
      )}
    </div>
  )
}
function attrText(u: UnitView): Array<[string, string]> {
  const { R } = getEngines()
  const levels: string[] = R.servantAttrs.levels
  const list = (u.role === 'usurper' ? R.usurperAttrs : R.servantAttrs).attrs
  return list.map(({ k, n }: { k: string; n: string }) => [n, levels[u.attrs?.[k] ?? 0]])
}
/** 自己一方的完整状态：地图和战斗里都能打开，也在这里手动改数值 */
export function UnitDrawer({ v, role }: { v: GameView; role: UnitRole }) {
  const { setUnitPanel, setPileView } = ui.getState()
  const [editing, setEdit] = useState(false)
  const edit = !!v.gm && editing
  const [note, setNote] = useState<string>()
  const u = findMyGroup(v)!.units[role]
  const self = (field: string, more: object) => !!v.gm && send({ type: 'self', unit: role, field, ...more })
  const step = (field: string) => (edit && !u.dead ? (delta: number) => void self(field, { delta }) : undefined)
  const statuses = Object.entries(u.statuses ?? {}).filter(([, s]) => s?.n)
  const defs: Record<string, { max?: number; text?: string }> = v.statusDefs ?? {}
  const charging = (u.abilities ?? []).filter(
    (a) => a.charge || (typeof a.fx === 'object' && a.fx.segs?.some((s) => s.charge)),
  )
  const ammo = Object.entries(u.ammo ?? {})
  const hand = (u.hand ?? []).map((id) => v.cards[id]).filter(Boolean)
  return (
    <Modal title={roleName(role) + ' · ' + zh(u.cls || u.arch || u.name)} side close={() => setUnitPanel(null)}>
      <div className="row">
        <RoleSwitch role={role} onChange={setUnitPanel} />
        <span className="spacer" />
        {!!v.gm && <button aria-pressed={edit} onClick={() => setEdit(!edit)}>
          手动调整
        </button>}
      </div>
      {u.dead && <b>已退场</b>}
      {edit && <small>用来补引擎没结算的效果。每次改动都会记进战报，GM 也看得到。</small>}
      <div className="stats">
        <Stat label="生命" value={u.hp + '/' + u.hpMax} />
        <Stat label="魔力" value={u.mp + '/' + u.mpMax} onStep={step('mp')} />
        <Stat label="额外魔力" value={u.extraMp ?? 0} onStep={step('extraMp')} />
        <Stat label="护甲" value={u.ac ?? 0} onStep={step('ac')} />
        <Stat label="减伤" value={u.dr ?? 0} onStep={step('dr')} />
        <Stat label="伤害基准" value={u.dmg + (u.bonus ? ' +' + u.bonus : '')} />
        <Stat label="手牌上限" value={u.handLimit ?? 0} />
        {role === 's' ? (
          <Stat label="每轮动作" value={u.actions ?? 0} />
        ) : (
          <Stat label="秘钥" value={u.keys ?? 0} />
        )}
      </div>
      <div className="attr-grid">
        {attrText(u).map(([name, rank]) => (
          <div key={name}><small>{name}</small><b>{rank}</b></div>
        ))}
      </div>
      {(!!statuses.length || edit) && (
        <>
          <h3>状态</h3>
          {statuses.map(([k, s]) => (
            <div key={k}>
              <Stat label={k} value={s.n + ' 层' + (defs[k]?.max ? ' / ' + defs[k].max : '')} onStep={step('st:' + k)} />
              {defs[k]?.text && <small>{zh(defs[k].text)}</small>}
            </div>
          ))}
          {edit && (
            <>
              <select
                aria-label="加一种状态"
                value=""
                onChange={(e) => e.target.value && void self('st:' + e.target.value, { delta: 1 })}
              >
                <option value="">加一种状态…</option>
                {Object.keys(defs)
                  .filter((k) => !u.statuses?.[k]?.n)
                  .map((k) => (
                    <option key={k}>{k}</option>
                  ))}
              </select>
              <form
                className="row"
                onSubmit={(e) => {
                  e.preventDefault()
                  void self('status', { value: note ?? '' })
                }}
              >
                <input
                  aria-label="状态备注"
                  placeholder="自己写一条状态备注"
                  maxLength={200}
                  value={note ?? u.status ?? ''}
                  onChange={(e) => setNote(e.target.value)}
                />
                <button>记下</button>
              </form>
            </>
          )}
        </>
      )}
      {!edit && u.status && <small>{zh(u.status)}</small>}
      {!!(charging.length + ammo.length) && (
        <>
          <h3>充能和弹药</h3>
          {charging.map((a) => (
            <Stat key={a.id} label={zh(a.name)} value={a.charge ?? 0} onStep={step('charge:' + a.id)} />
          ))}
          {ammo.map(([k, n]) => (
            <Stat key={k} label={k} value={n} />
          ))}
        </>
      )}
      <div className="row">
        <h3>
          手牌 {hand.length}/{u.handLimit ?? 0}
        </h3>
        <span className="spacer" />
        {edit && !u.dead && (
          <button onClick={() => send({ type: 'draw', unit: role, n: 1 })}>摸一张</button>
        )}
        {(['deck', 'discard'] as const).map((kind) => (
          <button key={kind} onClick={() => setPileView({ unit: role, kind })}>
            {kind === 'deck' ? '牌堆' : '弃牌'} {u[kind]?.length ?? 0}
          </button>
        ))}
      </div>
      {hand.map((c) => {
        const body = c.body ?? u.abilities?.find((a) => a.id === c.abilityId)?.body
        return (
          <article key={c.id} className={'paper ' + colorClass(c.color)}>
            <CardText card={{ ...c, body, dmg: c.dmg ?? (['base', 'loc'].includes(c.kind) ? u.dmg : undefined) }} />
            {edit && !u.dead && (
              <button onClick={() => send({ type: 'discard', unit: role, card: c.id })}>弃掉这张</button>
            )}
          </article>
        )
      })}
      {!hand.length && <small>没有手牌</small>}
    </Modal>
  )
}
