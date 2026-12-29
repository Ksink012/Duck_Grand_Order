import { useState } from 'react'
import type { RoomView, WatchRatingTier } from '../../protocol/types'
import { remoteSession } from '../../runtime/RemoteSession'
import { run } from '../common/Controls'
import { zh } from '../common/labels'

const tiers: WatchRatingTier[] = ['夯', '顶级', '人上人', 'NPC', '拉完了', '区']

export function WatchRatingBar({ room }: { room: RoomView }) {
  const [busy, setBusy] = useState(false)
  const [choice, setChoice] = useState('')
  const id = room.room?.id ?? room.id
  const seat: number | null = room.watchSeat ?? null
  const locked = room.watchLocked ?? (seat != null)
  const player = seat == null ? undefined : room.seats?.[seat]
  const pick = room.pickNo ?? room.pick
  const target = player?.selection ? pick : pick != null && pick > 1 && player?.picks?.length ? pick - 1 : null
  const rating = room.ratings?.find((r: { seat: number; pick: number }) => r.seat === seat && r.pick === target)
  const canRate = id && seat != null && room.phase === 'drafting' && target != null && !busy && !rating
  const canChange = player?.selection && seat != null && room.quUsed?.[seat] == null

  async function submit(task: () => Promise<unknown>) {
    if (busy) return
    setBusy(true)
    await run(task)
    setBusy(false)
  }

  return (
    <section className="panel stack" style={{ padding: 14, borderTop: '2px solid var(--brass)' }}>
      <div className="row">
        <h3>观战</h3>
        {seat != null && <b>第 {seat + 1} 席 · {zh(player?.name)}</b>}
        {locked ? <small>视角已锁定</small> : (
          <>
            <select aria-label="观战座位" value={choice} onChange={e => setChoice(e.target.value)}>
              <option value="">选择座位</option>
              {room.seats?.map((s, i) => <option key={i} value={i}>{i + 1} 席 · {zh(s.name)}</option>)}
            </select>
            <button disabled={busy || !id || choice === ''} onClick={() => submit(() => remoteSession.watchRoom(id, +choice))}>
              确认并锁定视角
            </button>
          </>
        )}
        {room.game && <button disabled={busy} onClick={() => submit(() => remoteSession.watchGame(room.game))}>观战对局</button>}
      </div>
      {room.config?.rateWindow === false ? <small>主持人已关闭观战评价</small> : (
        <>
          <div className="row" aria-label="观战评价">
            {tiers.map(tier => (
              <button key={tier} aria-pressed={rating?.tier === tier}
                disabled={!canRate || (tier === '区' && !canChange)}
                onClick={() => submit(() => remoteSession.rateSeat(id, tier))}>
                {tier}
              </button>
            ))}
          </div>
          <small aria-live="polite">
            {seat == null ? '选定座位后可评价该席的抓牌。' : room.phase !== 'drafting' ? '轮抓期间可评价。'
              : rating ? `第 ${target} 抓已评价为「${rating.tier}」。`
              : target ? `评价第 ${target} 抓。每席全局只能被评一次「区」，允许改抓尚未结算的牌。`
              : '等待该席选定一张牌。'}
          </small>
        </>
      )}
    </section>
  )
}
