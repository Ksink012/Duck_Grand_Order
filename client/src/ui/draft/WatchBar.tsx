import { useState } from 'react'
import type { RoomView, WatchRatingTier } from '../../protocol/types'
import { remoteSession } from '../../runtime/RemoteSession'
import { run } from '../common/Controls'
import { zh } from '../common/labels'
import { SeatRing } from './DraftParts'
import { cn } from './draftTools'

const tiers: WatchRatingTier[] = ['夯', '顶级', '人上人', 'NPC', '拉完了']

/** 观战的人：先选定看哪一家，之后可以给 TA 的每一抓评价 */
export function WatchBar({ room }: { room: RoomView }) {
  const [busy, setBusy] = useState(false)
  const [choice, setChoice] = useState<number | null>(null)
  const [armed, arm] = useState(false)
  const id = room.room?.id ?? room.id
  const seat: number | null = room.watchSeat ?? null
  const player = seat == null ? undefined : room.seats?.[seat]

  async function submit(task: () => Promise<unknown>) {
    if (busy) return
    setBusy(true)
    await run(task)
    setBusy(false)
    arm(false)
  }
  const toGame = room.game && (
    <button type="button" disabled={busy} onClick={() => submit(() => remoteSession.watchGame(room.game))}>去看对局</button>
  )
  if (seat == null)
    return (
      <section className="dr-watch choose">
        <h2>选一家看</h2>
        <SeatRing d={room} seat={choice} onPick={setChoice} />
        <p>选定后这个房间里只能看这一家，中途不能换。</p>
        <button type="button" className="primary" disabled={busy || !id || choice === null}
          onClick={() => submit(() => remoteSession.watchRoom(id, choice!))}>
          {choice === null ? '先选一家' : `就看${zh(room.seats?.[choice]?.name)}`}
        </button>
        {toGame}
      </section>
    )

  const pick: number = room.pickNo ?? 1
  // 这一抓已经选了就评这一抓；还没选就评上一抓
  const target = player?.selection ? pick : pick > 1 && player?.picks?.length ? pick - 1 : null
  const rating = room.ratings?.find((r: { seat: number; pick: number }) => r.seat === seat && r.pick === target)
  const rated = target === pick ? player?.selection : player?.picks?.[(target ?? 0) - 1]
  const open = room.phase === 'drafting' && room.config?.rateWindow !== false
  const canRate = open && target !== null && !busy && !rating
  const quUsed = room.quUsed?.[seat] != null
  return (
    <section className="dr-watch" aria-label="观战评价">
      <p role="status">
        <b>{zh(player?.name)}</b>
        {!open ? (room.phase === 'drafting' ? '主持人关了评价' : '') : target === null ? '等 TA 选牌'
          : <>第{cn(target)}抓【{zh(room.cards?.[rated]?.name) || '？？？'}】{rating && <> 已被评为 <b>{rating.tier}</b></>}</>}
      </p>
      {open && (
        <div className="dr-tiers" role="group" aria-label="评价">
          {tiers.map((tier, i) => (
            <button type="button" key={tier} className={'tier-' + i} disabled={!canRate} aria-pressed={rating?.tier === tier}
              onClick={() => submit(() => remoteSession.rateSeat(id, tier))}>{tier}</button>
          ))}
        </div>
      )}
      {open && (
        <div className="dr-qu" data-armed={armed} data-used={quUsed}>
          <button type="button" disabled={quUsed || !canRate || !player?.selection}
            onClick={() => (armed ? submit(() => remoteSession.rateSeat(id, '区')) : arm(true))}>区</button>
          {quUsed ? <span>已用</span> : armed ? <button type="button" className="quiet" onClick={() => arm(false)}>再按一次确认 · 取消</button> : <span>整场一次</span>}
        </div>
      )}
      {toGame}
    </section>
  )
}
