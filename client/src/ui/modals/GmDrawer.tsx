import { useEffect, useRef, useState } from 'react'
import type { AskView, CardView, GameView, GmPendingItem, PendingAttackView, UnitView } from '../../protocol/types'
import { getMaps } from '../../runtime/engineBridge'
import { useInteractionStore } from '../../stores/interaction'
import { Modal, send } from '../common/Controls'
import { zh } from '../common/labels'
import { groupName, phaseLabel, roles, roleName, targetOf, toggle, unitName } from '../common/uiHelpers'
import { loadUsurper, toEngine } from '../draft/usurper'

type Dispatch = typeof send
type Props = { v: GameView; dispatch: Dispatch }
type HostView = GameView & { gmPending?: GmPendingItem[] }
const tabs = ['流程', '角色与数值', '战斗判定']
const stats = {
  hp: '生命', hpMax: '生命上限', mp: '魔力', mpMax: '魔力上限', extraMp: '额外魔力',
  ac: '护甲', dr: '减伤', dmg: '伤害基准', keys: '秘钥', handLimit: '手牌上限', actions: '动作数',
}

function Settlement({ v, item, dispatch }: Props & { item: GmPendingItem }) {
  // Current engine sends log entries. Newer views can supply structured fields.
  const raw = item.text || item.body || item.desc || item.description || ''
  const match = raw.match(/^GM请结算[：:]\s*(.*?)\s*(?:的)?【([^】]+)】([\s\S]*)$/)
  const id = item.settlementId ?? item.id
  const who = item.unit
    ? item.unit.includes(':') ? unitName(v, item.unit) : item.unit
    : item.who || match?.[1] || groupName(v, item.group)
  const ability = item.name || item.ab || match?.[2] || '手动结算'
  return (
    <article className="paper" style={{ borderLeft: '4px solid var(--seal)' }}>
      <small>{zh(who)}</small>
      <strong>{zh(ability)}</strong>
      <span>{zh(match?.[3] || raw)}</span>
      <button className="primary" disabled={id == null} onClick={() => dispatch({ type: 'settleGM', id })}>
        确认结算
      </button>
    </article>
  )
}

function ChooseFor({ v, ask, dispatch }: Props & { ask: AskView }) {
  const [pick, setPick] = useState<string[]>([])
  const cards: Array<CardView | string> = ask.cards ?? []
  const options = ask.options?.map(o => [String(o.id ?? o.value ?? o.cardId), o.label]) ??
    (ask.opts as [string, string][] | undefined) ?? cards.map(c =>
      typeof c === 'string' ? [c, v.cards[c]?.name] : [c.id, c.name])
  const min = ask.need ?? ask.min ?? 1
  const max = ask.need ?? ask.max ?? 1
  return (
    <section className="stack">
      <b>{unitName(v, ask.unit)} · {zh(ask.name)}</b>
      <span>{zh(ask.text || ask.desc)}</span>
      {!!options.length && !ask.form && (
        <div className="row">
          {options.map(([id, label]) => (
            <button key={id} aria-pressed={pick.includes(id)}
              disabled={max > 1 && pick.length >= max && !pick.includes(id)}
              onClick={() => setPick(max === 1 ? [id] : toggle(pick, id))}>{zh(label)}</button>
          ))}
          <button className="primary" disabled={pick.length < min || pick.length > max}
            onClick={() => dispatch({ type: 'chooseFor', id: ask.id, pick })}>确认代选</button>
        </div>
      )}
      <button onClick={() => dispatch({ type: 'chooseFor', id: ask.id })}>按默认方案代选</button>
    </section>
  )
}

function Flow({ v, dispatch }: Props) {
  const [text, setText] = useState('')
  const [to, setTo] = useState('')
  const [name, setName] = useState('')
  const [body, setBody] = useState('')
  const lobby = v.phase === 'lobby'
  return (
    <>
      <div className="row">
        <b>第 {v.round} 回合 · {phaseLabel(v.phase)}</b>
        {lobby ? <button className="primary" onClick={() => dispatch({ type: 'start' })}>开始对战</button>
          : <button disabled={v.phase === 'over'} onClick={() => dispatch({ type: 'advance' })}>强制推进阶段</button>}
        <button disabled={!v.canUndo} onClick={() => dispatch({ type: 'undo' })}>撤销上一步</button>
      </div>
      {lobby && <label>对局地图 <select value={v.mapId}
        onChange={e => dispatch({ type: 'setMap', mapId: e.target.value })}>
        {Object.values(getMaps()).map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
      </select></label>}
      <label>连锁模式 <select value={v.chainMode}
        onChange={e => dispatch({ type: 'setChainMode', mode: e.target.value })}>
        <option value="auto">自动</option><option value="strict">严格</option><option value="off">关闭</option>
      </select></label>
      {v.battles.filter(b => !b.over).map(b => b.chain?.frames.filter(f => f.status === 'pending').map(f => (
        <button key={f.id} onClick={() => dispatch({ type: 'chainNegate', frameId: f.id })}>
          否决连锁 · {groupName(v, f.srcGroup)} · {zh(f.name)}
        </button>
      )))}
      {v.asks?.map(ask => <ChooseFor key={ask.id} v={v} ask={ask} dispatch={dispatch} />)}
      <h3>对局公告</h3>
      <select aria-label="公告对象" value={to} onChange={e => setTo(e.target.value)}>
        <option value="">全体可见</option>
        {v.groups.map(g => <option key={g.id} value={g.id}>仅 {zh(g.name)}</option>)}
      </select>
      <textarea placeholder="公告内容" maxLength={500} rows={3} value={text} onChange={e => setText(e.target.value)} />
      <button disabled={!text.trim()} onClick={async () => {
        if (await dispatch({ type: 'announce', text: text.trim(), to: to || undefined })) setText('')
      }}>发布对局公告</button>
      <details>
        <summary>向场内池添加能力</summary>
        <div className="stack">
          <input placeholder="能力名" value={name} onChange={e => setName(e.target.value)} />
          <textarea placeholder="能力说明" value={body} onChange={e => setBody(e.target.value)} />
          <button disabled={!name.trim() || !body.trim()} onClick={async () => {
            if (await dispatch({ type: 'pool', items: [{ name, body, type: 'skill' }] })) {
              setName('')
              setBody('')
            }
          }}>加入场内池</button>
        </div>
      </details>
    </>
  )
}

function NumberEdit({ label, value, save }: {
  label: string; value?: number; save: (value: number) => Promise<boolean>
}) {
  return (
    <form className="row" onSubmit={e => {
      e.preventDefault()
      void save(Number(new FormData(e.currentTarget).get('value')))
    }}>
      <span>{label}</span><span className="spacer" />
      <input key={value} name="value" type="number" required aria-label={label} defaultValue={value} />
      <button aria-label={'修改' + label}>修改</button>
    </form>
  )
}

function Location({ v, current, label, save, removable }: {
  v: GameView; current?: string | null; label: string; save: (loc: string) => void; removable?: boolean
}) {
  return (
    <label>{label} <select value={current ?? ''} onChange={e => save(e.target.value)}>
      <option value="" disabled={!removable}>{removable ? '移除' : '选择地点'}</option>
      {getMaps()[v.mapId]?.nodes.map(n => <option key={n.id}>{n.id}</option>)}
    </select></label>
  )
}

function Colors({ change }: { change: (color: string) => void }) {
  return (
    <select aria-label="修改颜色" value="" onChange={e => change(e.target.value)}>
      <option value="" disabled>修改颜色</option>
      {Object.entries({ r: '红', g: '绿', b: '蓝', none: '无色', white: '白', black: '黑', yellow: '黄',
        rb: '红蓝', rg: '红绿', gb: '绿蓝', r0: '红与无色', g0: '绿与无色', b0: '蓝与无色', unknown: '不明' })
        .map(([code, label]) => <option key={code} value={code}>{label}</option>)}
    </select>
  )
}

function UnitTools({ v, u, dispatch }: Props & { u: UnitView }) {
  const [amount, setAmount] = useState('1')
  const unit = u.ref
  const valid = Number.isSafeInteger(+amount) && +amount > 0
  const edit = (field: string, value: number | boolean) => dispatch({ type: 'edit', unit, field, value })
  return (
    <>
      <div className="row">
        <label>数量 <input type="number" min={1} value={amount} onChange={e => setAmount(e.target.value)} /></label>
        <button disabled={!valid} onClick={() => dispatch({ type: 'damage', unit, amount: +amount })}>伤害</button>
        <button disabled={!valid} onClick={() => dispatch({ type: 'heal', unit, amount: +amount })}>治疗</button>
        <button disabled={!valid} onClick={() => dispatch({ type: 'draw', unit, n: +amount })}>摸牌</button>
        <button disabled={u.dead} onClick={() => dispatch({ type: 'kill', unit })}>判定阵亡</button>
        <label><input type="checkbox" checked={u.dead} onChange={e => edit('dead', e.target.checked)} /> 阵亡标记</label>
      </div>
      {Object.entries(stats).map(([field, label]) => (
        <NumberEdit key={field} label={label} value={u[field] ?? 0} save={value => edit(field, value)} />
      ))}
      {Object.entries(u.ammo ?? {}).map(([ammo, value]) => (
        <NumberEdit key={ammo} label={ammo} value={value}
          save={count => dispatch({ type: 'gmCombatEdit', kind: 'ammo', unit, ammo, count })} />
      ))}
      {!!u.hand?.length && <details>
        <summary>手牌修正 · {u.hand.length} 张</summary>
        {u.hand.map(card => (
          <div className="row" key={card}>
            {zh(v.cards[card]?.name)}
            <Colors change={color => dispatch({ type: 'gmCombatEdit', kind: 'card', unit, card, color })} />
            <button onClick={() => dispatch({ type: 'gmDiscard', unit, card })}>弃掉</button>
          </div>
        ))}
      </details>}
    </>
  )
}

function Characters({ v, dispatch }: Props) {
  const [ref, select] = useState('')
  const group = v.groups.find(g => roles.some(k => g.units[k].ref === ref)) ?? v.groups[0]
  if (!group) return <small>暂无角色</small>
  const unit = group.units.u.ref === ref ? group.units.u : group.units.s
  const change = (field: string, value: string | number | boolean) =>
    dispatch({ type: 'group', group: group.id, field, value })
  const draft = v.phase === 'lobby' ? loadUsurper() : null
  return (
    <>
      <select aria-label="选择角色" value={unit.ref} onChange={e => select(e.target.value)}>
        {v.groups.map(g => roles.map(k => (
          <option key={g.units[k].ref} value={g.units[k].ref}>
            {zh(g.name)} · {roleName(k)} · {zh(g.units[k].name)}
          </option>
        )))}
      </select>
      <h3>小组 · {zh(group.name)}</h3>
      <div className="row">
        <Location label="移动到" current={group.loc} v={v} save={value => change('loc', value)} />
        <label><input type="checkbox" checked={group.alive} onChange={e => change('alive', e.target.checked)} /> 存活</label>
      </div>
      {v.phase === 'lobby' && <Location label="起始地点" current={group.start ?? group.loc} v={v}
        save={loc => dispatch({ type: 'setStart', group: group.id, loc })} />}
      {draft && unit === group.units.u && <details>
        <summary>替换御主卡</summary>
        <button onClick={() => dispatch({ type: 'setUsurper', group: group.id, usurper: toEngine(draft) })}>
          用本机草稿「{zh(draft.name || draft.title || '御主')}」替换
        </button>
      </details>}
      <NumberEdit key={group.id} label="行动点" value={group.ap} save={value => change('ap', value)} />
      <h3>角色 · {zh(unit.name)}</h3>
      <UnitTools key={unit.ref} v={v} u={unit} dispatch={dispatch} />
    </>
  )
}

function Attack({ v, dispatch, battle, p }: Props & { battle: string; p: PendingAttackView }) {
  const target = targetOf(p)
  return (
    <div className="row">
      <span>{unitName(v, p.from)} → {unitName(v, target)}</span>
      <Colors change={color => dispatch({ type: 'gmCombatEdit', kind: 'attack', battle, from: p.from, target, color })} />
      <button onClick={() => dispatch({ type: 'respond', group: target.split(':')[0], take: true })}>
        代为放弃响应
      </button>
    </div>
  )
}

function Spirits({ v, dispatch }: Props) {
  const nodes = getMaps()[v.mapId]?.nodes ?? []
  const [loc, setLoc] = useState(nodes[0]?.id ?? '')
  const targetLoc = nodes.some(n => n.id === loc) ? loc : (nodes[0]?.id ?? '')
  const active = Object.entries(v.spirits ?? {}).filter(([, n]) => n > 0)
  return (
    <section className="stack">
      <h3>残灵配置</h3>
      <div className="row">
        <Location label="地点" current={targetLoc} v={v} save={setLoc} />
        <button disabled={!targetLoc} onClick={() => dispatch({ type: 'spirit', loc: targetLoc, delta: 1 })}>+1 残灵</button>
        <button disabled={!targetLoc} onClick={() => dispatch({ type: 'spirit', loc: targetLoc, count: 0 })}>清空</button>
      </div>
      {active.length > 0 ? (
        <small>当前残灵：{active.map(([k, n]) => `${k}×${n}`).join('、')}</small>
      ) : (
        <small>当前地图无残灵</small>
      )}
    </section>
  )
}

function Combat({ v, dispatch }: Props) {
  const battles = v.battles.filter(b => !b.over)
  const strikes = v.strikes?.filter(s => !s.over) ?? []
  return (
    <>
      <h3>战斗 · {battles.length} 场</h3>
      {battles.map(b => (
        <section className="stack" key={b.id}>
          <b>{b.loc} · {b.groups.map(id => groupName(v, id)).join('、')}</b>
          <NumberEdit label="剩余动作" value={b.actionsLeft}
            save={value => dispatch({ type: 'actions', battle: b.id, value })} />
          {b.pending?.type === 'respond' && <Attack v={v} dispatch={dispatch} battle={b.id} p={b.pending} />}
          <div className="row">
            <button disabled={b.pending?.type !== 'respond'} onClick={() => dispatch({ type: 'forceHit', battle: b.id })}>强制命中</button>
            <button disabled={b.pending?.type !== 'respond'} onClick={() => dispatch({ type: 'forceMiss', battle: b.id })}>强制未命中</button>
            <button disabled={!b.pending} onClick={() => dispatch({ type: 'cancelPending', battle: b.id })}>取消待判定</button>
            <button onClick={() => dispatch({ type: 'endBattle', battle: b.id })}>结束战斗</button>
          </div>
        </section>
      ))}
      <h3>战斗外攻击 · {strikes.length} 次</h3>
      {strikes.map(s => (
        <section className="stack" key={s.id}>
          <b>{groupName(v, s.srcGroup)} · {zh(s.pending?.name || '战斗外攻击')}</b>
          {s.pending?.type === 'respond' && <Attack v={v} dispatch={dispatch} battle={s.id} p={s.pending} />}
          <div className="row">
            <button disabled={s.pending?.type !== 'respond'} onClick={() => dispatch({ type: 'strikeHit', strike: s.id })}>判定命中</button>
            <button onClick={() => dispatch({ type: 'strikeCancel', strike: s.id })}>取消攻击</button>
          </div>
        </section>
      ))}
      <Location label="阿克夏之钥" current={v.akasha?.loc} v={v} removable
        save={loc => dispatch({ type: 'akasha', loc })} />
      <Spirits v={v} dispatch={dispatch} />
    </>
  )
}

export function GmDrawer({ v, dispatch = send }: { v: HostView; dispatch?: Dispatch }) {
  const [tab, setTab] = useState(0)
  const [busy, setBusy] = useState(false)
  const queue = useRef<HTMLElement>(null)
  const pending = v.gmPending ?? []
  const first = pending[0]?.settlementId ?? pending[0]?.id
  useEffect(() => {
    if (first != null) queue.current?.closest('dialog')?.scrollTo(0, 0)
  }, [first])
  if (!v.gm) return null
  const perform: Dispatch = async action => {
    if (busy) return false
    setBusy(true)
    try { return await dispatch(action) }
    finally { setBusy(false) }
  }
  const props = { v, dispatch: perform }
  return (
    <Modal title="主持席" side close={() => useInteractionStore.getState().setGmDrawerOpen(false)}>
      <fieldset disabled={busy} className="stack">
        {pending.length > 0 && (
          <section className="stack" aria-live="polite" ref={queue}>
            <h3>待手动结算 · {pending.length} 项</h3>
            {pending.map(item => <Settlement key={item.settlementId ?? item.id} item={item} {...props} />)}
          </section>
        )}
        <div className="segments" aria-label="主持工具">
          {tabs.map((label, i) => (
            <button key={label} style={{ paddingInline: 4 }} aria-pressed={i === tab} onClick={() => setTab(i)}>
              {label}
            </button>
          ))}
        </div>
        {tab === 0 ? <Flow {...props} /> : tab === 1 ? <Characters {...props} /> : <Combat {...props} />}
      </fieldset>
    </Modal>
  )
}
