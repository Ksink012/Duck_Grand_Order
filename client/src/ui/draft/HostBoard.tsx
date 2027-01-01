import { useState } from 'react'
import type { RoomView } from '../../protocol/types'
import { getEngines } from '../../runtime/engineBridge'
import { zh } from '../common/labels'
import { StepHead } from './DraftParts'
import { cn, roomAct } from './draftTools'
import { HostFlow, hostStep, second } from './HostFlow'
import { HostControls, LeftoverTools } from './HostControls'
import { KeepStep } from './KeepStep'
import { PickStep } from './PickStep'
import { meowName, ScrambleStep } from './Scramble'
import { WishesStep } from './WishesStep'

type Watcher = { name: string; as: number | null }
const titles: Record<string, string> = {
  lobby: '等待开局', leftover: '分配余牌', scramble: '都抓完了', wishes: '职阶志愿', keeping: '选择保留', building: '建卡', done: '从者交齐了',
}

/** 主持人的总览：每一席在干什么，点开一席看细节、推荐或代抓 */
export function HostBoard({ d }: { d: RoomView }) {
  const { E } = getEngines()
  // 没点过就先打开第一位玩家，点一下收起
  const [seat, setSeat] = useState<number | null>()
  const [busy, setBusy] = useState(false)
  const seats = d.seats ?? []
  const waiting = d.phase === 'lobby'
  const picking = d.phase === 'drafting'
  const auto = ['drafting', 'scramble', 'wishes', 'keeping'].includes(d.phase)
  const mixing = d.phase === 'scramble'
  const from: number[] | undefined = d.scramble?.from
  const rating = d.config?.rateWindow !== false
  const watchers: Watcher[] = d.watchers ?? []
  const waitingFor = seats.filter((_, i) => !E.seatReady(d, i)).length
  const first = !auto ? null : Math.max(0, seats.findIndex((s) => !s.bot))
  const shown = seat === undefined ? first : seat !== null && seats[seat] ? seat : null
  async function send(action: Record<string, unknown>) {
    if (busy) return
    setBusy(true)
    await roomAct(action)
    setBusy(false)
  }
  function status(i: number) {
    const s = seats[i]
    if (waiting) return s.taken ? '已入座' : s.bot ? '电脑' : '空位'
    if (picking) {
      if (d.holds?.[i]?.pickNo === d.pickNo && d.holds[i].rating) return '被「区」，考虑中'
      if (s.pending?.length) return '在记录'
      return s.selection ? `【${zh(d.cards?.[s.selection]?.name)}】` : '还在选'
    }
    if (mixing) return '等扰动'
    if (d.phase === 'wishes') return E.seatReady(d, i) ? '已交志愿' : '还没交'
    if (d.phase === 'keeping') return s.kept ? '已保留' : '还在选'
    if (d.phase === 'leftover') return ''
    if (d.config?.draftOnly) return s.build?.cls ?? ''
    return `${s.build?.cls ?? ''} · ${s.build?.submitted ? '已交卡' : '没交卡'}`
  }
  function masterStatus(i: number) {
    const x = d.flow?.finals?.[i]
    if (x) return `${zh(d.partners?.[i]) || '自己带'} · ${second[x.st]}`
    if (masterSent(i)) return '自己带 · 已绑定'
    if (seats[i].bot) return '默认'
    return d.flow && !d.flow.done ? '等盲抓信物' : '还没有'
  }
  const masterSent = (i: number) => !!d.usurperSent?.includes(i)
  const pairing = ['building', 'done'].includes(d.phase) && !d.config?.draftOnly
  // 建卡以后还要等御主，电脑席用默认御主
  const masterReady = (i: number) => masterSent(i) || (!!seats[i].bot && !d.flow?.finals?.[i])
  const ready = (i: number) => !waiting && !!E.seatReady(d, i)
  const title = picking ? `第${cn(d.pickNo)}抓`
    : d.phase === 'done' && d.config?.draftOnly ? '轮抓结束'
    : d.gameStarted ? '对局进行中'
    : d.game ? (seats.every((_, i) => ready(i) && masterReady(i)) ? '可以开战了' : '等御主')
    : titles[d.phase] ?? '主持'
  // 建卡以后到开战，标题就是主持人眼下该做的事
  const step = d.flow && pairing && !d.gameStarted ? hostStep(d) : null
  const controls = pairing && <HostControls room={d} />
  return (
    <>
      <StepHead title={step?.title ?? title}
        note={step ? step.note : mixing ? '扰动后，每个人抓到的一整组会随机换给别人' : picking ? (waitingFor ? `还有 ${waitingFor} 人没选好` : '全员选好') : `房间号 ${d.room?.id || d.id}`}>
        {step?.action && <button type="button" className="primary" disabled={busy} onClick={() => send({ type: step.action!.type })}>{step.action.label}</button>}
        {d.flow?.relics && pairing && !d.game && !!d.flow.masters.length && (
          <button type="button" disabled={busy} onClick={() => {
            if (window.confirm('全部重抓？现在的分组和模组都会作废。')) void send({ type: 'relicReset' })
          }}>全部重抓</button>
        )}
        {waiting && <button type="button" className="primary" disabled={busy} onClick={() => send({ type: 'start' })}>开始轮抓</button>}
        {mixing && <button type="button" className="primary" disabled={busy} onClick={() => send({ type: 'scramble' })}>开始扰动</button>}
        {waiting && (
          <button type="button" aria-pressed={!!d.config?.meow} disabled={busy} onClick={() => send({ type: 'meow', on: !d.config?.meow })}>
            {meowName} · {d.config?.meow ? '开' : '关'}
          </button>
        )}
        {picking && d.config?.manualRounds && (
          <button type="button" className="primary" disabled={busy || !d.awaitGM} onClick={() => send({ type: 'nextRound' })}>结算本轮</button>
        )}
        {(waiting || picking) && (
          <button type="button" aria-pressed={rating} disabled={busy} onClick={() => send({ type: 'rateWindow', on: !rating })}>
            观战评价 · {rating ? '开' : '关'}
          </button>
        )}
        <button type="button" disabled={busy} onClick={() => {
          if (window.confirm('删除这个房间？所有人都会退出，记录找不回来。')) void send({ type: 'delete' })
        }}>删除房间</button>
      </StepHead>

      {!!d.joinRequests?.length && (
        <section className="dr-requests">
          <h3>申请入座</h3>
          {d.joinRequests.map((q: { id: string; name: string }) => (
            <div className="row" key={q.id}>
              <b>{zh(q.name)}</b>
              <button type="button" className="primary" disabled={busy} onClick={() => send({ type: 'approveJoin', request: q.id })}>同意</button>
              <button type="button" disabled={busy} onClick={() => send({ type: 'rejectJoin', request: q.id })}>拒绝</button>
            </div>
          ))}
        </section>
      )}

      {d.flow && (d.game || (d.flow.done && !d.flow.missing?.length)) && <div className="host-ready">{controls}</div>}
      {d.flow && pairing && <HostFlow d={d} />}
      <div className="dr-board">
        <table>
          <thead>
            <tr><th>席位</th><th>{pairing ? '从者' : '状态'}</th>{pairing && <th>御主</th>}{!waiting && <th>{from ? '手里的' : '已抓'}</th>}{from && <th>谁抓的</th>}<th>观战</th><th aria-label="操作" /></tr>
          </thead>
          <tbody>
            {seats.map((s, i) => {
              const who = d.presence?.[i]
              const here = watchers.filter((w) => w.as === i)
              return (
                <tr key={i} data-on={i === shown}>
                  <th scope="row">
                    <button type="button" className="quiet" disabled={waiting} aria-pressed={i === shown}
                      onClick={() => setSeat(i === shown ? null : i)}>{i + 1}. {zh(s.name)}</button>
                    {who ? <small data-online={who.online}>{who.online ? '在线' : '离线'}{who.account && who.account !== s.name && ' · ' + who.account}</small>
                      : !waiting && s.bot && !/^(AI|电脑)/.test(s.name) && <small>电脑</small>}
                  </th>
                  <td data-ready={ready(i)}>{status(i)}</td>
                  {pairing && <td data-ready={masterReady(i)}>{masterStatus(i)}</td>}
                  {!waiting && <td>{s.picks?.length ?? 0} · ★ {(s.picks ?? []).filter((id: string) => d.cards?.[id]?.hr).length}</td>}
                  {from && <td>{from[i] + 1}. {zh(seats[from[i]].name)}</td>}
                  <td>
                    {here.map((w) => (
                      <button type="button" key={w.name} className="quiet" title="解除后 TA 可以重新选一家看" disabled={busy}
                        onClick={() => send({ type: 'watchSeat', name: w.name, as: null })}>{w.name} ×</button>
                    ))}
                  </td>
                  <td>
                    {waiting && !s.taken && (
                      <button type="button" disabled={busy} onClick={() => send({ type: 'setSeat', seat: i, bot: !s.bot })}>{s.bot ? '改为空位' : '电脑补位'}</button>
                    )}
                    {auto && !E.seatReady(d, i) && <button type="button" disabled={busy} onClick={() => send({ type: 'auto', seat: i })}>电脑代选</button>}
                    {s.taken && !d.game && (
                      <button type="button" disabled={busy} onClick={() => {
                        if (window.confirm(`把${zh(s.name)}移出座位？`)) void send({ type: 'kick', seat: i })
                      }}>移出</button>
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
        {!!watchers.some((w) => w.as === null) && <p>还没选视角的观战者：{watchers.filter((w) => w.as === null).map((w) => w.name).join('、')}</p>}
      </div>

      {d.flow && !pairing && <HostFlow d={d} early />}
      {d.phase === 'leftover' && <LeftoverTools room={d} />}
      {!d.flow && controls}
      {shown !== null && picking && <PickStep key={shown} d={d} seat={shown} mode="host" />}
      {shown !== null && mixing && <ScrambleStep key={shown} d={d} seat={shown} host />}
      {shown !== null && d.phase === 'wishes' && <WishesStep key={shown} d={d} seat={shown} readOnly />}
      {shown !== null && ['keeping', 'building', 'done'].includes(d.phase) && <KeepStep key={shown} d={d} seat={shown} readOnly />}
      {shown === null && !waiting && d.phase !== 'leftover' && <p className="dr-empty">点一席的名字，看 TA 手里的牌{picking && '，还能推荐或代抓'}。</p>}
    </>
  )
}
