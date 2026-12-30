import { useRef, useState, type ReactNode } from 'react'
import type { AskView, CardView, ChainMode, GameView, GmPendingItem, PendingAttackView, UnitRole, UnitView } from '../../protocol/types'
import { getMaps } from '../../runtime/engineBridge'
import { RoleSwitch, send } from '../common/Controls'
import { zh } from '../common/labels'
import { groupName, targetOf, toggle, unitName } from '../common/uiHelpers'
import { loadUsurper, toEngine } from '../draft/usurper'
import { waitsOf } from './waits'

export type Dispatch = typeof send
type Props = { v: GameView; dispatch: Dispatch }

const stats = {
  hp: '生命', hpMax: '生命上限', mp: '魔力', mpMax: '魔力上限', extraMp: '额外魔力',
  ac: '护甲', dr: '减伤', dmg: '伤害基准', keys: '秘钥', handLimit: '手牌上限', actions: '动作数',
}

// 改数值时点别的按钮，数值先存、按钮照样生效，所以这几种不锁面板
const quiet = new Set(['edit', 'group', 'gmCombatEdit', 'actions'])
export function useHostDispatch(dispatch: Dispatch) {
  const [busy, setBusy] = useState(false)
  const tail = useRef<Promise<unknown>>(Promise.resolve())
  const perform: Dispatch = (action) => {
    const lock = !quiet.has(String(action.type))
    if (lock) setBusy(true)
    const result = tail.current.then(() => dispatch(action))
    tail.current = result.catch(() => false).finally(() => lock && setBusy(false))
    return result
  }
  return { busy, perform }
}

/** 收不回来的操作先问一句。不用弹窗，按钮原地变成确认 */
export function Confirm({ label, ask, act, disabled, className }: {
  label: string; ask: string; act: () => unknown; disabled?: boolean; className?: string
}) {
  const [asking, setAsking] = useState(false)
  if (!asking || disabled)
    return <button className={className} disabled={disabled} onClick={() => setAsking(true)}>{label}</button>
  return (
    <span className="host-confirm">
      <button className="primary" autoFocus onClick={() => { setAsking(false); void act() }}>{ask}</button>
      <button onClick={() => setAsking(false)}>不了</button>
    </span>
  )
}

function NumberField({ label, value = 0, save }: {
  label: string; value?: number; save: (value: number) => Promise<boolean>
}) {
  async function commit(el: HTMLInputElement) {
    const next = Number(el.value)
    if (el.value === '' || !Number.isFinite(next)) el.value = String(value)
    else if (next !== value && !(await save(next))) el.value = String(value)
  }
  return (
    <label className="host-number">
      <span>{label}</span>
      <input key={value} type="number" defaultValue={value}
        onBlur={(e) => void commit(e.currentTarget)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') e.currentTarget.value = String(value)
          if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur()
        }} />
    </label>
  )
}

function Location({ v, current, label, save, removable }: {
  v: GameView; current?: string | null; label: string; save: (loc: string) => void; removable?: boolean
}) {
  const nodes = getMaps()[v.mapId]?.nodes ?? []
  return (
    <label className="host-field-row"><span>{label}</span>
      <select value={current ?? ''} onChange={(e) => save(e.target.value)}>
        <option value="" disabled={!removable}>{removable ? '不放置' : '选择地点'}</option>
        {!!current && !nodes.some((n) => n.id === current) && <option>{current}</option>}
        {nodes.map((n) => <option key={n.id}>{n.id}</option>)}
      </select>
    </label>
  )
}

function Colors({ change }: { change: (color: string) => void }) {
  return (
    <select aria-label="改颜色" value="" onChange={(e) => change(e.target.value)}>
      <option value="" disabled>改颜色</option>
      {Object.entries({ r: '红', g: '绿', b: '蓝', none: '无色', white: '白', black: '黑', yellow: '黄',
        rb: '红蓝', rg: '红绿', gb: '绿蓝', r0: '红与无色', g0: '绿与无色', b0: '蓝与无色', unknown: '不明' })
        .map(([code, label]) => <option key={code} value={code}>{label}</option>)}
    </select>
  )
}

function Settlement({ v, item, dispatch }: Props & { item: GmPendingItem }) {
  // Current engine sends log entries. Newer views can supply structured fields.
  const raw = item.text || item.body || item.desc || item.description || ''
  const match = raw.match(/^GM请结算[：:]\s*(.*?)\s*(?:的)?【([^】]+)】([\s\S]*)$/)
  const id = item.settlementId ?? item.id
  const who = item.unit
    ? item.unit.includes(':') ? unitName(v, item.unit) : item.unit
    : item.who || match?.[1] || groupName(v, item.group)
  return (
    <article className="host-todo">
      <b>{zh(who)} · {zh(item.name || item.ab || match?.[2] || '手动结算')}</b>
      <p>{zh(match?.[3] || raw)}</p>
      <button className="primary" disabled={id == null} onClick={() => dispatch({ type: 'settleGM', id })}>已结算</button>
    </article>
  )
}

function ChooseFor({ v, ask, dispatch }: Props & { ask: AskView }) {
  const [pick, setPick] = useState<string[]>([])
  const cards: Array<CardView | string> = ask.cards ?? []
  const options = ask.options?.map((o) => [String(o.id ?? o.value ?? o.cardId), o.label]) ??
    (ask.opts as [string, string][] | undefined) ?? cards.map((c) =>
      typeof c === 'string' ? [c, v.cards[c]?.name] : [c.id, c.name])
  const min = ask.need ?? ask.min ?? 1
  const max = ask.need ?? ask.max ?? 1
  const text = zh(ask.text || ask.desc)
  const pickable = !!options.length && !ask.form
  return (
    <article className="host-todo">
      <b>替 {unitName(v, ask.unit)} 选 · {zh(ask.name)}</b>
      {text && <p>{text}</p>}
      {pickable && (
        <div className="host-options">
          {options.map(([id, label]) => (
            <button key={id} aria-pressed={pick.includes(id)}
              disabled={max > 1 && pick.length >= max && !pick.includes(id)}
              onClick={() => setPick(max === 1 ? [id] : toggle(pick, id))}>{zh(label)}</button>
          ))}
        </div>
      )}
      <div className="host-pair">
        {pickable && <button className="primary" disabled={pick.length < min || pick.length > max}
          onClick={() => dispatch({ type: 'chooseFor', id: ask.id, pick })}>就选这个</button>}
        <button onClick={() => dispatch({ type: 'chooseFor', id: ask.id })}>自动替他选</button>
      </div>
    </article>
  )
}

function Attack({ v, dispatch, id, p, strike }: Props & { id: string; p: PendingAttackView; strike?: boolean }) {
  const target = targetOf(p)
  const respond = p.type === 'respond'
  return (
    <article className="host-todo">
      <b>{unitName(v, p.from)} 攻击 {unitName(v, target)}</b>
      {respond && <button className="primary" onClick={() =>
        dispatch({ type: 'respond', group: target.split(':')[0], take: true })}>替他放弃响应</button>}
      <div className="host-pair">
        {respond && <button onClick={() => dispatch(strike ? { type: 'strikeHit', strike: id } : { type: 'forceHit', battle: id })}>判命中</button>}
        {respond && !strike && <button onClick={() => dispatch({ type: 'forceMiss', battle: id })}>判未命中</button>}
        <button onClick={() => dispatch(strike ? { type: 'strikeCancel', strike: id } : { type: 'cancelPending', battle: id })}>取消攻击</button>
        {respond && <Colors change={(color) =>
          dispatch({ type: 'gmCombatEdit', kind: 'attack', battle: id, from: p.from, target, color })} />}
      </div>
    </article>
  )
}

/** 要主持人动手的事，永远在最上面 */
export function Todos({ v, dispatch }: Props) {
  const props = { v, dispatch }
  const items: ReactNode[] = [
    ...(v.gmPending ?? []).map((item: GmPendingItem) => <Settlement key={'s' + (item.settlementId ?? item.id)} item={item} {...props} />),
    ...(v.asks ?? []).map((ask) => <ChooseFor key={'a' + ask.id} ask={ask} {...props} />),
    ...(v.strikes ?? []).filter((s) => !s.over && s.pending)
      .map((s) => <Attack key={'k' + s.id} id={s.id} p={s.pending!} strike {...props} />),
    ...v.battles.filter((b) => !b.over).flatMap((b) => [
      ...(b.pending ? [<Attack key={'b' + b.id} id={b.id} p={b.pending} {...props} />] : []),
      ...(b.chain?.frames ?? []).filter((f) => f.status === 'pending').map((f) => (
        <article className="host-todo" key={'f' + f.id}>
          <b>连锁中 · {groupName(v, f.srcGroup)} · {zh(f.name).replace(/[【】]/g, '')}</b>
          <button onClick={() => dispatch({ type: 'chainNegate', frameId: f.id })}>让它无效</button>
        </article>
      )),
    ]),
  ]
  return items.length ? <section className="host-todos" aria-live="polite">{items}</section> : null
}

const steps: Record<string, { label: string; warn?: (n: number) => string }> = {
  prep: { label: '进入行动阶段', warn: (n) => n + ' 组没弃完牌，照样进入' },
  action: { label: '结算这个行动点', warn: (n) => n + ' 组没提交，算放弃' },
  encounter: { label: '结束宣战', warn: (n) => n + ' 组没决定，算不宣战' },
  answer: { label: '结束迎战', warn: (n) => n + ' 组没决定，算应战' },
  preparation: { label: '开始战斗', warn: (n) => n + ' 组没备好，直接开打' },
  battle: { label: '结束所有战斗', warn: () => '确认全部结束' },
  end: { label: '进入下一回合' },
}
export function FlowButtons({ v, dispatch }: Props) {
  const step = steps[v.phase]
  const waits = waitsOf(v)
  const late = new Set(waits.flatMap((w) => w.groups)).size
  const blocked = !!(v.gmPending?.length || v.asks?.length || v.strikes?.some((s) => s.pending))
  const advance = () => dispatch({ type: 'advance' })
  return (
    <>
      {v.phase === 'lobby' && <button className="primary" disabled={!!v.gmPending?.length}
        onClick={() => dispatch({ type: 'start' })}>开始对战</button>}
      {step && (step.warn && (late || v.phase === 'battle')
        ? <Confirm key={[v.round, v.step, v.phase].join('/')} label={step.label} ask={step.warn(late)}
            disabled={blocked} act={advance} />
        : <button className="primary" disabled={blocked} onClick={advance}>{step.label}</button>)}
      <button disabled={!v.canUndo} onClick={() => dispatch({ type: 'undo' })}>撤销</button>
    </>
  )
}

function UnitTools({ v, u, dispatch }: Props & { u: UnitView }) {
  const [amount, setAmount] = useState(1)
  const unit = u.ref
  const edit = (field: string, value: number | boolean) => dispatch({ type: 'edit', unit, field, value })
  return (
    <>
      <div className="host-unit">
        <strong>{zh(u.name)}</strong>
        <span>生命 {u.hp}/{u.hpMax ?? u.maxHp} · 魔力 {u.mp}/{u.mpMax ?? u.maxMp}</span>
      </div>
      <div className="host-amount">
        <button aria-label="减一" disabled={amount <= 1} onClick={() => setAmount(amount - 1)}>−</button>
        <input type="number" min={1} aria-label="数量" value={amount || ''}
          onChange={(e) => setAmount(Math.max(0, Math.floor(+e.target.value)))} />
        <button aria-label="加一" onClick={() => setAmount(amount + 1)}>＋</button>
      </div>
      <div className="host-pair">
        <button className="hurt" disabled={!amount} onClick={() => dispatch({ type: 'damage', unit, amount })}>伤害</button>
        <button className="cure" disabled={!amount} onClick={() => dispatch({ type: 'heal', unit, amount })}>治疗</button>
        <button disabled={!amount} onClick={() => dispatch({ type: 'draw', unit, n: amount })}>摸牌</button>
      </div>
      <details>
        <summary>其他数值</summary>
        <div className="host-numbers">
          {Object.entries(stats).map(([field, label]) => (
            <NumberField key={field} label={label} value={u[field]} save={(value) => edit(field, value)} />
          ))}
          {Object.entries(u.ammo ?? {}).map(([ammo, value]) => (
            <NumberField key={ammo} label={ammo} value={value}
              save={(count) => dispatch({ type: 'gmCombatEdit', kind: 'ammo', unit, ammo, count })} />
          ))}
        </div>
      </details>
      {!!u.hand?.length && <details>
        <summary>手牌 {u.hand.length} 张</summary>
        <ul className="host-hand">
          {u.hand.map((card) => (
            <li key={card}>
              <span>{zh(v.cards[card]?.name)}</span>
              <Colors change={(color) => dispatch({ type: 'gmCombatEdit', kind: 'card', unit, card, color })} />
              <button onClick={() => dispatch({ type: 'gmDiscard', unit, card })}>弃掉</button>
            </li>
          ))}
        </ul>
      </details>}
      {u.dead
        ? <button onClick={() => edit('dead', false)}>取消阵亡</button>
        : <Confirm label="判定阵亡" ask={'确认 ' + zh(u.name) + ' 阵亡'} act={() => dispatch({ type: 'kill', unit })} />}
    </>
  )
}

export function GroupTools({ v, dispatch, group }: Props & { group: string }) {
  const [role, setRole] = useState<UnitRole>('s')
  const g = v.groups.find((x) => x.id === group)
  if (!g) return null
  const u = g.units[role]
  const lobby = v.phase === 'lobby'
  const draft = lobby ? loadUsurper() : null
  const change = (field: string, value: string | number | boolean) =>
    dispatch({ type: 'group', group: g.id, field, value })
  return (
    <div className="host-tools" key={g.id}>
      {g.submitted?.desc && <p className="host-note">已提交：{zh(g.submitted.desc)}</p>}
      {lobby
        ? <Location label="起始地点" current={g.start ?? g.loc} v={v} save={(loc) => dispatch({ type: 'setStart', group: g.id, loc })} />
        : <Location label="移动到" current={g.loc} v={v} save={(loc) => change('loc', loc)} />}
      <NumberField label="行动点" value={g.ap} save={(value) => change('ap', value)} />
      <RoleSwitch role={role} onChange={setRole} />
      <UnitTools key={u.ref} v={v} u={u} dispatch={dispatch} />
      {draft && role === 'u' && (
        <button onClick={() => dispatch({ type: 'setUsurper', group: g.id, usurper: toEngine(draft) })}>
          换成本机草稿「{zh(draft.name || draft.title || '御主')}」
        </button>
      )}
      {g.alive
        ? <Confirm label="整组退场" ask={'确认 ' + zh(g.name) + ' 退场'} act={() => change('alive', false)} />
        : <button onClick={() => change('alive', true)}>恢复这一组</button>}
    </div>
  )
}

function Spirits({ v, dispatch }: Props) {
  const nodes = getMaps()[v.mapId]?.nodes ?? []
  const [loc, setLoc] = useState('')
  const at = nodes.some((n) => n.id === loc) ? loc : (nodes[0]?.id ?? '')
  const active = Object.entries(v.spirits ?? {}).filter(([, n]) => n > 0)
  return (
    <details>
      <summary>灵基{active.length ? ' · ' + active.map(([k, n]) => k + ' ' + n).join('、') : ''}</summary>
      <Location label="地点" current={at} v={v} save={setLoc} />
      <div className="host-pair">
        <button disabled={!at} onClick={() => dispatch({ type: 'spirit', loc: at, delta: 1 })}>加一个</button>
        <button disabled={!v.spirits?.[at]} onClick={() => dispatch({ type: 'spirit', loc: at, count: 0 })}>清空这里</button>
      </div>
    </details>
  )
}

const chainNames: Record<ChainMode, string> = { auto: '自动', strict: '每次都问', off: '不用' }

export function MatchTools({ v, dispatch }: Props) {
  const [text, setText] = useState('')
  const [to, setTo] = useState('')
  const [name, setName] = useState('')
  const [body, setBody] = useState('')
  const battles = v.battles.filter((b) => !b.over)
  return (
    <div className="host-tools">
      {v.phase === 'lobby' && <label className="host-field-row"><span>地图</span>
        <select value={v.mapId} onChange={(e) => dispatch({ type: 'setMap', mapId: e.target.value })}>
          {Object.values(getMaps()).map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
        </select></label>}
      <div className="host-field-row"><span>连锁</span>
        <div className="segments" role="group" aria-label="连锁">
          {(Object.keys(chainNames) as ChainMode[]).map((k) => (
            <button key={k} aria-pressed={v.chainMode === k}
              onClick={() => dispatch({ type: 'setChainMode', mode: k })}>{chainNames[k]}</button>
          ))}
        </div>
      </div>
      {battles.map((b) => (
        <section className="host-battle" key={b.id}>
          <b>{b.loc} · {b.groups.map((id) => groupName(v, id)).join(' 对 ')}</b>
          <NumberField label="剩余动作" value={b.actionsLeft} save={(value) => dispatch({ type: 'actions', battle: b.id, value })} />
          <Confirm label="结束这场战斗" ask="确认结束" act={() => dispatch({ type: 'endBattle', battle: b.id })} />
        </section>
      ))}
      <section className="host-say">
        <label className="host-field-row"><span>公告给</span>
          <select value={to} onChange={(e) => setTo(e.target.value)}>
            <option value="">所有人</option>
            {v.groups.map((g) => <option key={g.id} value={g.id}>只给 {zh(g.name)}</option>)}
          </select></label>
        <textarea placeholder="公告内容" aria-label="公告内容" maxLength={500} rows={2} value={text} onChange={(e) => setText(e.target.value)} />
        <button disabled={!text.trim()} onClick={async () => {
          if (await dispatch({ type: 'announce', text: text.trim(), to: to || undefined })) setText('')
        }}>发布公告</button>
      </section>
      <Spirits v={v} dispatch={dispatch} />
      <details>
        <summary>阿克夏之钥{v.akasha?.loc ? ' · ' + v.akasha.loc : ''}</summary>
        <Location label="放在" current={v.akasha?.loc} v={v} removable save={(loc) => dispatch({ type: 'akasha', loc })} />
      </details>
      <details>
        <summary>往场内池加能力</summary>
        <input placeholder="能力名" aria-label="能力名" value={name} onChange={(e) => setName(e.target.value)} />
        <textarea placeholder="能力说明" aria-label="能力说明" value={body} onChange={(e) => setBody(e.target.value)} />
        <button disabled={!name.trim() || !body.trim()} onClick={async () => {
          if (await dispatch({ type: 'pool', items: [{ name, body, type: 'skill' }] })) { setName(''); setBody('') }
        }}>加入场内池</button>
      </details>
    </div>
  )
}
