import { useState, type ReactNode } from 'react'
import type { FlowModule, MasterFlowView, RoomView } from '../../protocol/types'
import { remoteSession } from '../../runtime/RemoteSession'
import { run } from '../common/Controls'
import { zh } from '../common/labels'
import { classIconUrl } from '../common/uiHelpers'
import { RuleText } from './DraftCard'
import { StepHead } from './DraftParts'
import { cn, roomAct } from './draftTools'
import { MasterStudio, MasterSummary } from './MasterStudio'
import { masterName, useMasters } from './masters'
import { styleName } from './UsurperBuilder'
import { abilitiesOf, blankUsurper, slotNames, withModule, type UsurperDraft } from './usurper'

/** 只挑现成的御主卡；建卡在大厅，和轮抓分开 */
export function MasterPicker({ plain, setPlain, disabled }: { plain: boolean; setPlain: (on: boolean) => void; disabled?: boolean }) {
  const { list, active, select } = useMasters()
  return (
    <div className="master-grid" role="group" aria-label="选一张御主">
      {list.map(({ id, u }) => (
        <button type="button" key={id} disabled={disabled} aria-pressed={!plain && id === active} onClick={() => {
          select(id)
          setPlain(false)
        }}>
          <b>{masterName(u)}</b><span>{u.arch} · {styleName(u)}</span>
        </button>
      ))}
      <button type="button" disabled={disabled} aria-pressed={plain} onClick={() => setPlain(true)}>
        <b>默认御主</b><span>武术家 · 没有能力</span>
      </button>
    </div>
  )
}

/** 能力列表；给了 before 就标出 GM 改过哪几项 */
export function AbilityList({ u, before }: { u: UsurperDraft; before?: UsurperDraft }) {
  const old = before && Object.fromEntries(abilitiesOf(before).map((a) => [a.key, a.text]))
  const list = abilitiesOf(u).filter((a) => a.text)
  if (!list.length) return <p className="dr-empty">这张卡没有写能力</p>
  return (
    <ul className="flow-abilities">
      {list.map((a) => (
        <li key={a.key} data-changed={!!old && old[a.key] !== a.text}>
          <b>{zh(a.name)}</b><span>{slotNames[a.slot]}{old && old[a.key] !== a.text && ' · GM 改过'}</span>
          <p><RuleText text={a.body} /></p>
        </li>
      ))}
    </ul>
  )
}

/** 服务器存的是整理过的卡，只比看得到的内容 */
const face = (u: UsurperDraft) => JSON.stringify([masterName(u), u.arch, styleName(u), ['str', 'end', 'mag', 'act'].map((k) => u.attrs[k] ?? 0), abilitiesOf(u).map((a) => a.text)])
const sameCard = (a: UsurperDraft, b: UsurperDraft) => face(a) === face(b)

const relicLabel = (i: number) => '信物' + cn(i + 1)
/** 信物排成一排；写了什么都看得到，没翻开的看不出是谁的 */
export function RelicBoard({ flow, pick }: { flow: MasterFlowView; pick?: (n: number) => void }) {
  if (!flow.relics?.length) return null
  return (
    <div className="relics" role="group" aria-label="从者信物">
      {flow.relics.map((r, i) => (
        <button type="button" key={i} disabled={!pick || r.opened} data-opened={r.opened} data-mine={r.mine} onClick={() => pick?.(i)}>
          <span>{relicLabel(i)}</span>
          <b>{r.relic || '?'}</b>
          <span>{r.opened ? zh(r.owner) + (r.by ? ' · ' + zh(r.by) + ' 抓到' : ' · 御主已离开') : pick ? '抓这件' : r.owner ? zh(r.owner) : '未翻开'}</span>
        </button>
      ))}
    </div>
  )
}

function Pair({ flow }: { flow: MasterFlowView }) {
  const r = flow.relics?.find((x) => x.mine)
  if (!r) return null
  return (
    <section className="team-pair">
      <article>
        {r.cls ? <img alt="" src={classIconUrl(r.cls)} /> : null}
        <div>
          <span>从者 · {zh(r.owner)}</span>
          <b>{r.trueName || '真名未定'}</b>
          <span>{r.cls}{r.relic && ' · 信物 ' + r.relic}</span>
        </div>
      </article>
    </section>
  )
}
function EnterGame({ d }: { d: RoomView }) {
  if (!d.gameStarted || !d.gameSeat) return null
  return (
    <button type="button" className="primary dr-action"
      onClick={() => run(() => remoteSession.joinGame(d.game, d.gameSeat.group, d.partner ? 'u' : 's'))}>进入对战</button>
  )
}

/** 一个模组改了哪几条：原来的写法和新写法放在一起 */
export function ModuleDiff({ u, m }: { u: UsurperDraft; m: FlowModule }) {
  const old = Object.fromEntries(abilitiesOf(u).map((a) => [a.key, a]))
  return (
    <ul className="module-diff">
      {abilitiesOf(withModule(u, m)).filter((a) => a.key in m.edits && a.text !== old[a.key]?.text).map((a) => (
        <li key={a.key}>
          <b>{a.text ? zh(a.name) : zh(old[a.key].name)}</b><span>{slotNames[a.slot]}{!old[a.key].text && ' · 新技能'}</span>
          {old[a.key].text && <del><RuleText text={old[a.key].body} /></del>}
          <p>{a.text ? <RuleText text={a.body} /> : '去掉这条'}</p>
        </li>
      ))}
    </ul>
  )
}

/** 等 GM 写模组，然后挑一个。没有御主的从者先在这里自己带一张卡 */
export function ModuleStep({ d, self, tools }: { d: RoomView; self?: boolean; tools?: ReactNode }) {
  const flow = d.flow as MasterFlowView
  const final = flow.final
  const [plain, setPlain] = useState(false)
  const [ask, setAsk] = useState('')
  const [busy, setBusy] = useState(false)
  const own = useMasters((s) => s.list.find((c) => c.id === s.active)?.u)
  const choosing = !!self && (!final || final.st === 'back')
  const u = choosing ? (plain || !own ? blankUsurper() : own) : { ...blankUsurper(), ...final?.u }
  const picked = final?.modules.find((m) => m.id === final.picked)
  const card = withModule(u, picked)
  const st = final?.st
  async function send(action: Record<string, unknown>) {
    if (busy) return
    setBusy(true)
    await roomAct(action)
    setBusy(false)
  }
  const title = choosing ? '自己带御主' : st === 'pick' ? '选模组' : st === 'ok' ? (picked ? `模组 · ${picked.name}` : '二审通过') : 'GM 在写模组'
  return (
    <>
      <StepHead title={title} note={choosing ? '选一张交给 GM' : st === 'pick' ? '挑一个，你的技能就换成它的写法' : st === 'write' ? '写好会发给你挑' : undefined}>{tools}</StepHead>
      <div className="dr-split build-split">
        <div className="build-main">
          {final?.note && <p className="flow-note" data-back={st === 'back'}><b>GM{st === 'back' ? '退回了' : '说'}</b>{final.note}</p>}
          {st === 'write' && final?.ask && <p className="flow-note"><b>你请 GM 改</b>{final.ask}</p>}
          {choosing && <MasterPicker plain={plain || !own} setPlain={setPlain} />}
          {!!final?.modules.length && !choosing && (
            <div className="module-cards">
              {final.modules.map((m) => (
                <article key={m.id} data-on={m.id === final.picked}>
                  <h3>{m.name}</h3>
                  <ModuleDiff u={u} m={m} />
                  {!d.gameStarted && <button type="button" className={m.id === final.picked ? undefined : 'primary'} disabled={busy || m.id === final.picked}
                    onClick={() => send({ type: 'modulePick', id: m.id })}>{m.id === final.picked ? '已选' : final.picked ? '换成这个' : '选这个'}</button>}
                </article>
              ))}
            </div>
          )}
          {!!final?.modules.length && !choosing && !d.gameStarted && (
            <div className="flow-verdict">
              <input value={ask} maxLength={500} aria-label="想让 GM 怎么改" placeholder="都不满意？写一下想怎么改" onChange={(e) => setAsk(e.target.value)} />
              <button type="button" disabled={busy || !ask.trim()} onClick={async () => {
                await send({ type: 'moduleAsk', note: ask })
                setAsk('')
              }}>请 GM 再改</button>
            </div>
          )}
          {st !== 'pick' && <AbilityList u={card} before={picked ? u : undefined} />}
        </div>
        <aside className="dr-side">
          <div className="build-submit">
            <EnterGame d={d} />
            {!d.gameStarted && (choosing
              ? <button type="button" className="primary dr-action" disabled={busy} onClick={() => send({ type: 'cardSubmit', u })}>交给 GM</button>
              : <button type="button" className="primary dr-action" disabled>{st === 'ok' ? '等 GM 开战' : st === 'pick' ? '先选一个模组' : '等 GM 写模组'}</button>)}
          </div>
          <Pair flow={flow} />
          <MasterSummary u={card} />
        </aside>
      </div>
    </>
  )
}

/** 从者交卡以后：等信物被抓走，之后看御主选模组；没人抓到就自己带御主 */
export function ServantTeam({ d, tools }: { d: RoomView; tools: ReactNode }) {
  const flow = d.flow as MasterFlowView
  const mine = flow.relics?.find((r) => r.mine)
  const final = flow.final
  if (flow.done && !d.team?.partner) return <ModuleStep d={d} self tools={tools} />
  if (!mine?.by) return (
    <>
      <StepHead title="盲抓信物" note={flow.turn ? `轮到${zh(flow.turn.name)}` : flow.built ? '等 GM 开始' : '等其他从者交卡'}>{tools}</StepHead>
      <div className="build-split build-main">
        {flow.relics ? <RelicBoard flow={flow} />
          : <p className="dr-empty">{flow.masters.length ? `${flow.masters.length} 位御主在场。TA 们抓到你的信物，就和你一组` : '还没有御主进房间'}</p>}
      </div>
    </>
  )
  const picked = final?.modules.find((m) => m.id === final.picked)
  const base = final && { ...blankUsurper(), ...final.u }
  const card = base && withModule(base, picked)
  return (
    <>
      <StepHead title={final?.st === 'ok' ? '二审通过' : '你的御主'}
        note={{ write: 'GM 在写模组', pick: '正在选模组', back: undefined, ok: undefined }[final?.st ?? 'write']}>{tools}</StepHead>
      <div className="dr-split build-split">
        <div className="build-main">
          <RelicBoard flow={flow} />
          {card && <AbilityList u={card} before={picked && base ? base : undefined} />}
        </div>
        <aside className="dr-side">
          <div className="build-submit">
            <EnterGame d={d} />
            {!d.gameStarted && <button type="button" className="primary dr-action" disabled>{final?.st === 'ok' ? '等 GM 开战' : '等御主准备好'}</button>}
          </div>
          <section className="team-pair"><article><div><span>御主</span><b>{zh(mine.by)}</b>{picked && <span>模组 · {picked.name}</span>}</div></article></section>
          {card && <MasterSummary u={card} />}
        </aside>
      </div>
    </>
  )
}

/** 御主进房间后看到的：一审 → 盲抓信物 → 选模组 */
export function MasterScreen({ d }: { d: RoomView }) {
  const flow = d.flow as MasterFlowView
  const me = flow.me!
  const own = useMasters((s) => s.list.find((c) => c.id === s.active)?.u)
  const [plain, setPlain] = useState(false)
  const [studio, setStudio] = useState(false)
  const [busy, setBusy] = useState(false)
  const u = plain || !own ? blankUsurper() : own
  async function send(action: Record<string, unknown>) {
    if (busy) return
    setBusy(true)
    await roomAct(action)
    setBusy(false)
  }
  if (d.partner) return <ModuleStep d={d} />
  if (studio && me.st !== 'ok' && !flow.relics) return <MasterStudio close={() => setStudio(false)} />
  if (flow.relics) return (
    <>
      <StepHead title="盲抓信物" note={flow.turn?.mine ? '轮到你了，抓到谁就和谁一组' : flow.turn ? `轮到${zh(flow.turn.name)}` : undefined} />
      <div className="build-split build-main"><RelicBoard flow={flow} pick={flow.turn?.mine && !busy ? (n) => void send({ type: 'relic', n }) : undefined} /></div>
    </>
  )
  const sent = me.u && { ...blankUsurper(), ...me.u }
  const shown = me.st === 'ok' && sent ? sent : u
  const same = !!sent && me.st === 'sent' && sameCard(sent, u)
  return (
    <>
      <StepHead title={me.st === 'ok' ? '一审通过' : '御主一审'}
        note={me.st === 'ok' ? (flow.built ? '等 GM 开始盲抓信物' : '等从者轮抓和建卡') : me.st === 'sent' ? 'GM 正在看' : '选一张御主卡交给 GM'} />
      <div className="dr-split build-split">
        <div className="build-main">
          {me.note && <p className="flow-note" data-back={me.st === 'back'}><b>GM{me.st === 'back' ? '退回了' : '说'}</b>{me.note}</p>}
          {me.st !== 'ok' && <MasterPicker plain={plain || !own} setPlain={setPlain} />}
          <AbilityList u={shown} />
        </div>
        <aside className="dr-side">
          <div className="build-submit">
            {me.st === 'ok' ? <button type="button" className="primary dr-action" disabled>一审通过</button>
              : <button type="button" className="primary dr-action" disabled={busy || same} onClick={() => send({ type: 'masterCard', u })}>
                  {same ? '等 GM 一审' : me.st === 'sent' ? '换成这张' : me.st === 'back' ? '重新交一审' : '交给 GM 一审'}
                </button>}
            {me.st !== 'ok' && <button type="button" onClick={() => setStudio(true)}>{own ? '修改御主卡' : '新建御主卡'}</button>}
          </div>
          <MasterSummary u={shown} />
          <button type="button" className="quiet" disabled={busy} onClick={() => {
            if (window.confirm('离开这个房间？交过的卡会作废。')) void send({ type: 'masterLeave' })
          }}>离开房间</button>
        </aside>
      </div>
    </>
  )
}
