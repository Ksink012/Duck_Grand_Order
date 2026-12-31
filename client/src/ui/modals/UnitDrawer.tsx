import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { useCallback, useState } from 'react'
import type { GameView, UnitRole, UnitView } from '../../protocol/types'
import { getEngines } from '../../runtime/engineBridge'
import { useInteractionStore as ui } from '../../stores/interaction'
import { abilityFlags, classIconUrl, findMyGroup, roleName } from '../common/uiHelpers'
import { zh } from '../common/labels'
import { InspectCard, Modal, RoleSwitch, send } from '../common/Controls'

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
function Meter({ label, value = 0, max = 0 }: { label: string; value?: number; max?: number }) {
  const ratio = max > 0 ? Math.max(0, Math.min(1, value / max)) : 0
  return (
    <div className="unit-meter">
      <b>{label}</b>
      <span><i style={{ transform: 'scaleX(' + ratio + ')' }} /></span>
      <output>{value}/{max}</output>
    </div>
  )
}

/** 自己一方的完整状态：地图和战斗里都能打开，也在这里手动改数值 */
export function UnitDrawer({ v, role }: { v: GameView; role: UnitRole }) {
  return <UnitDossier key={role} v={v} role={role} />
}

function UnitDossier({ v, role }: { v: GameView; role: UnitRole }) {
  const reduce = useReducedMotion()
  const reveal = useCallback((el: HTMLDivElement | null) => {
    el?.scrollIntoView({ block: 'start', behavior: reduce ? 'instant' : 'smooth' })
  }, [reduce])
  const [tab, setTab] = useState('手牌')
  const [focus, setFocus] = useState<string | null>(null)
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
    (a) => a.charge != null || (typeof a.fx === 'object' && a.fx?.segs?.some((s) => s.charge)),
  )
  const ammo = Object.entries(u.ammo ?? {})
  const hand = (u.hand ?? []).map((id) => v.cards[id]).filter(Boolean).map((c) => ({
    ...c,
    body: c.body ?? u.abilities?.find((a) => a.id === c.abilityId)?.body,
    dmg: c.dmg ?? (['base', 'loc'].includes(c.kind) ? u.dmg : undefined),
  }))
  const selected = hand.find((card) => card.id === focus)
  return (
    <Modal title={roleName(role) + ' · ' + zh(u.cls || u.arch || u.name)} side close={() => setUnitPanel(null)}>
      <div className="unit-hero">
        {role === 's' && u.cls && <img src={classIconUrl(u.cls)} alt="" />}
        <div>
          <h3>{zh(u.trueName || u.name)} {u.dead && '· 已退场'}</h3>
          <Meter label="HP" value={u.hp} max={u.hpMax ?? u.maxHp} />
          <Meter label="MP" value={u.mp} max={u.mpMax ?? u.maxMp} />
        </div>
      </div>
      <div className="row">
        <RoleSwitch role={role} onChange={setUnitPanel} />
        <span className="spacer" />
        {!!v.gm && <button aria-pressed={edit} onClick={() => setEdit(!edit)}>
          手动调整
        </button>}
      </div>
      {edit && <small>用来补引擎没结算的效果。每次改动都会记进战报，GM 也看得到。</small>}
      <div className="stats">
        <Stat label="魔力" value={(u.mp ?? 0) + '/' + (u.mpMax ?? u.maxMp ?? 0)} onStep={step('mp')} />
        <Stat label="额外魔力" value={u.extraMp ?? 0} onStep={step('extraMp')} />
        <Stat label="护甲" value={u.ac ?? 0} onStep={step('ac')} />
        <Stat label="减伤" value={u.dr ?? 0} onStep={step('dr')} />
        <Stat label="伤害基准" value={(u.dmg ?? 0) + (u.bonus ? ' +' + u.bonus : '')} />
        <Stat label="手牌上限" value={u.handLimit ?? 0} />
        {role === 's' ? (
          <Stat label="每轮动作" value={u.actions ?? 0} />
        ) : (
          <Stat label="秘钥" value={u.keys ?? 0} />
        )}
        <Stat label="手牌" value={hand.length} />
        <Stat label="状态" value={statuses.length} />
      </div>
      <div className="attr-grid">
        {attrText(u).map(([name, rank]) => (
          <div key={name}><small>{name}</small><b>{rank}</b></div>
        ))}
      </div>
      <div className="segments dossier-tabs" role="group" aria-label="单位详情">
        {['手牌', '能力', '状态与充能'].map((label) => (
          <button key={label} aria-pressed={tab === label} onClick={() => setTab(label)}>{label}</button>
        ))}
      </div>
      <AnimatePresence mode="wait" initial={false}>
        <motion.section
          key={tab}
          className="stack dossier-content"
          initial={reduce ? false : { opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          exit={reduce ? undefined : { opacity: 0, y: -4 }}
          transition={{ duration: reduce ? 0 : 0.13 }}
        >
          {tab === '手牌' ? (
            <>
              <div className="row">
                <h3>
                  手牌 {u.handSize ?? hand.length}/{u.handLimit ?? 0}
                  {!!u.handFree && ' · 另有 ' + u.handFree + ' 张不占上限'}
                </h3>
                <span className="spacer" />
                {!!v.gm && !u.dead && (
                  <button onClick={() => send({ type: 'draw', unit: role, n: 1 })}>摸一张</button>
                )}
                {(['deck', 'discard'] as const).map((kind) => (
                  <button key={kind} onClick={() => setPileView({ unit: role, kind })}>
                    {kind === 'deck' ? '牌堆' : '弃牌'} {u[kind]?.length ?? 0}
                  </button>
                ))}
              </div>
              <AnimatePresence mode="wait">
                {selected && (
                  <motion.div
                    key={selected.id}
                    className="card-spotlight"
                    initial={reduce ? false : { opacity: 0, scale: 0.96 }}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={{ opacity: 0, scale: 0.98 }}
                    transition={{ duration: reduce ? 0 : 0.16 }}
                    ref={reveal}
                  >
                    <div className="row">
                      <h3>手牌详情</h3>
                      <span className="spacer" />
                      {edit && !u.dead && (
                        <button onClick={() => send({ type: 'discard', unit: role, card: selected.id })}>
                          弃掉这张
                        </button>
                      )}
                      <button aria-label="关闭手牌详情" onClick={() => setFocus(null)}>关闭</button>
                    </div>
                    <InspectCard card={selected} />
                  </motion.div>
                )}
              </AnimatePresence>
              <div className="drawer-cards-grid">
                {hand.map((card, index) => (
                  <InspectCard
                    key={card.id}
                    index={index}
                    selected={focus === card.id}
                    onClick={() => setFocus(focus === card.id ? null : card.id)}
                    card={card}
                  />
                ))}
              </div>
              {!hand.length && <small>没有手牌</small>}
            </>
          ) : tab === '能力' ? (
            <>
              {(u.abilities ?? []).map((a) => {
                const { free, swift, passive, cdLeft } = abilityFlags(a)
                return (
                  <article key={a.id} className="ability-entry">
                    <div className="row">
                      <h3>{zh(a.name)}</h3>
                      <span className="badge">{a.type === 'noble' ? '宝具' : a.type === 'class' ? '职阶' : '技能'}</span>
                      <span className="badge">{passive ? '被动' : '主动'}</span>
                      {free && <span className="badge">自由</span>}
                      {swift && <span className="badge">迅捷</span>}
                      {cdLeft > 0 && <span className="badge">冷却 {cdLeft}</span>}
                    </div>
                    <p>{zh(a.body)}</p>
                  </article>
                )
              })}
              {!u.abilities?.length && <small>暂无能力</small>}
            </>
          ) : (
            <>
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
                          void self('status', { value: note ?? u.status ?? '' })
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
                    <Stat key={a.id} label={zh(a.name) + ' · 充能'} value={a.charge ?? 0} onStep={step('charge:' + a.id)} />
                  ))}
                  {ammo.map(([k, n]) => (
                    <Stat key={k} label={k + ' · 弹药'} value={n} />
                  ))}
                </>
              )}
              {!edit && !statuses.length && !charging.length && !ammo.length && !u.status && <small>暂无状态、充能或弹药</small>}
            </>
          )}
        </motion.section>
      </AnimatePresence>
    </Modal>
  )
}
