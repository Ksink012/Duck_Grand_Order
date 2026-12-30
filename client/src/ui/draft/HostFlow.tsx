import { useEffect, useRef, useState } from 'react'
import type { FlowMaster, FlowModule, MasterFlowView, RoomView } from '../../protocol/types'
import { zh } from '../common/labels'
import { classIconUrl } from '../common/uiHelpers'
import { RuleText } from './DraftCard'
import { roomAct } from './draftTools'
import { AbilityList, ModuleDiff, RelicBoard } from './MasterFlow'
import { MasterSummary } from './MasterStudio'
import { masterName } from './masters'
import { Reading } from './UsurperBuilder'
import { abilitiesOf, blankUsurper, slotNames, toEngine, withModule, type UsurperDraft } from './usurper'

type Send = (action: Record<string, unknown>) => Promise<boolean>
const full = (u: Partial<UsurperDraft> | null | undefined): UsurperDraft => ({ ...blankUsurper(), ...u })
const first = { empty: '还没交卡', sent: '等你一审', back: '已退回', ok: '一审通过' }
export const second = { write: '等你写模组', pick: '在选模组', back: '已退回', ok: '定好了' }

/** 通过或退回；退回要写原因 */
function Verdict({ busy, decide }: { busy: boolean; decide: (ok: boolean, note: string) => void }) {
  const [note, setNote] = useState('')
  return (
    <div className="flow-verdict">
      <input value={note} maxLength={500} aria-label="给御主的话" placeholder="给御主的话，退回时必填" onChange={(e) => setNote(e.target.value)} />
      <button type="button" disabled={busy || !note.trim()} onClick={() => decide(false, note)}>退回</button>
      <button type="button" className="primary" disabled={busy} onClick={() => decide(true, note)}>通过</button>
    </div>
  )
}
function FirstReview({ m, busy, send }: { m: FlowMaster; busy: boolean; send: Send }) {
  return (
    <div className="dr-split">
      <div className="build-main">
        <AbilityList u={full(m.u)} />
        <Verdict busy={busy} decide={(ok, note) => void send({ type: 'masterReview', id: m.id, ok, note })} />
      </div>
      <MasterSummary u={full(m.u)} />
    </div>
  )
}
const newId = () => 'P' + Math.random().toString(36).slice(2, 10)
const blankModule = (): FlowModule => ({ id: newId(), name: '', edits: {} })
/** 真的改了内容的才算 */
const changed = (u: UsurperDraft, m: FlowModule) => Object.keys(m.edits).filter((k) => m.edits[k].trim() !== (u.abil[k] ?? '').trim())

/** 写模组：起名字，任选几条技能改写。可以写好几个让御主挑 */
function ModuleWriter({ d, seat, busy, send }: { d: RoomView; seat: number; busy: boolean; send: Send }) {
  const x = d.flow!.finals![seat]
  const u = full(x.u)
  const [list, setList] = useState<FlowModule[]>(() => (x.modules.length ? x.modules : [blankModule()]))
  const [at, setAt] = useState(0)
  const [note, setNote] = useState('')
  const m = list[Math.min(at, list.length - 1)]
  const abilities = abilitiesOf(u)
  // 边写边存在服务器上，刷新或换设备接着写
  const dirty = useRef(false)
  const latest = useRef(list)
  latest.current = list
  useEffect(() => {
    if (!dirty.current) return
    const timer = setTimeout(() => {
      dirty.current = false
      void roomAct({ type: 'moduleSave', seat, modules: list })
    }, 900)
    return () => clearTimeout(timer)
  }, [list, seat])
  useEffect(() => () => {
    if (dirty.current) void roomAct({ type: 'moduleSave', seat, modules: latest.current })
  }, [seat])
  function update(next: FlowModule[]) {
    dirty.current = true
    setList(next)
  }
  const edit = (more: Partial<FlowModule>) => update(list.map((y) => (y === m ? { ...m, ...more } : y)))
  function toggle(key: string) {
    const edits = { ...m.edits }
    if (key in edits) delete edits[key]
    else edits[key] = u.abil[key] ?? ''
    edit({ edits })
  }
  const missing = list.some((y) => !y.name.trim()) ? '还有模组没起名字' : list.some((y) => !changed(u, y).length) ? '每个模组至少改一条技能' : ''
  function out(action: Record<string, unknown>) {
    dirty.current = false
    void send({ seat, note, ...action })
  }
  const servant = d.flow!.relics?.find((r) => r.seat === seat)
  return (
    <div className="dr-split">
      <div className="usurper build-main">
        {x.ask && <p className="flow-note" data-back="true"><b>御主想改</b>{x.ask}</p>}
        <nav className="master-tabs" aria-label="模组">
          {list.map((y, i) => (
            <button type="button" key={y.id} aria-pressed={y === m} onClick={() => setAt(i)}>
              <b>{y.name || '未命名模组'}</b><span>改了 {changed(u, y).length} 条</span>
            </button>
          ))}
          {list.length < 8 && <button type="button" className="add" onClick={() => {
            update([...list, blankModule()])
            setAt(list.length)
          }}>＋ 再写一个</button>}
        </nav>
        <div className="flow-verdict">
          <input className="module-name" value={m.name} maxLength={30} aria-label="模组名" placeholder="模组名" onChange={(e) => edit({ name: e.target.value })} />
          {list.length > 1 && <button type="button" onClick={() => {
            if (changed(u, m).length && !window.confirm(`删除「${m.name || '未命名模组'}」？`)) return
            update(list.filter((y) => y !== m))
            setAt(0)
          }}>删除这个</button>}
        </div>
        <div className="module-pick" role="group" aria-label="选要改的技能">
          {abilities.map((a) => (
            <button type="button" key={a.key} aria-pressed={a.key in m.edits} onClick={() => toggle(a.key)}>
              {a.text ? zh(a.name) : '＋ 新技能'}<small>{slotNames[a.slot]}</small>
            </button>
          ))}
        </div>
        {!Object.keys(m.edits).length && <p className="dr-empty">点上面的技能开始改，可以选任意几条</p>}
        {abilities.filter((a) => a.key in m.edits).map((a) => {
          const now = abilitiesOf(withModule(u, m)).find((y) => y.key === a.key)!
          return (
            <label key={a.key} className="ability-slot">
              <b>{a.text ? zh(a.name) : '新技能'} <small>{slotNames[a.slot]}</small></b>
              {a.text && <span className="module-old">原来　<RuleText text={a.body} /></span>}
              <textarea rows={3} value={m.edits[a.key]} placeholder={'【名字】[CD2]<2MP>\n回复5HP，抽1张牌'}
                onChange={(e) => edit({ edits: { ...m.edits, [a.key]: e.target.value } })} />
              <Reading name={now.name} body={now.body} />
            </label>
          )
        })}
      </div>
      <aside className="dr-side">
        <div className="build-submit">
          <button type="button" className="primary dr-action" disabled={busy || !!missing}
            onClick={() => out({ type: 'moduleSend', modules: list.map((y) => ({ ...y, usurper: toEngine(withModule(u, y)) })) })}>
            发给御主挑 · {list.length} 个
          </button>
          <p>{missing}</p>
          <input value={note} maxLength={500} aria-label="给御主的话" placeholder="给御主的话，选填" onChange={(e) => setNote(e.target.value)} />
          {!d.partners?.[seat] && <button type="button" disabled={busy || !note.trim()} title="先写上原因" onClick={() => out({ type: 'moduleBack' })}>退回这张卡</button>}
        </div>
        {servant && <section className="team-pair"><article>
          {servant.cls ? <img alt="" src={classIconUrl(servant.cls)} /> : null}
          <div><span>和 TA 一组的从者</span><b>{servant.trueName || '真名未定'}</b><span>{servant.cls}{servant.relic && ' · 信物 ' + servant.relic}</span></div>
        </article></section>}
        <MasterSummary u={withModule(u, m)} />
      </aside>
    </div>
  )
}
/** 已经发出去的：看内容，或收回再改 */
function ModuleSent({ d, seat, busy, send }: { d: RoomView; seat: number; busy: boolean; send: Send }) {
  const x = d.flow!.finals![seat]
  const u = full(x.u)
  return (
    <div className="build-main flow-sent">
      {x.modules.length ? (
        <div className="module-cards">
          {x.modules.map((m) => <article key={m.id} data-on={m.id === x.picked}><h3>{m.name}{m.id === x.picked && <small>已选</small>}</h3><ModuleDiff u={u} m={m} />
            {x.st === 'pick' && <button type="button" disabled={busy} onClick={() => void send({ type: 'moduleFor', seat, id: m.id })}>替 TA 选这个</button>}</article>)}
        </div>
      ) : <AbilityList u={u} />}
      {x.st !== 'back' && <button type="button" disabled={busy} onClick={() => void send({ type: 'moduleRecall', seat })}>{x.modules.length ? '收回再改' : '写模组'}</button>}
    </div>
  )
}

/** 给成卡的从者写信物，停笔就保存 */
function RelicRow({ d, seat }: { d: RoomView; seat: number }) {
  const s = d.seats![seat]
  const saved = d.flow!.relicText?.[seat] ?? ''
  const [text, setText] = useState(saved)
  const pending = useRef<string | null>(null)
  const save = () => {
    if (pending.current === null) return
    const next = pending.current
    pending.current = null
    void roomAct({ type: 'relicWrite', seat, text: next })
  }
  useEffect(() => {
    const timer = setTimeout(save, 600)
    return () => clearTimeout(timer)
  }, [text])
  useEffect(() => save, [])
  return (
    <label className="relic-row">
      <b>{zh(s.name)}</b>
      <span>{[s.build?.trueName, s.build?.cls].filter(Boolean).join(' · ') || '电脑从者'}</span>
      <input value={text} maxLength={60} placeholder="写一件信物" onBlur={save} onChange={(e) => {
        pending.current = e.target.value
        setText(e.target.value)
      }} />
    </label>
  )
}

/** 主持人的御主审核台：一审、写信物、盲抓信物、写模组 */
export function HostFlow({ d }: { d: RoomView }) {
  const flow = d.flow as MasterFlowView
  const [open, setOpen] = useState('')
  const [busy, setBusy] = useState(false)
  const send: Send = async (action) => {
    if (busy) return false
    setBusy(true)
    const ok = await roomAct(action)
    setBusy(false)
    return !!ok
  }
  const masters = flow.masters as FlowMaster[]
  const waiting = masters.filter((m) => m.st !== 'ok').length
  // 御主比真人从者多时，多出来的从电脑从者里补，只补写了信物的
  const seats = (d.seats ?? []).map((s, i) => ({ i, bot: !!s.bot, ready: !!s.bot || !!s.build?.submitted, done: !!flow.relicText?.[i]?.trim() }))
  const real = seats.filter((s) => !s.bot)
  const spare = Math.max(0, masters.length - real.length)
  const writable = !flow.relics && !!masters.length && ['building', 'done'].includes(d.phase) ? seats.filter((s) => s.ready && (!s.bot || spare)) : []
  const unwritten = masters.length ? real.filter((s) => !s.done).length + Math.max(0, spare - seats.filter((s) => s.bot && s.done).length) : 0
  const toggle = (id: string) => setOpen(open === id ? '' : id)
  const groups = Object.entries(flow.finals ?? {})
  return (
    <section className="flow-host" aria-label="御主审核">
      <header>
        <h2>{!flow.relics ? '御主一审' : !flow.done ? '盲抓信物' : '二审 · 写模组'}</h2>
        {!flow.relics && ['building', 'done'].includes(d.phase) && (
          <>
            <button type="button" className="primary" disabled={busy || !flow.built || !!waiting || !!unwritten} onClick={() => send({ type: 'relicStart' })}>
              {masters.length ? '开始盲抓信物' : '没有御主，直接下一步'}
            </button>
            <span>{!flow.built ? '还有从者没交卡' : waiting ? `还有 ${waiting} 位御主没过一审` : unwritten ? `还有 ${unwritten} 件信物没写` : ''}</span>
          </>
        )}
        {flow.turn && <><span>轮到 {zh(flow.turn.name)}</span><button type="button" disabled={busy} onClick={() => send({ type: 'relicFor' })}>替 TA 抓</button></>}
        {flow.relics && !d.game && !!masters.length && <button type="button" disabled={busy} onClick={() => {
          if (window.confirm('全部重抓？现在的分组和模组都会作废。')) void send({ type: 'relicReset' })
        }}>全部重抓</button>}
      </header>
      {flow.relics && !flow.done && <RelicBoard flow={flow} />}
      {!flow.relics && !masters.length && <p>还没有御主进房间。御主在大厅选「御主」身份加入，不占轮抓座位。</p>}
      {!!writable.length && (
        <div className="relic-rows">
          <h3>写信物{!!spare && <small>御主比真人从者多，电脑从者要写 {spare} 件</small>}</h3>
          {writable.map((s) => <RelicRow key={s.i} d={d} seat={s.i} />)}
        </div>
      )}
      {!flow.relics && masters.map((m) => (
        <article key={m.id}>
          <div className="flow-row">
            <b>{zh(m.name)}</b><small data-online={m.online}>{m.online ? '在线' : '离线'}</small>
            <span>{m.u ? masterName(full(m.u)) + ' · ' + m.u.arch : ''}</span>
            <em data-st={m.st}>{first[m.st]}</em>
            {m.u && <button type="button" onClick={() => toggle(m.id)}>{open === m.id ? '收起' : m.st === 'sent' ? '审卡' : '查看'}</button>}
            <button type="button" className="quiet" disabled={busy} onClick={() => {
              if (window.confirm(`把${m.name}移出房间？`)) void send({ type: 'masterRemove', id: m.id })
            }}>移出</button>
          </div>
          {open === m.id && m.u && <FirstReview m={m} busy={busy} send={async (a) => {
            const ok = await send(a)
            if (ok) setOpen('')
            return ok
          }} />}
        </article>
      ))}
      {groups.map(([seat, x]) => (
        <article key={seat}>
          <div className="flow-row">
            <b>{zh(d.seats?.[+seat]?.name)}</b><small>从者</small>
            <span>{zh(d.partners?.[seat]) || '自己带'} · {masterName(full(x.u))}{x.picked && ' · 模组 ' + x.modules.find((m) => m.id === x.picked)?.name}</span>
            <em data-st={x.st === 'write' ? 'sent' : x.st}>{second[x.st]}</em>
            {!d.gameStarted && <button type="button" onClick={() => toggle(seat)}>{open === seat ? '收起' : x.st === 'write' ? '写模组' : '查看'}</button>}
          </div>
          {open === seat && (x.st === 'write'
            ? <ModuleWriter key={seat} d={d} seat={+seat} busy={busy} send={async (a) => {
                const ok = await send(a)
                if (ok) setOpen('')
                return ok
              }} />
            : <ModuleSent d={d} seat={+seat} busy={busy} send={send} />)}
        </article>
      ))}
    </section>
  )
}
